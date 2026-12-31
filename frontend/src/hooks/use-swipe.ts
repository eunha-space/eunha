import { useEffect, useRef, type RefObject } from 'react'

// Near the screen's sides the system's own back and forward swipes start.
const EDGE = 24
// A finger that has moved less than this has not chosen a direction yet. It is
// less than it takes the page to start to scroll, which would go on under a
// finger going aslant.
const HOLD = 6
// What a swipe moves follows the finger once it has gone this far.
const SLOP = 10
// How far back, in milliseconds, the speed a finger leaves at is measured.
const RECENT = 100
// A drawer, dialog or menu open over the page takes the gesture for itself,
// as does a field being typed in, whose text a finger selects, or a slider.
export const OVERLAY = '[data-slot="sheet-content"], [role="dialog"], [role="alertdialog"], [role="menu"], .phone-sheet[data-open]'
const FIELD = 'input, textarea, [contenteditable]'
const SLIDER = 'input[type="range"], [role="slider"]'

function isFieldInUse(target: Element) {
  if (target.closest(SLIDER)) return true
  const field = target.closest<HTMLElement>(FIELD)
  if (!field?.matches(':focus')) return false
  // Pages open with the keyboard up for theirs: empty, it has no text.
  return ((field as HTMLInputElement).value ?? field.textContent) !== ''
}

// Something between the finger and the page that scrolls sideways itself
// (a row of chips, a wide table) keeps the swipe.
function scrollsSideways(element: Element | null) {
  for (let el = element; el && el !== document.body; el = el.parentElement) {
    // The timelines' row on iPhone, which `from` has looked at.
    if (el.classList.contains('timeline-scroller')) return false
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

export interface SwipeLimits {
  /** Only a finger going this way: 1 is right, -1 left. */
  way?: 1 | -1
  /** Whether the swipe may start here; a drawer open over the page and a row
      that scrolls sideways may then have a say of their own. */
  from?: (touch: Touch, target: Element | null) => boolean
  /** Whether one starting here, where `from` lets it, is taken from whatever
      it is on, such as a row that scrolls sideways. */
  takes?: (touch: Touch) => boolean
}

/** Not in a field being typed in, a row that scrolls sideways, or a selection of text. */
const isFree = (target: Element | null) =>
  !(target && isFieldInUse(target)) && !scrollsSideways(target) && !window.getSelection()?.toString()

/** Clear of the screen's sides, where the system's own swipes start. */
export const isClearOfEdges = (touch: Touch) => touch.clientX > EDGE && touch.clientX < window.innerWidth - EDGE

/** At the screen's left side, where the system's own swipe back starts. */
export const isAtStart = (touch: Touch) => touch.clientX <= EDGE

/**
 * While `enabled`, follows a finger that goes sideways, from wherever on the
 * page it starts. One that goes up or down first is the page's scroll and is
 * left alone, however it goes on. With `inside`, only one that starts there.
 */
export function useSwipe(enabled: boolean, swipe: Swipe, inside?: RefObject<HTMLElement | null>, limits?: SwipeLimits) {
  const latest = useRef(swipe)
  latest.current = swipe
  const limit = useRef(limits)
  limit.current = limits
  useEffect(() => {
    if (!enabled) return
    let start: { x: number; y: number } | null = null
    // Where the finger was as it chose sideways, so what follows it does not
    // start with a jump.
    let origin: number | null = null
    let trail: { x: number; at: number }[] = []
    let taken = false
    // Which way the swipe goes, once it has chosen: the page is held still for it.
    let holding = 0
    // What the finger is on may leave the page as it changes under it. What is
    // heard of the finger from then on is heard there alone.
    let unfollow = () => {}
    const follow = (target: EventTarget) => {
      const heard = { touchmove: onMove, touchend: onEnd, touchcancel: drop }
      const types = Object.keys(heard) as (keyof typeof heard)[]
      const hear = (event: Event) => {
        if (!(target as Node).isConnected) heard[event.type as keyof typeof heard](event as TouchEvent)
      }
      for (const type of types) target.addEventListener(type, hear, { passive: false })
      unfollow = () => {
        for (const type of types) target.removeEventListener(type, hear)
      }
    }
    const drop = () => {
      start = null
      if (origin === null) return
      origin = null
      latest.current.onCancel()
    }
    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return drop()
      unfollow()
      const touch = event.touches[0]
      const target = event.target instanceof Element ? event.target : null
      origin = null
      holding = 0
      taken = limit.current?.takes?.(touch) ?? false
      start =
        (limit.current?.from?.(touch, target) ?? (isClearOfEdges(touch) && !document.querySelector(OVERLAY))) &&
        (!inside || !!inside.current?.contains(target)) &&
        (taken || isFree(target))
          ? { x: touch.clientX, y: touch.clientY }
          : null
      if (start && event.target) follow(event.target)
    }
    const onMove = (event: TouchEvent) => {
      if (!start) return
      const { clientX: x, clientY: y } = event.touches[0]
      // From its first move, or a row under it has begun to scroll by then.
      if (taken && event.cancelable && (origin !== null || x - start.x > Math.abs(y - start.y))) event.preventDefault()
      const way = Math.sign(x - start.x)
      if (origin === null && !holding) {
        const dx = Math.abs(x - start.x)
        const dy = Math.abs(y - start.y)
        if (Math.max(dx, dy) < HOLD) return
        // A scroll already under way cannot be held: it has a finger going aslant
        // to itself, and does not move under one going straight to the side.
        const scrolls = !event.cancelable && dx < 2 * dy
        if (dx <= dy || way === -(limit.current?.way ?? 0) || scrolls) {
          start = null
          return
        }
        holding = way
      }
      if (holding && event.cancelable) event.preventDefault()
      if (origin === null) {
        if ((x - start.x) * holding < SLOP) return
        origin = start.x + way * SLOP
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
    window.addEventListener('touchmove', onMove, { passive: false })
    window.addEventListener('touchend', onEnd)
    window.addEventListener('touchcancel', drop)
    return () => {
      unfollow()
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchmove', onMove)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', drop)
    }
  }, [enabled, inside])
}
