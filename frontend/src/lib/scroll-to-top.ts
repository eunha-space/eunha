// Going back to the top of a timeline: clicking the navigation's row for the
// page already open (or pressing `.`), the Show new posts button, and a
// column's title. It glides there rather than jumping (`glide`).
import { glide, jump, scrollTopOf, stopGlide, type Scroller } from '@/lib/glide.ts'
import { motionReduced } from '@/lib/motion.ts'

/**
 * Scrolls `target` to its top, quickly, then calls `done`. Straight there for
 * a reader who asked for less motion. Already there, or pulled down past it
 * (an iPhone's page is above its top while it springs back from a pull to
 * refresh), it is left alone, and `done` is called at once. A wheel, touch,
 * click or key on the way stops it where it is, and `done` is not called.
 * `floor` stops it that far down instead, for a page whose list starts there.
 * `settle` moves as iOS's own scroll to the top does (`glide`).
 */
export function scrollToTop(target: Scroller = window, done?: () => void, floor = 0, settle = false) {
  stopGlide()
  if (scrollTopOf(target) <= floor) {
    done?.()
    return
  }
  if (motionReduced()) {
    jump(target, floor)
    done?.()
    return
  }
  glide(target, floor, { done, settle })
}
