import { useEffect, useState } from 'react'

const SCROLL_BREAKPOINT = '(max-width: 1024px)'
const SCROLL_THRESHOLD = 10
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

function isEditableTarget(target: EventTarget | null): target is HTMLElement {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      Boolean(target.closest('input, textarea, select, [contenteditable="true"]')))
  )
}

/** Hides compact navigation chrome while a page scrolls down and reveals it on reverse scroll. */
export function useScrollAwareChrome(scopeSelector: string, resetKey: string | number) {
  const [scrollState, setScrollState] = useState({ resetKey, hidden: false })

  useEffect(() => {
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
    const scrollPositions = new WeakMap<HTMLElement, number>()
    const scrollRanges = new WeakMap<HTMLElement, number>()

    const resetDirection = () => {
      activeScroller = null
      accumulatedDirection = 0
      accumulatedDistance = 0
    }

    const seedScrollPositions = () => {
      document.querySelectorAll<HTMLElement>(scopeSelector).forEach((scope) => {
        scope.querySelectorAll<HTMLElement>(SCROLL_REGION_SELECTOR).forEach((element) => {
          if (isVerticalScroller(element)) {
            scrollPositions.set(element, Math.max(0, element.scrollTop))
            scrollRanges.set(element, Math.max(0, element.scrollHeight - element.clientHeight))
          }
        })
      })
    }

    const handleScroll = (event: Event) => {
      if (!isEnabled || !(event.target instanceof HTMLElement)) return
      const scroller = event.target
      if (!scroller.closest(scopeSelector)) return
      const overflowY = window.getComputedStyle(scroller).overflowY
      if (overflowY !== 'auto' && overflowY !== 'scroll' && overflowY !== 'overlay') return

      const currentTop = Math.max(0, scroller.scrollTop)
      const currentRange = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
      const previousTop = scrollPositions.get(scroller) ?? 0
      const previousRange = scrollRanges.get(scroller) ?? currentRange
      scrollPositions.set(scroller, currentTop)
      scrollRanges.set(scroller, currentRange)
      if (currentTop === 0) {
        resetDirection()
        setHidden(false)
        return
      }
      if (isInputFocused || !isVerticalScroller(scroller)) return

      const delta = currentTop - previousTop
      const rangeDelta = currentRange - previousRange
      const wasAtBottom = previousTop >= previousRange - 2
      const isAtBottom = currentTop >= currentRange - 2
      if (wasAtBottom && isAtBottom && Math.abs(delta - rangeDelta) <= 2) {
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

      if (accumulatedDistance >= SCROLL_THRESHOLD) {
        setHidden(direction > 0)
        accumulatedDistance = 0
      }
    }

    const handleFocusIn = (event: FocusEvent) => {
      if (!isEditableTarget(event.target)) return
      isInputFocused = true
      resetDirection()
      setHidden(false)
    }

    const handleFocusOut = (event: FocusEvent) => {
      if (!isEditableTarget(event.target)) return
      isInputFocused = false
      if (activeScroller) {
        scrollPositions.set(activeScroller, Math.max(0, activeScroller.scrollTop))
        scrollRanges.set(
          activeScroller,
          Math.max(0, activeScroller.scrollHeight - activeScroller.clientHeight),
        )
      }
      resetDirection()
      setHidden(false)
    }

    const handleBreakpointChange = (event: MediaQueryListEvent) => {
      isEnabled = event.matches
      resetDirection()
      setHidden(false)
      seedScrollPositions()
    }

    seedScrollPositions()
    document.addEventListener('scroll', handleScroll, { capture: true, passive: true })
    document.addEventListener('focusin', handleFocusIn, true)
    document.addEventListener('focusout', handleFocusOut, true)
    media?.addEventListener?.('change', handleBreakpointChange)

    return () => {
      document.removeEventListener('scroll', handleScroll, true)
      document.removeEventListener('focusin', handleFocusIn, true)
      document.removeEventListener('focusout', handleFocusOut, true)
      media?.removeEventListener?.('change', handleBreakpointChange)
    }
  }, [resetKey, scopeSelector])

  return scrollState.resetKey === resetKey && scrollState.hidden
}
