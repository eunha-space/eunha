/** About what is left of a keyboard's own way down once the page is told of it. */
export const GLIDE = 300

/** How far along something is at `part` of its time: fast first, as the
 *  keyboard has set off already. As a curve for an animation: `GLIDE_CURVE`. */
export const glided = (part: number) => 1 - (1 - part) ** 3
const GLIDE_CURVE = 'cubic-bezier(0.215, 0.61, 0.355, 1)'

/** A keyboard is no less than this, and a browser's own bars no more. */
const LEAST = 150
const AFTER = 1000

export const holdsStill = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

// What is laid out from the window's foot, and so goes with it all the way, and
// from its middle, half of it. On a phone a window is a sheet or fills the
// screen instead, and is told where to be all the way (`useSeen`).
const AT_FOOT = '[data-at-foot]'
const IN_THE_MIDDLE = ":is([data-slot='dialog-content'], [data-slot='alert-dialog-content'])" // i18n-ignore: CSS
const WIDE = '(min-width: 768px)'

/**
 * Has what is placed by the window's foot go down after a keyboard, where the
 * window ends at the keyboard. The browser lays the page out for the whole
 * screen in one step, while the keyboard is on its way, and all of it would
 * jump there. A keyboard coming up is to cover nothing, so that is at once.
 */
function followKeyboard() {
  let width = window.innerWidth
  let height = window.innerHeight
  let scrolled = window.scrollY
  let gone = -Infinity
  window.addEventListener('scroll', () => { scrolled = window.scrollY }, { passive: true })
  window.addEventListener('resize', () => {
    const grown = window.innerHeight - height
    const turned = window.innerWidth !== width
    // A page that was scrolled as far as it goes has less to scroll in a taller
    // window. An iPhone has moved it down by that already, before it says so.
    const moved = Math.max(0, scrolled - window.scrollY)
    width = window.innerWidth
    height = window.innerHeight
    scrolled = window.scrollY
    // The bar over a keyboard may go after it, as a small step of its own.
    const now = performance.now()
    if (grown <= 0 || turned || holdsStill() || (grown < LEAST && now - gone > AFTER)) return
    gone = now
    const glide = (selector: string, from: number) => {
      for (const el of document.querySelectorAll(selector)) {
        // On its way still from the step before, it goes on from there.
        const left = new DOMMatrixReadOnly(getComputedStyle(el).transform).m42
        el.animate(
          [{ transform: `translateY(${left - from}px)` }, { transform: 'none' }],
          { duration: GLIDE, easing: GLIDE_CURVE },
        )
      }
    }
    glide(AT_FOOT, Math.max(0, grown - moved))
    if (window.matchMedia(WIDE).matches) glide(IN_THE_MIDDLE, grown / 2)
  })
}

if (typeof window !== 'undefined') followKeyboard()
