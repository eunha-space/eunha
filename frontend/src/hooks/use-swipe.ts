import { useEffect, useRef, type RefObject } from 'react'

// Near the screen's sides the system's own back and forward swipes start.
const EDGE = 24
// A finger that has moved less than this has not chosen a direction yet.
const SLOP = 10
// How far back, in milliseconds, the speed a finger leaves at is measured.
const RECENT = 100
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

export interface Swipe {
  /** The finger has moved `dx` pixels sideways, right of where it began if positive. */
  onMove: (dx: number) => void
  /** It has let go, at `velocity` pixels a millisecond. */
  onEnd: (dx: number, velocity: number) => void
  /** The system took the gesture, or a second finger came down. */
  onCancel: () => void
}

/**
 * While `enabled`, follows a finger that goes sideways, from wherever on the
 * page it starts. One that goes up or down first is the page's scroll and is
 * left alone, however it goes on. With `inside`, only one that starts there.
 */
export function useSwipe(enabled: boolean, swipe: Swipe, inside?: RefObject<HTMLElement | null>) {
  const latest = useRef(swipe)
  latest.current = swipe
  useEffect(() => {
    if (!enabled) return
    let start: { x: number; y: number } | null = null
    // Where the finger was as it chose sideways, so what follows it does not
    // start with a jump.
    let origin: number | null = null
    let trail: { x: number; at: number }[] = []
    const drop = () => {
      start = null
      if (origin === null) return
      origin = null
      latest.current.onCancel()
    }
    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return drop()
      const touch = event.touches[0]
      const target = event.target instanceof Element ? event.target : null
      origin = null
      start =
        touch.clientX > EDGE &&
        touch.clientX < window.innerWidth - EDGE &&
        !document.querySelector(OVERLAY) &&
        !target?.closest(FIELD) &&
        (!inside || !!inside.current?.contains(target)) &&
        !scrollsSideways(target) &&
        !window.getSelection()?.toString()
          ? { x: touch.clientX, y: touch.clientY }
          : null
    }
    const onMove = (event: TouchEvent) => {
      if (!start) return
      const { clientX: x, clientY: y } = event.touches[0]
      if (origin === null) {
        const dx = Math.abs(x - start.x)
        const dy = Math.abs(y - start.y)
        if (Math.max(dx, dy) < SLOP) return
        if (dx <= dy) {
          start = null
          return
        }
        origin = start.x + Math.sign(x - start.x) * SLOP
        trail = []
      }
      trail = [...trail.filter((p) => event.timeStamp - p.at < RECENT), { x, at: event.timeStamp }]
      latest.current.onMove(x - origin)
    }
    const onEnd = (event: TouchEvent) => {
      start = null
      if (origin === null) return
      const { clientX: x } = event.changedTouches[0]
      const dx = x - origin
      origin = null
      // A finger that rested before it let go leaves no trail, and no speed.
      const from = trail.find((p) => event.timeStamp - p.at < RECENT)
      latest.current.onEnd(dx, from ? (x - from.x) / Math.max(1, event.timeStamp - from.at) : 0)
    }
    window.addEventListener('touchstart', onStart, { passive: true })
    window.addEventListener('touchmove', onMove, { passive: true })
    window.addEventListener('touchend', onEnd)
    window.addEventListener('touchcancel', drop)
    return () => {
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchmove', onMove)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', drop)
    }
  }, [enabled, inside])
}
