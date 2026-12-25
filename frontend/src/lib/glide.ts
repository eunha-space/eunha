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
 * the way stops it where it is, as the reader has taken over, and `done` is
 * not called. `onKey` decides about a key instead.
 */
export function glide(
  target: Scroller,
  to: number,
  { ms = GLIDE_MS, done, onKey }: { ms?: number; done?: () => void; onKey?: (event: KeyboardEvent) => void } = {},
) {
  // One that takes over from another is already moving, so its time runs from
  // now; any other's from its first frame, however long that takes to come.
  let began = current ? performance.now() : null
  stopGlide()
  const reach = (target instanceof Window ? target.innerHeight : target.clientHeight) * SCREENS
  const from = scrollTopOf(target)
  const start = Math.min(to + reach, Math.max(to - reach, from))
  if (start !== from) jump(target, start)

  let frame = 0
  const listeners = new AbortController()
  const stop = () => {
    cancelAnimationFrame(frame)
    listeners.abort()
    if (current?.stop === stop) current = null
  }
  current = { target, to, stop }
  let listening = false
  const step = (now: number) => {
    began ??= now
    if (!listening) {
      listening = true
      // Only from the first frame: the click or key that started it is
      // still on its way and must not stop it.
      const options = { capture: true, passive: true, signal: listeners.signal }
      for (const event of ['wheel', 'touchstart', 'pointerdown']) window.addEventListener(event, stop, options)
      window.addEventListener('keydown', onKey ?? stop, options)
    }
    const t = Math.min(1, Math.max(0, (now - began) / ms))
    if (t < 1) {
      jump(target, Math.round(to + (start - to) * (1 - easeOut(t))))
      frame = requestAnimationFrame(step)
      return
    }
    jump(target, to)
    stop()
    done?.()
  }
  frame = requestAnimationFrame(step)
}
