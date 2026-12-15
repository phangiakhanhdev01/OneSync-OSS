import { useEffect } from 'react'

const editableSelector =
  'input, textarea, select, [contenteditable="true"], [role="combobox"], [role="spinbutton"]'

export function useVisualViewportSafety() {
  useEffect(() => {
    const root = document.documentElement
    const viewport = window.visualViewport
    let focusTimeout = 0
    const updateViewport = () => {
      const visibleHeight = Math.max(1, Math.round(viewport?.height ?? window.innerHeight))
      const visibleTop = Math.max(0, Math.round(viewport?.offsetTop ?? 0))
      root.style.setProperty('--onesync-visual-viewport-height', `${visibleHeight}px`)
      root.style.setProperty('--onesync-visual-viewport-top', `${visibleTop}px`)

      const active = document.activeElement
      if (!(active instanceof HTMLElement) || !active.matches(editableSelector)) return

      window.requestAnimationFrame(() => {
        if (typeof active.scrollIntoView !== 'function') return
        const bounds = active.getBoundingClientRect()
        const top = viewport?.offsetTop ?? 0
        const bottom = top + (viewport?.height ?? window.innerHeight)
        if (bounds.top < top + 12 || bounds.bottom > bottom - 12) {
          active.scrollIntoView({
            block: 'nearest',
            inline: 'nearest',
            behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
              ? 'auto'
              : 'smooth',
          })
        }
      })
    }

    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && event.target.matches(editableSelector)) {
        window.clearTimeout(focusTimeout)
        focusTimeout = window.setTimeout(updateViewport, 120)
      }
    }

    updateViewport()
    window.addEventListener('resize', updateViewport)
    window.addEventListener('focusin', onFocusIn)
    viewport?.addEventListener('resize', updateViewport)
    viewport?.addEventListener('scroll', updateViewport)

    return () => {
      window.clearTimeout(focusTimeout)
      window.removeEventListener('resize', updateViewport)
      window.removeEventListener('focusin', onFocusIn)
      viewport?.removeEventListener('resize', updateViewport)
      viewport?.removeEventListener('scroll', updateViewport)
      root.style.removeProperty('--onesync-visual-viewport-height')
      root.style.removeProperty('--onesync-visual-viewport-top')
    }
  }, [])
}
