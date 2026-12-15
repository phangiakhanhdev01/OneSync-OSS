import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useVisualViewportSafety } from './useVisualViewportSafety'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function ViewportProbe() {
  useVisualViewportSafety()
  return <input aria-label="Search" />
}

describe('useVisualViewportSafety', () => {
  it('tracks the visible viewport and keeps a focused field above the virtual keyboard', () => {
    const originalViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport')
    let height = 800
    let offsetTop = 0
    const viewport = new EventTarget() as VisualViewport
    Object.defineProperties(viewport, {
      height: { configurable: true, get: () => height },
      offsetTop: { configurable: true, get: () => offsetTop },
    })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0)
      return 1
    })
    const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: false })),
    })

    const view = render(<ViewportProbe />)
    const input = screen.getByRole('textbox', { name: 'Search' })
    const scrollIntoView = vi.fn()
    Object.defineProperty(input, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        top: 376,
        bottom: 416,
        left: 16,
        right: 200,
        width: 184,
        height: 40,
        x: 16,
        y: 376,
        toJSON: () => ({}),
      }),
    })
    Object.defineProperty(input, 'scrollIntoView', { configurable: true, value: scrollIntoView })

    expect(
      document.documentElement.style.getPropertyValue('--onesync-visual-viewport-height'),
    ).toBe('800px')
    input.focus()
    height = 400
    offsetTop = 12
    viewport.dispatchEvent(new Event('resize'))

    expect(
      document.documentElement.style.getPropertyValue('--onesync-visual-viewport-height'),
    ).toBe('400px')
    expect(document.documentElement.style.getPropertyValue('--onesync-visual-viewport-top')).toBe(
      '12px',
    )
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: 'nearest',
      inline: 'nearest',
      behavior: 'smooth',
    })

    view.unmount()
    expect(
      document.documentElement.style.getPropertyValue('--onesync-visual-viewport-height'),
    ).toBe('')
    if (originalMatchMedia) Object.defineProperty(window, 'matchMedia', originalMatchMedia)
    else Reflect.deleteProperty(window, 'matchMedia')
    if (originalViewport) Object.defineProperty(window, 'visualViewport', originalViewport)
    else Reflect.deleteProperty(window, 'visualViewport')
  })
})
