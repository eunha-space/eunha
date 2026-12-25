// What the two ways of swiping between timelines share (`TimelinePager`): the
// feed drawn beside the page's own, and the bar under the tabs' names.
import type { ReactNode } from 'react'

import { PeekContext, takeUp, type Arrival, type Peek } from '@/lib/resume.ts'

/** The timelines a page's tabs go between. */
export interface Timelines {
  /** Their paths, in the tabs' order, the page's own among them. */
  paths: string[]
  /** Which of them the page is at, where they are one path and differ in what
   *  follows it (`Search`). Its path otherwise. */
  at?: string
  /** Draws the one at `path`, as its page would. */
  draw: (path: string) => ReactNode
  /** `takeUp`'s `floor`, for tabs with something over them. */
  floor?: () => number
}

let peeks = 0

/** A timeline to draw beside this one, and how far down it goes to be where its page will have it. */
export type Beside = { peek: Peek; top: number }

export function peekAt(path: string, floor?: number): Beside {
  const { resume, scroll } = takeUp(path, floor)
  return { peek: { entry: `peek:${++peeks}`, resume }, top: Math.max(0, window.scrollY) - scroll }
}

/** The history state of the page that takes over from the feed drawn beside, right where that is. */
export const takeOver = ({ peek, top }: Beside): Arrival => ({
  resume: peek.resume ?? peek.entry,
  scroll: Math.max(0, window.scrollY - top),
})

export function BesideFeed({ peek, children }: { peek: Peek; children: ReactNode }) {
  return <PeekContext value={peek}>{children}</PeekContext>
}

/** What a drag sets on what it moves, taken off again after it. */
const LIFTED = ['transform', 'transform-origin', 'will-change']

export const putDown = (element: HTMLElement | null | undefined) => {
  for (const property of LIFTED) element?.style.removeProperty(property)
}

/** The bar under the tabs' names, and where each name's would be. */
export type Bar = { element: HTMLElement; from: DOMRect; labels: DOMRect[] }

export function liftBar(frame: HTMLElement): Bar | null {
  const nav = frame.querySelector('[data-slot="timeline-tabs"]')
  const element = nav?.querySelector<HTMLElement>('[data-slot="timeline-indicator"]')
  if (!nav || !element) return null
  // Measured where it rests, not where the last drag had taken it.
  putDown(element)
  const from = element.getBoundingClientRect()
  const labels = [...nav.querySelectorAll('[data-slot="timeline-label"]')].map((it) => it.getBoundingClientRect())
  element.style.willChange = 'transform'
  element.style.transformOrigin = 'left'
  return { element, from, labels }
}

const barAt = ({ from, labels }: Bar, a: number, b: number, part: number) => {
  const start = labels[a] ?? from
  const end = labels[b] ?? start
  const left = start.left + (end.left - start.left) * part
  const width = start.width + (end.width - start.width) * part
  // Scaled, not resized, so that no move of the finger lays the page out.
  return [`translateX(${left - from.left}px)`, `scaleX(${width / from.width})`].join(' ')
}

/** Puts the bar `part` of the way from the tab at `a` to the one at `b`. */
export function drawBar(bar: Bar, a: number, b: number, part: number) {
  bar.element.style.transform = barAt(bar, a, b, part)
}

// Not in TypeScript's own types yet.
type ScrollTimelineClass = new (options: { source: Element; axis: 'x' }) => AnimationTimeline

/**
 * Has the browser move the bar as `row`, a place for each tab, scrolls
 * sideways: at the scrolling's own frame rate, where a script gets 60 a second
 * in Safari (from 26.4 it does so apart from the page's scripts). Null where
 * it cannot, and the bar is for `drawBar` to move.
 */
export function tieBar(bar: Bar, row: HTMLElement): Animation | null {
  const { ScrollTimeline } = window as unknown as { ScrollTimeline?: ScrollTimelineClass }
  if (!ScrollTimeline || bar.labels.length < 2) return null
  return bar.element.animate(
    { transform: bar.labels.map((_, place) => barAt(bar, place, place, 0)) },
    { timeline: new ScrollTimeline({ source: row, axis: 'x' }), fill: 'both' },
  )
}
