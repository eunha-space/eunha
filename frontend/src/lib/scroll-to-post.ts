// Bringing the post J or K selected into view, gliding there (`glide`).
import { GLIDE_MS, glide, glidingTo, jump, scrollerOf, scrollTopOf, stopGlide } from '@/lib/glide.ts'
import { motionReduced } from '@/lib/motion.ts'
import { shortcutKey } from '@/lib/shortcut-key.ts'

// For a press while the last one's glide is still under way: pressed fast or
// held down, the page has to keep up with the selection rather than trail
// further behind it with each post.
const HURRY_MS = 100

const moves = (event: KeyboardEvent) =>
  !event.metaKey && !event.ctrlKey && !event.altKey && /^[jk]$/.test(shortcutKey(event))

/**
 * Scrolls no further than it takes to show `post` whole, clear of the bars
 * over the page. Straight there for a reader who asked for less motion.
 */
export function scrollToPost(post: HTMLElement) {
  const show = () => post.scrollIntoView({ block: 'nearest' })
  if (motionReduced()) {
    stopGlide()
    show()
    return
  }
  const scroller = scrollerOf(post) ?? window
  const from = scrollTopOf(scroller)
  // The browser works out where the post belongs: it is shown there and the
  // page put back before anything is drawn. From where the last press was
  // going, not from halfway there, so that quick presses end up exactly
  // where slow ones do.
  const heading = glidingTo(scroller)
  if (heading !== null) jump(scroller, heading)
  show()
  const to = scrollTopOf(scroller)
  if (to === from) {
    stopGlide()
    return
  }
  jump(scroller, from)
  glide(scroller, to, {
    ms: heading === null ? GLIDE_MS : HURRY_MS,
    // What was above it may have changed height on the way.
    done: show,
    // Another J or K takes the glide over. Any other key finds the page
    // already there: it acts on the selected post, or scrolls on from it.
    onKey: (event) => {
      if (moves(event)) return
      stopGlide()
      show()
    },
  })
}
