import { useEffect, useState } from 'react'

const SCROLL_BREAKPOINT = '(max-width: 1024px)'
const SCROLL_THRESHOLD = 10
const WHEEL_SCROLL_WINDOW_MS = 120
const SCROLL_REGION_SELECTOR = [
  '.page-content',
  '.remote-content',
  '.remote-page__body',
  '.history-table-scroll',
  '.remote-table-scroll',
  '.remote-account-table-scroll',
].join(', ')

function isVerticalScroller(element: HTMLElement) {
  if (element.scrollHeight <= element.clientHeight + 1) return false
  const overflowY = window.getComputedStyle(element).overflowY
  return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay'
}

function readScrollGeometry(scroller: HTMLElement) {
  return {
    top: Math.max(0, scroller.scrollTop),
    contentHeight: scroller.scrollHeight,
    viewportHeight: scroller.clientHeight,
    viewportWidth: scroller.clientWidth,
  }
}

type ScrollGeometry = ReturnType<typeof readScrollGeometry>

function hasScrollGeometryChanged(previous: ScrollGeometry, current: ScrollGeometry) {
  return (
    previous.viewportHeight !== current.viewportHeight ||
    previous.viewportWidth !== current.viewportWidth ||
    previous.contentHeight !== current.contentHeight
  )
}

function isEditableTarget(target: EventTarget | null): target is HTMLElement {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      Boolean(target.closest('input, textarea, select, [contenteditable="true"]')))
  )
}

