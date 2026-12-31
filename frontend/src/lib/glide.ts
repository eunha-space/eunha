// Scrolling that glides, for where the web client itself moves the page: back
// to a timeline's top (`scrollToTop`), and to the next post with J and K
// (`scrollToPost`). Quick, as X's is, so the reader sees where they went and
// is never kept waiting; the browser's own `smooth` takes its time over a
// long way and is not the same in every browser.

/** The whole glide, however far it goes. */
export const GLIDE_MS = 250
/**
 * One over the whole way (`whole`). It sets off as fast as iOS's own scroll to
 * the top, at a hundredth of the way each millisecond, but lands: iOS's covers
 * the same share of what is left each moment, and so spends half a second on
 * the last finger's breadth, however far it came.
 */
export const WHOLE_MS = 300
// From further away than this many screens it starts this far from where it
// is going, so it is as quick over a thousand posts as over ten, and never
// has to draw everything between on the way.
const SCREENS = 1.5
// The most one frame of a glide covers. Posts are drawn or the page loads again
// as it sets off, and a frame held up by that would otherwise take the fastest
// part in one jump.
const FRAME_MS = 34
// How far behind the screen a page's own word on its place is, while the
// browser carries it on by itself: a frame to hear of it, and one to be drawn.
const BEHIND_MS = 34

export type Scroller = HTMLElement | Window

export const scrollTopOf = (target: Scroller) => (target instanceof Window ? target.scrollY : target.scrollTop)
export const jump = (target: Scroller, top: number) => target.scrollTo({ top, behavior: 'instant' })

// Whoever holds a page's place, to be told that it is let go of.
const holders = new Set<() => void>()
/**
 * Has `letGo` called once `movesOn` says that the page is taken somewhere else,
 * until undone. A touch, wheel or key on the page says as much by itself, but an
 * app's own button that takes it there is none of these.
 */
export function onMovedOn(letGo: () => void): () => void {
  holders.add(letGo)
  return () => { holders.delete(letGo) }
}
/** Says that `target` is taken somewhere for the reader, so nothing is to put
 *  it back where it was. */
export const movesOn = (target: Scroller) => {
  if (target instanceof Window) for (const letGo of [...holders]) letGo()
}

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
 * called instead. `onKey` decides about a key instead. `whole` goes all the way
 * there from where the page is, however far, as iOS does, rather than from
 * `SCREENS` away. Pressing what started it (`data-glides`, or for `whole` the
 * link of the page already open) does not stop it, as the press asks for the
 * same glide again and would only make it stutter.
 *
 * It sets off from where the page is by its first frame, not from where it was
 * when asked for. A page flicked goes on by itself meanwhile, unless a press on
 * it held it, which one on an app's own button does not: from where it was, it
 * would first be seen to go back there.
 */
export function glide(
  target: Scroller,
  to: number,
  { whole = false, ms = whole ? WHOLE_MS : GLIDE_MS, done, stopped, onKey }: {
    whole?: boolean
    ms?: number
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
  const near = (top: number) => (whole ? top : Math.min(to + reach, Math.max(to - reach, top)))
  const from = scrollTopOf(target)
  let start = near(from)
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
    const again = whole ? 'a[aria-current="page"], [data-glides]' : '[data-glides]'
    if (event.target instanceof Element && event.target.closest(again)) return
    stop()
  }
  current = { target, to, stop }
  let listening = false
  let elapsed = 0
  // Where the page was when last looked at, until it sets off.
  let seen = last === null ? start : null
  // Has it set off from where the page is: at once if that is at rest, and else
  // a frame later, when it is known how fast it goes. Going the same way, it is
  // further by now than it says.
  const setOff = (now: number) => {
    if (seen === null) return true
    const at = scrollTopOf(target)
    const moved = at - seen
    if (moved && last === null) {
      seen = at
      last = now
      return false
    }
    const ahead = moved * (to - at) > 0 ? (moved / Math.max(1, now - last!)) * BEHIND_MS : 0
    start = near(Math.abs(ahead) < Math.abs(to - at) ? at + ahead : to)
    seen = null
    last = now
    return true
  }
  const step = (now: number) => {
    if (!listening) {
      listening = true
      // Only from the first frame: the click or key that started it is
      // still on its way and must not stop it.
      const options = { capture: true, passive: true, signal: listeners.signal }
      window.addEventListener('wheel', stop, options)
      for (const event of ['touchstart', 'pointerdown']) window.addEventListener(event, press, options)
      window.addEventListener('keydown', onKey ?? stop, options)
    }
    // Gone past it by itself meanwhile, it is left alone, as an iPhone's page
    // springs back.
    if (seen !== null && (scrollTopOf(target) - to) * (from - to) < 0) {
      finish()
      done?.()
      return
    }
    if (!setOff(now)) {
      frame = requestAnimationFrame(step)
      return
    }
    elapsed += Math.min(FRAME_MS, Math.max(0, now - (last ?? now)))
    last = now
    if (elapsed < ms && start !== to) {
      jump(target, Math.round(start + (to - start) * easeOut(elapsed / ms)))
      frame = requestAnimationFrame(step)
      return
    }
    jump(target, to)
    finish()
    done?.()
  }
  frame = requestAnimationFrame(step)
}
