import { scrollerOf } from '@/lib/glide.ts'

// The bars that stay at the top of the window, over a page's posts.
const BARS = '.mobile-header, .timeline-tabs, .page-header-sticky'

/** Between where on the screen the reader sees the posts of `list`: under the
 *  bars of its page, or in its column. */
export function viewOf(list: HTMLElement): { top: number; bottom: number } {
  const scroller = scrollerOf(list)
  if (scroller) return scroller.getBoundingClientRect()
  const bars = list.closest('.page-frame')?.querySelectorAll(BARS) ?? []
  return { top: Math.max(0, ...[...bars].map((bar) => bar.getBoundingClientRect().bottom)), bottom: window.innerHeight }
}

// The room there may be between the bars and the first post.
const ROOM = 24

/**
 * Whether posts can go in at the top of `list` with nothing on screen moving:
 * nothing but the list is in view above it, such as a page's title, which would
 * go up out of sight, and what is there fills the window, so that the page can
 * be scrolled as far down as they push it.
 */
export function staysPut(list: HTMLElement): boolean {
  const view = viewOf(list)
  const end = (list.parentElement?.lastElementChild ?? list).getBoundingClientRect().bottom
  return list.getBoundingClientRect().top - view.top <= ROOM && end >= view.bottom
}

/** The rows of `list` that hold posts, from the top. */
export const rowsOf = (list: HTMLElement) => list.querySelectorAll<HTMLElement>('[data-row]')

/** The posts drawn in one, by the ids the timeline has them by. */
export const idsOf = (row: HTMLElement) => row.dataset.row!.split(' ')
