// Going back to the top of a timeline: clicking the navigation's row for the
// page already open (or pressing `.`), the Show new posts button, and a
// column's title. It glides there rather than jumping (`glide`).
import { glide, glidingTo, jump, movesOn, scrollTopOf, stopGlide, type Scroller } from '@/lib/glide.ts'
import { motionReduced } from '@/lib/motion.ts'

/**
 * Scrolls `target` to its top, quickly. Straight there for a reader who asked
 * for less motion. Already there, or pulled down past it (an iPhone's page is
 * above its top while it springs back from a pull to refresh), it is left
 * alone. A wheel, touch, click or key on the way stops it where it is. `ended`
 * is called once it is there, or has stopped, which may be at once.
 * `floor` stops it that far down instead, for a page whose list starts there.
 * `whole` goes all the way there from where the page is (`glide`). Asked for
 * again on the way, it carries on rather than setting off anew.
 */
export function scrollToTop(target: Scroller = window, ended?: () => void, floor = 0, whole = false) {
  if (whole && !ended && glidingTo(target) === floor) return
  stopGlide()
  // Also when there already, as is a page that is held further down but not yet
  // that tall.
  movesOn(target)
  if (scrollTopOf(target) <= floor) {
    ended?.()
    return
  }
  if (motionReduced()) {
    jump(target, floor)
    ended?.()
    return
  }
  glide(target, floor, { done: ended, stopped: ended, whole })
}
