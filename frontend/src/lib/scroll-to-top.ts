// Going back to the top of a timeline: clicking the navigation's row for the
// page already open (or pressing `.`), the Show new posts button, and a
// column's title. It glides there quickly, as X's does, rather than jumping,
// so the reader sees where they went; the browser's own `smooth` takes its
// time over a long way and is not the same in every browser.
import { motionReduced } from '@/lib/motion.ts'

// The whole glide, however far it goes.
const MS = 250
// From further down than this many screens it starts this far from the top,
// so it is as quick from a thousand posts down as from ten, and never has to
// draw everything between on the way.
const SCREENS = 1.5

// What a reader does that stops a glide under way: they have taken over.
const TAKEN_OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

let current: (() => void) | null = null

/** What scrolls `node`: an advanced layout's column, or the page (`null`). */
export function scrollerOf(node: Element | null): HTMLElement | null {
  for (let el = node?.parentElement; el && el !== document.body; el = el.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(el).overflowY)) return el
  }
  return null
}

const easeOut = (t: number) => 1 - (1 - t) ** 3

/**
 * Scrolls `target` to its top, quickly, then calls `done`. Straight there for
 * a reader who asked for less motion. Already there, or pulled down past it
 * (an iPhone's page is above its top while it springs back from a pull to
 * refresh), it is left alone, and `done` is called at once. A wheel, touch,
 * click or key on the way stops it where it is, and `done` is not called.
 * `floor` stops it that far down instead, for a page whose list starts there.
 */
export function scrollToTop(target: HTMLElement | Window = window, done?: () => void, floor = 0) {
  current?.()
  const at = () => (target instanceof Window ? target.scrollY : target.scrollTop)
  const to = (top: number) => target.scrollTo({ top, behavior: 'instant' })
  const from = at()
  if (from <= floor) {
    done?.()
    return
  }
  if (motionReduced()) {
    to(floor)
    done?.()
    return
  }
  const screen = target instanceof Window ? target.innerHeight : target.clientHeight
  const start = Math.min(from, floor + screen * SCREENS)
  if (start < from) to(start)

  let frame = 0
  const stop = () => {
    cancelAnimationFrame(frame)
    for (const event of TAKEN_OVER) window.removeEventListener(event, stop, true)
    if (current === stop) current = null
  }
  current = stop
  let began: number | null = null
  const step = (now: number) => {
    if (began === null) {
      began = now
      // Only from the first frame: the click or key that started it is
      // still on its way and must not stop it.
      for (const event of TAKEN_OVER) window.addEventListener(event, stop, { capture: true, passive: true })
    }
    const t = Math.min(1, (now - began) / MS)
    to(Math.round(floor + (start - floor) * (1 - easeOut(t))))
    if (t < 1) {
      frame = requestAnimationFrame(step)
      return
    }
    stop()
    done?.()
  }
  frame = requestAnimationFrame(step)
}
