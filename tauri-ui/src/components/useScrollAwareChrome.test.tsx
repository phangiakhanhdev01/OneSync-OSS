import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useScrollAwareChrome } from './useScrollAwareChrome'

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia')

function ScrollChromeProbe({
  resetKey = 'overview',
  enabled = true,
  overlay = false,
}: {
  resetKey?: string
  enabled?: boolean
  overlay?: boolean
}) {
  const isHidden = useScrollAwareChrome('.test-scroll-shell', resetKey, { enabled, overlay })
  return (
    <div className="test-scroll-shell" data-scroll-hidden={isHidden}>
      <div className="test-scroll-area remote-content" style={{ overflowY: 'auto' }}>
        <input aria-label="Search" />
      </div>
    </div>
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (originalMatchMedia) Object.defineProperty(window, 'matchMedia', originalMatchMedia)
  else Reflect.deleteProperty(window, 'matchMedia')
})

function enableCompactViewport() {
  const media = {
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn(() => media) })
  return media
}

function configureScroller(element: HTMLElement) {
  let scrollTop = 0
  let clientHeight = 400
  let scrollHeight = 1200
  Object.defineProperties(element, {
    scrollHeight: { configurable: true, get: () => scrollHeight },
    clientHeight: { configurable: true, get: () => clientHeight },
    scrollTop: {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value
      },
    },
  })
  return (height: number, contentHeight = scrollHeight) => {
    clientHeight = height
    scrollHeight = contentHeight
  }
}

function fireScroll(element: HTMLElement, scrollTop: number) {
  act(() => {
    element.scrollTop = scrollTop
    element.dispatchEvent(new Event('scroll'))
  })
}

