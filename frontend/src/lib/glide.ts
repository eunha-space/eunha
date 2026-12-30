// Scrolling that glides, for where the web client itself moves the page: back
// to a timeline's top (`scrollToTop`), and to the next post with J and K
// (`scrollToPost`). Quick, as X's is, so the reader sees where they went and
// is never kept waiting; the browser's own `smooth` takes its time over a
// long way and is not the same in every browser.

/** The whole glide, however far it goes. */
export const GLIDE_MS = 250
// From further away than this many screens it starts this far from where it
// is going, so it is as quick over a thousand posts as over ten, and never
// has to draw everything between on the way.
const SCREENS = 1.5
// iOS's own scroll to the top, as measured from a tap on its status bar: each
// moment covers the same share of what is left, about two thirds in this many
// milliseconds, from however far away. It sets off at full speed and settles
// for the better part of a second.
const SETTLE_MS = 100
// The most one frame of a glide covers. Posts are drawn or the page loads again
// as it sets off, and a frame held up by that would otherwise take the fastest
// part in one jump.
const FRAME_MS = 34

export type Scroller = HTMLElement | Window

export const scrollTopOf = (target: Scroller) => (target instanceof Window ? target.scrollY : target.scrollTop)
export const jump = (target: Scroller, top: number) => target.scrollTo({ top, behavior: 'instant' })

/** What scrolls `node`: an advanced layout's column, or the page (`null`). */
export function scrollerOf(node: Element | null): HTMLElement | null {
  for (let el = node?.parentElement; el && el !== document.body; el = el.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(el).overflowY)) return el
  }
  return null
}

const easeOut = (t: number) => 1 - (1 - t) ** 3

let current: { target: Scroller; to: number; stop: () => void } | null = null

/** Stops the glide under way, if there is one, where it is. */
export const stopGlide = () => current?.stop()

/** Where the glide under way is taking `target`, or `null` if none is. */
export const glidingTo = (target: Scroller) => (current?.target === target ? current.to : null)

/**
 * Glides `target` to `to`, then calls `done`. A wheel, touch, click or key on
 * the way stops it where it is, as the reader has taken over, and `stopped` is
 * called instead. `onKey` decides about a key instead. `settle` moves as iOS
 * does (`SETTLE_MS`), over the whole way, rather than for `ms`. Pressing what
 * started it (`data-glides`, or for `settle` the link of the page already open)
 * does not stop it, as the press asks for the same glide again and would only
 * make it stutter.
 */
export function glide(
  target: Scroller,
  to: number,
  { ms = GLIDE_MS, settle = false, done, stopped, onKey }: {
    ms?: number
    settle?: boolean
    done?: () => void
    stopped?: () => void
    onKey?: (event: KeyboardEvent) => void
  } = {},
) {
  // One that takes over from another is already moving, so its time runs from
  // now; any other's from its first frame, however long that takes to come.
  let last = current ? performance.now() : null
  stopGlide()
  const reach = (target instanceof Window ? target.innerHeight : target.clientHeight) * SCREENS
  const from = scrollTopOf(target)
  const start = settle ? from : Math.min(to + reach, Math.max(to - reach, from))
  if (start !== from) jump(target, start)

  let frame = 0
  const listeners = new AbortController()
  const finish = () => {
    cancelAnimationFrame(frame)
    listeners.abort()
    if (current?.stop !== stop) return false
    current = null
    return true
  }
  const stop = () => {
    if (finish()) stopped?.()
  }
  const press = (event: Event) => {
    const again = settle ? 'a[aria-current="page"], [data-glides]' : '[data-glides]'
    if (event.target instanceof Element && event.target.closest(again)) return
    stop()
  }
  current = { target, to, stop }
  let listening = false
  let elapsed = 0
  const step = (now: number) => {
    elapsed += Math.min(FRAME_MS, Math.max(0, now - (last ?? now)))
    last = now
    if (!listening) {
      listening = true
      // Only from the first frame: the click or key that started it is
      // still on its way and must not stop it.
      const options = { capture: true, passive: true, signal: listeners.signal }
      window.addEventListener('wheel', stop, options)
      for (const event of ['touchstart', 'pointerdown']) window.addEventListener(event, press, options)
      window.addEventListener('keydown', onKey ?? stop, options)
    }
    const left = (start - to) * (settle ? Math.exp(-elapsed / SETTLE_MS) : 1 - easeOut(Math.min(1, elapsed / ms)))
    if (settle ? Math.abs(left) >= 0.5 : elapsed < ms) {
      jump(target, Math.round(to + left))
      frame = requestAnimationFrame(step)
      return
    }
    jump(target, to)
    finish()
    done?.()
  }
  frame = requestAnimationFrame(step)
}
