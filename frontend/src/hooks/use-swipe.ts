import { useEffect, useRef } from 'react'

/** How far, in CSS pixels, a finger must travel sideways to count. */
const SWIPE_DISTANCE = 64
// Near the screen's sides the system's own back and forward swipes start.
const EDGE = 24
// A drawer, dialog or menu open over the page takes the gesture for itself,
// as do the fields one types in.
export const OVERLAY = '[data-slot="sheet-content"], [role="dialog"], [role="alertdialog"], [role="menu"]'
const FIELD = 'input, textarea, select, [contenteditable]'

// Something between the finger and the page that scrolls sideways itself
// (a row of chips, a wide table) keeps the swipe.
function scrollsSideways(element: Element | null) {
  for (let el = element; el && el !== document.body; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth) {
      const overflow = getComputedStyle(el).overflowX
      if (overflow === 'auto' || overflow === 'scroll') return true
    }
  }
  return false
}

/**
 * While `enabled`, calls `onSwipe` with the way a finger went, from wherever
 * on the page it starts. A swipe that is more up and down than sideways is
 * the page's scroll and is left alone.
 */
export function useSwipe(enabled: boolean, onSwipe: (direction: 'left' | 'right') => void) {
  const callback = useRef(onSwipe)
  callback.current = onSwipe
  useEffect(() => {
    if (!enabled) return
    let start: { x: number; y: number } | null = null
    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      const target = event.target instanceof Element ? event.target : null
      start =
        event.touches.length === 1 &&
        touch.clientX > EDGE &&
        touch.clientX < window.innerWidth - EDGE &&
        !document.querySelector(OVERLAY) &&
        !target?.closest(FIELD) &&
        !scrollsSideways(target)
          ? { x: touch.clientX, y: touch.clientY }
          : null
    }
    const onEnd = (event: TouchEvent) => {
      if (!start) return
      const touch = event.changedTouches[0]
      const dx = touch.clientX - start.x
      const dy = touch.clientY - start.y
      start = null
      if (Math.abs(dx) < SWIPE_DISTANCE || Math.abs(dx) < Math.abs(dy) * 2) return
      if (window.getSelection()?.toString()) return
      callback.current(dx < 0 ? 'left' : 'right')
    }
    const onCancel = () => {
      start = null
    }
    window.addEventListener('touchstart', onStart, { passive: true })
    window.addEventListener('touchend', onEnd)
    window.addEventListener('touchcancel', onCancel)
    return () => {
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', onCancel)
    }
  }, [enabled])
}