/** Hides compact navigation chrome while a page scrolls down and reveals it on reverse scroll. */
export function useScrollAwareChrome(
  scopeSelector: string,
  resetKey: string | number,
  { enabled = true, overlay = false }: { enabled?: boolean; overlay?: boolean } = {},
) {
  const [scrollState, setScrollState] = useState({ resetKey, hidden: false })

  useEffect(() => {
    if (!enabled) return
    const threshold = overlay ? 24 : SCROLL_THRESHOLD
    const setHidden = (hidden: boolean) =>
      setScrollState((current) =>
        current.resetKey === resetKey && current.hidden === hidden ? current : { resetKey, hidden },
      )
    const media =
      typeof window.matchMedia === 'function' ? window.matchMedia(SCROLL_BREAKPOINT) : null
    let isEnabled = media?.matches ?? false
    let isInputFocused = false
    let activeScroller: HTMLElement | null = null
    let accumulatedDirection = 0
    let accumulatedDistance = 0
    let wheelInput: { scroller: HTMLElement; direction: number; at: number } | null = null
    const scrollGeometry = new WeakMap<HTMLElement, ScrollGeometry>()

    const resetDirection = () => {
      activeScroller = null
      accumulatedDirection = 0
      accumulatedDistance = 0
    }

    const scrollRegions = () =>
      Array.from(document.querySelectorAll(scopeSelector)).flatMap((scope) =>
        Array.from(scope.querySelectorAll<HTMLElement>(SCROLL_REGION_SELECTOR)),
      )

    const seedScrollPositions = () => {
      for (const element of scrollRegions()) {
        if (isVerticalScroller(element)) scrollGeometry.set(element, readScrollGeometry(element))
      }
    }

    const handleWheel = (event: WheelEvent) => {
      if (!isEnabled || isInputFocused || event.ctrlKey || event.shiftKey) return
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || !(event.target instanceof Element))
        return
      const scroller = event.target.closest<HTMLElement>(SCROLL_REGION_SELECTOR)
      if (!scroller?.closest(scopeSelector) || !isVerticalScroller(scroller)) return
      wheelInput = { scroller, direction: Math.sign(event.deltaY), at: performance.now() }
    }

    const handleScroll = (event: Event) => {
      if (!isEnabled || !(event.target instanceof HTMLElement)) return
      const scroller = event.target
      if (!scroller.closest(scopeSelector)) return
      if (overlay && !scroller.matches(SCROLL_REGION_SELECTOR)) return
      const style = window.getComputedStyle(scroller)
      const overflowY = style.overflowY
      if (overflowY !== 'auto' && overflowY !== 'scroll' && overflowY !== 'overlay') return

      const current = readScrollGeometry(scroller)
      const previous = scrollGeometry.get(scroller)
      scrollGeometry.set(scroller, current)
      const delta = current.top - (previous?.top ?? 0)
      const wheel = wheelInput?.scroller === scroller ? wheelInput : null
      if (wheel) wheelInput = null
      const followsWheel =
        wheel !== null &&
        Math.sign(delta) === wheel.direction &&
        performance.now() - wheel.at <= WHEEL_SCROLL_WINDOW_MS
      // At the start of an overlay page the scrolling content still includes a
      // spacer for the visible bar. Keep it covered until that spacer scrolls away.
      const overlayInset = overlay ? Number.parseFloat(style.scrollPaddingBlockStart) || 0 : 0
      if (current.top === 0 || current.top < overlayInset) {
        resetDirection()
        setHidden(false)
        return
      }
      if (isInputFocused || current.contentHeight <= current.viewportHeight + 1) return
      if (
        overlay &&
        document.activeElement?.matches(
          '.remote-header :focus-visible, .remote-sidebar :focus-visible',
        ) &&
        document.activeElement.closest(scopeSelector)
      ) {
        resetDirection()
        return
      }

      // Collapsing or revealing compact chrome changes the scrollport. Scroll anchoring
      // can then move scrollTop even in the middle of the page. Do not let that motion
      // reverse the chrome again. Allow a matching wheel event to carry direction
      // through a Desktop transition; consume it so later anchoring stays ignored.
      if (previous && !followsWheel && hasScrollGeometryChanged(previous, current)) {
        resetDirection()
        return
      }
      if (Math.abs(delta) < 2) return
      if (activeScroller !== scroller) {
        activeScroller = scroller
        accumulatedDirection = 0
        accumulatedDistance = 0
      }

      const direction = Math.sign(delta)
      if (direction !== accumulatedDirection) {
        accumulatedDirection = direction
        accumulatedDistance = 0
      }
      accumulatedDistance += Math.abs(delta)

      if (accumulatedDistance >= threshold) {
        setHidden(direction > 0)
        accumulatedDistance = 0
      }
    }

    const revealForKeyboard = (event: KeyboardEvent) => {
      if (!isEnabled || event.key !== 'Tab') return
      if (
        event.target instanceof HTMLElement &&
        event.target !== document.body &&
        !event.target.closest(scopeSelector)
      )
        return
      resetDirection()
      setHidden(false)
    }

    const handleFocusIn = (event: FocusEvent) => {
      if (
        overlay &&
        event.target instanceof HTMLElement &&
        event.target.closest(scopeSelector) &&
        event.target.closest('.remote-header, .remote-sidebar, .remote-skip-link')
      ) {
        resetDirection()
        setHidden(false)
      }
      if (!isEditableTarget(event.target)) return
      isInputFocused = true
      resetDirection()
      setHidden(false)
    }

    const handleFocusOut = (event: FocusEvent) => {
      if (!isEditableTarget(event.target)) return
      isInputFocused = false
      if (activeScroller) scrollGeometry.set(activeScroller, readScrollGeometry(activeScroller))
      resetDirection()
      setHidden(false)
    }

    const handleBreakpointChange = (event: MediaQueryListEvent) => {
      wheelInput = null
      isEnabled = event.matches
      resetDirection()
      setHidden(false)
      seedScrollPositions()
    }

    seedScrollPositions()
    // Desktop can resize the scrollport without moving its scroll position.
    // Refresh that baseline before the next gesture. Leave moved scroll positions
    // to the scroll handler so a layout-driven anchor or clamp is not input.
    const resizeObserver =
      !overlay && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            if (!isEnabled) return
            for (const { target } of entries) {
              if (!(target instanceof HTMLElement)) continue
              const current = readScrollGeometry(target)
              const previous = scrollGeometry.get(target)
              if (
                !previous ||
                (current.top === previous.top && hasScrollGeometryChanged(previous, current))
              ) {
                scrollGeometry.set(target, current)
                if (activeScroller === target) resetDirection()
              }
            }
          })
        : null
    if (resizeObserver) {
      for (const region of scrollRegions()) resizeObserver.observe(region)
    }

    // The LAN shell reclaims space once a gesture settles. Seed the new geometry
    // even when that layout change emits no scroll event (e.g. already at the top).
    const layoutObserver =
      overlay && typeof MutationObserver !== 'undefined'
        ? new MutationObserver((records) => {
            if (
              records.some(
                (record) =>
                  record.target instanceof Element && record.target.matches(scopeSelector),
              )
            ) {
              resetDirection()
              seedScrollPositions()
            }
          })
        : null
    layoutObserver?.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-scroll-expanded'],
    })
    document.addEventListener('scroll', handleScroll, { capture: true, passive: true })
    document.addEventListener('focusin', handleFocusIn, true)
    document.addEventListener('focusout', handleFocusOut, true)
    if (overlay) document.addEventListener('keydown', revealForKeyboard, true)
    else document.addEventListener('wheel', handleWheel, { capture: true, passive: true })
    media?.addEventListener?.('change', handleBreakpointChange)

    return () => {
      resizeObserver?.disconnect()
      layoutObserver?.disconnect()
      document.removeEventListener('scroll', handleScroll, true)
      document.removeEventListener('focusin', handleFocusIn, true)
      document.removeEventListener('focusout', handleFocusOut, true)
      if (overlay) document.removeEventListener('keydown', revealForKeyboard, true)
      else document.removeEventListener('wheel', handleWheel, true)
      media?.removeEventListener?.('change', handleBreakpointChange)
    }
  }, [enabled, overlay, resetKey, scopeSelector])

  return enabled && scrollState.resetKey === resetKey && scrollState.hidden
}