describe('useScrollAwareChrome', () => {
  it('hides after a deliberate downward scroll and reveals after reversing direction', () => {
    enableCompactViewport()
    const { container } = render(<ScrollChromeProbe />)
    const scroller = container.querySelector<HTMLElement>('.test-scroll-area')!
    configureScroller(scroller)

    fireScroll(scroller, 0)
    fireScroll(scroller, 16)
    expect(container.querySelector('.test-scroll-shell')?.getAttribute('data-scroll-hidden')).toBe(
      'true',
    )

    fireScroll(scroller, 10)
    fireScroll(scroller, 2)
    expect(container.querySelector('.test-scroll-shell')?.getAttribute('data-scroll-hidden')).toBe(
      'false',
    )
  })

  it('keeps the overlay stable on short reversals and restores it for keyboard navigation', () => {
    enableCompactViewport()
    const { container } = render(<ScrollChromeProbe overlay />)
    const shell = container.querySelector('.test-scroll-shell')!
    const scroller = container.querySelector<HTMLElement>('.test-scroll-area')!
    configureScroller(scroller)

    fireScroll(scroller, 14)
    fireScroll(scroller, 4)
    fireScroll(scroller, 18)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('false')

    fireScroll(scroller, 33)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('true')
    fireScroll(scroller, 21)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('true')

    act(() =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })),
    )
    expect(shell.getAttribute('data-scroll-hidden')).toBe('false')
  })

  it('keeps the overlay visible until its top spacer has scrolled away', () => {
    enableCompactViewport()
    const { container } = render(<ScrollChromeProbe overlay />)
    const shell = container.querySelector('.test-scroll-shell')!
    const scroller = container.querySelector<HTMLElement>('.test-scroll-area')!
    scroller.style.scrollPaddingBlockStart = '124px'
    configureScroller(scroller)
    fireScroll(scroller, 45)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('false')
    fireScroll(scroller, 160)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('true')
    fireScroll(scroller, 118)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('false')
  })

  it('uses fresh geometry when a coalesced layout change emitted no scroll event', async () => {
    enableCompactViewport()
    const { container } = render(<ScrollChromeProbe overlay />)
    const shell = container.querySelector('.test-scroll-shell')!
    const scroller = container.querySelector<HTMLElement>('.test-scroll-area')!
    const resize = configureScroller(scroller)
    fireScroll(scroller, 0)

    await act(async () => {
      resize(440)
      shell.setAttribute('data-scroll-expanded', 'false')
    })
    fireScroll(scroller, 250)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('true')
  })

  it('keeps the chrome pinned when the active page opts out', () => {
    enableCompactViewport()
    const { container } = render(<ScrollChromeProbe enabled={false} overlay />)
    const scroller = container.querySelector<HTMLElement>('.test-scroll-area')!
    configureScroller(scroller)
    fireScroll(scroller, 100)
    expect(container.querySelector('.test-scroll-shell')?.getAttribute('data-scroll-hidden')).toBe(
      'false',
    )
  })

  it('recognizes the first downward scroll on a scroll region mounted after the hook', () => {
    enableCompactViewport()
    const { container } = render(<ScrollChromeProbe />)
    const scroller = container.querySelector<HTMLElement>('.test-scroll-area')!
    configureScroller(scroller)

    fireScroll(scroller, 16)
    expect(container.querySelector('.test-scroll-shell')?.getAttribute('data-scroll-hidden')).toBe(
      'true',
    )
  })

  it('does not reverse direction when the compact layout moves the scroll anchor mid-page', () => {
    enableCompactViewport()
    const { container } = render(<ScrollChromeProbe />)
    const shell = container.querySelector<HTMLElement>('.test-scroll-shell')!
    const scroller = container.querySelector<HTMLElement>('.test-scroll-area')!
    const resizeScroller = configureScroller(scroller)

    fireScroll(scroller, 139)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('true')

    // CI oscillated between these two scroll positions although no further input occurred.
    resizeScroller(463)
    fireScroll(scroller, 76)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('true')

    // Once geometry is stable, a genuine reverse scroll still shows navigation.
    fireScroll(scroller, 59)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('false')

    resizeScroller(400)
    fireScroll(scroller, 122)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('false')
  })

  it('reveals desktop chrome on the first reverse scroll after a silent layout resize', () => {
    enableCompactViewport()
    let onResize: (element: HTMLElement) => void = () => {}
    const observe = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: (entries: Pick<ResizeObserverEntry, 'target'>[]) => void) {
          onResize = (element) => callback([{ target: element }])
        }
        observe = observe
        disconnect() {}
      },
    )
    const { container } = render(<ScrollChromeProbe />)
    const shell = container.querySelector('.test-scroll-shell')!
    const scroller = container.querySelector<HTMLElement>('.test-scroll-area')!
    const resizeScroller = configureScroller(scroller)

    fireScroll(scroller, 36)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('true')

    // The chrome finishes collapsing without moving scrollTop or emitting scroll.
    resizeScroller(524)
    act(() => onResize(scroller))
    expect(shell.getAttribute('data-scroll-hidden')).toBe('true')

    // Non-wheel scrolling should reveal the chrome without having to reach the top.
    fireScroll(scroller, 16)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('false')
    expect(observe).toHaveBeenCalledWith(scroller)
  })

  it('honors wheel scrolling while the desktop chrome is still resizing the scrollport', () => {
    enableCompactViewport()
    const { container } = render(<ScrollChromeProbe />)
    const shell = container.querySelector('.test-scroll-shell')!
    const scroller = container.querySelector<HTMLElement>('.test-scroll-area')!
    const resizeScroller = configureScroller(scroller)
    fireScroll(scroller, 0)
    fireScroll(scroller, 16)
    fireScroll(scroller, 0)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('false')

    act(() => scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: 280, bubbles: true })))
    resizeScroller(440)
    fireScroll(scroller, 760)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('true')

    // The bottom clamp of the wider scrollport is not wheel input.
    resizeScroller(500)
    fireScroll(scroller, 700)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('true')

    act(() => scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -80, bubbles: true })))
    resizeScroller(520)
    fireScroll(scroller, 620)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('false')
  })

  it('does not hide navigation when new content moves the scroll anchor down', () => {
    enableCompactViewport()
    const { container } = render(<ScrollChromeProbe />)
    const shell = container.querySelector<HTMLElement>('.test-scroll-shell')!
    const scroller = container.querySelector<HTMLElement>('.test-scroll-area')!
    const resizeScroller = configureScroller(scroller)

    fireScroll(scroller, 4)
    resizeScroller(400, 1280)
    fireScroll(scroller, 84)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('false')

    fireScroll(scroller, 101)
    expect(shell.getAttribute('data-scroll-hidden')).toBe('true')
  })

  it('keeps the chrome visible while an editable control has focus', () => {
    enableCompactViewport()
    const { container } = render(<ScrollChromeProbe />)
    const scroller = container.querySelector<HTMLElement>('.test-scroll-area')!
    configureScroller(scroller)

    fireScroll(scroller, 0)
    fireScroll(scroller, 16)
    expect(container.querySelector('.test-scroll-shell')?.getAttribute('data-scroll-hidden')).toBe(
      'true',
    )

    act(() => screen.getByRole('textbox', { name: 'Search' }).focus())
    expect(container.querySelector('.test-scroll-shell')?.getAttribute('data-scroll-hidden')).toBe(
      'false',
    )
    fireScroll(scroller, 40)
    expect(container.querySelector('.test-scroll-shell')?.getAttribute('data-scroll-hidden')).toBe(
      'false',
    )
  })

  it('reveals the chrome when the active scroller returns to the top', () => {
    enableCompactViewport()
    const { container } = render(<ScrollChromeProbe />)
    const scroller = container.querySelector<HTMLElement>('.test-scroll-area')!
    configureScroller(scroller)

    fireScroll(scroller, 0)
    fireScroll(scroller, 16)
    expect(container.querySelector('.test-scroll-shell')?.getAttribute('data-scroll-hidden')).toBe(
      'true',
    )
    fireScroll(scroller, 0)
    expect(container.querySelector('.test-scroll-shell')?.getAttribute('data-scroll-hidden')).toBe(
      'false',
    )
  })

  it('keeps the chrome hidden when collapsing it clamps the scroll position at the bottom', () => {
    enableCompactViewport()
    const { container } = render(<ScrollChromeProbe />)
    const scroller = container.querySelector<HTMLElement>('.test-scroll-area')!
    const resizeScroller = configureScroller(scroller)

    fireScroll(scroller, 0)
    fireScroll(scroller, 16)
    expect(container.querySelector('.test-scroll-shell')?.getAttribute('data-scroll-hidden')).toBe(
      'true',
    )

    fireScroll(scroller, 800)
    resizeScroller(500)
    fireScroll(scroller, 700)

    expect(container.querySelector('.test-scroll-shell')?.getAttribute('data-scroll-hidden')).toBe(
      'true',
    )
  })

  it('reveals at the top even after collapsing chrome removes the remaining scroll range', () => {
    enableCompactViewport()
    const { container } = render(<ScrollChromeProbe />)
    const scroller = container.querySelector<HTMLElement>('.test-scroll-area')!
    const resizeScroller = configureScroller(scroller)

    fireScroll(scroller, 0)
    fireScroll(scroller, 16)
    expect(container.querySelector('.test-scroll-shell')?.getAttribute('data-scroll-hidden')).toBe(
      'true',
    )

    resizeScroller(1200)
    fireScroll(scroller, 0)
    expect(container.querySelector('.test-scroll-shell')?.getAttribute('data-scroll-hidden')).toBe(
      'false',
    )
  })
})
