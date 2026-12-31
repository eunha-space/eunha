// What the two ways of swiping between timelines share (`TimelinePager`): the
// feeds drawn beside the page's own, and the bar under the tabs' names.
import { memo, startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import { FeedSkeleton } from '@/components/skeletons.tsx'
import { savesData } from '@/lib/lazy-page.ts'
import { PeekContext, takeUp, wasVisited, type Arrival, type Peek } from '@/lib/resume.ts'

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
  /** Whether the one next to the page's is fetched before it is first looked
   *  at. One that has been is there again without asking. */
  ahead?: boolean
}

let peeks = 0

/** A timeline drawn beside this one, how far down it goes to be where its page
 *  will have it, and how far down that page will be. */
export type Beside = {
  peek: Peek
  top: number
  scroll: number
  /** Its posts are drawn, not only placeholders for them. */
  drawn: boolean
  /** A finger is bringing it in. */
  coming: boolean
}

function peekAt(path: string, floor?: number): Beside {
  const { resume, scroll } = takeUp(path, floor)
  return {
    peek: { entry: `peek:${++peeks}`, resume },
    top: Math.max(0, window.scrollY) - scroll,
    scroll,
    drawn: false,
    coming: true,
  }
}

/** The history state of the page that takes over from the feed drawn beside, right where that is. */
export const takeOver = ({ peek, top }: Beside): Arrival => ({
  resume: peek.resume ?? peek.entry,
  scroll: Math.max(0, window.scrollY - top),
})

/**
 * How the page goes to the timeline brought in: drawn at once. As any other
 * page is, once there is time (a transition), it waits for the timelines being
 * drawn beside it as well: on a slow phone for seconds, with the timeline the
 * reader is at only a picture of one, and the next swipe lost or left halfway.
 */
export const ARRIVING = { replace: true, flushSync: true } as const

type Besides = Record<string, Beside>

// How long after the page is there, or has last been scrolled, the timelines
// beside it are drawn; and those fetched ahead, once the page itself is in,
// which takes longest for the first of a visit.
const SOON = 250
const AHEAD = 800
const AHEAD_AT_FIRST = 2000
let first = true

/**
 * The timelines beside the page's own. Those next to it are drawn before any
 * finger, once the page is at rest, out of sight where they will come in from:
 * drawn only as they came in, they were placeholders all the way, and posts
 * and pictures then flashed in at once. Drawn so, one shows what it held last
 * and asks for nothing (`Peek`'s `still`); the pictures that will be on screen
 * are loaded.
 *
 * `bring` has the one at a path come in, right where its page will have it,
 * fetching what is new as any visit does. `letGo` has what was brought at rest
 * again, for the next finger to find; `clear` takes everything away.
 */
export function useBeside(
  { paths, current, floor, ahead = false }: { paths: string[]; current: number; floor?: () => number; ahead?: boolean },
  isTouched: () => boolean,
) {
  const [beside, setBeside] = useState<Besides>({})
  // The same, as handlers know it: ahead of what is drawn.
  const held = useRef<Besides>({})
  const onPage = useRef(beside)
  useLayoutEffect(() => {
    onPage.current = beside
  }, [beside])
  const elements = useRef(new Map<string, HTMLElement>())
  const latest = useRef({ paths, current, floor, isTouched })
  latest.current = { paths, current, floor, isTouched }

  const rest = useCallback((ahead: boolean) => {
    const { paths, current, floor, isTouched } = latest.current
    if (isTouched() || Object.values(held.current).some((it) => it.coming)) return
    const next: Besides = {}
    for (const path of [paths[current + 1], paths[current - 1]]) {
      if (path === undefined) continue
      const was = held.current[path]
      if (!was && !ahead && !wasVisited(path)) continue
      const now = peekAt(path, floor?.())
      next[path] = was && was.peek.resume === now.peek.resume
        ? { ...was, top: now.top, scroll: now.scroll }
        : { ...now, peek: { ...now.peek, still: true }, drawn: true, coming: false }
    }
    const [a, b] = [Object.keys(held.current), Object.keys(next)]
    if (a.length === b.length && b.every((path) => held.current[path]?.peek === next[path].peek && held.current[path].top === next[path].top)) return
    held.current = next
    // Posts take a moment to draw, which must not hold up the page.
    startTransition(() => setBeside(next))
  }, [])

  const timer = useRef(0)
  const restSoon = useCallback(() => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => rest(false), SOON)
  }, [rest])

  const clear = useCallback(() => {
    window.clearTimeout(timer.current)
    held.current = {}
    setBeside((all) => (Object.keys(all).length > 0 ? {} : all))
  }, [])

  const letGo = useCallback(() => {
    const kept = Object.fromEntries(
      Object.entries(held.current).flatMap(([path, it]) => {
        if (!it.coming) return [[path, it]]
        // One not drawn in time is drawn at rest.
        if (!onPage.current[path]?.drawn) return []
        return [[path, { ...it, peek: { ...it.peek, still: true }, coming: false }]]
      }),
    )
    held.current = kept
    setBeside(kept)
    restSoon()
  }, [restSoon])

  const row = paths.join('\n')
  useEffect(() => {
    if (current < 0 || latest.current.paths.length < 2) return
    restSoon()
    let later = 0
    const start = () => {
      later = window.setTimeout(() => {
        first = false
        rest(true)
      }, first ? AHEAD_AT_FIRST : AHEAD)
    }
    if (ahead && !savesData()) {
      if (document.readyState === 'complete') start()
      else window.addEventListener('load', start, { once: true })
    }
    window.addEventListener('scroll', restSoon, { passive: true })
    return () => {
      window.clearTimeout(timer.current)
      window.clearTimeout(later)
      window.removeEventListener('load', start)
      window.removeEventListener('scroll', restSoon)
    }
  }, [row, current, ahead, rest, restSoon])

  const bring = useCallback((path: string): Beside => {
    const was = held.current[path]
    if (was?.coming) return was
    const now = peekAt(path, latest.current.floor?.())
    const drawn = !!was && onPage.current[path]?.peek === was.peek && was.peek.resume === now.peek.resume
    const it: Beside = drawn
      ? { ...now, peek: { ...was.peek, still: false }, drawn }
      : now
    held.current = { ...held.current, [path]: it }
    // Before the browser next paints, which a render may miss.
    if (drawn) elements.current.get(path)?.style.setProperty('top', `${it.top}px`)
    setBeside((all) => ({ ...all, [path]: drawn ? { ...it, peek: was.peek } : it }))
    // Its posts take a moment, and to draw it anew does too, which must not
    // hold up the finger.
    startTransition(() =>
      setBeside((all) => (held.current[path]?.peek === it.peek ? { ...all, [path]: { ...it, drawn: true } } : all)),
    )
    return it
  }, [])

  const setElement = useCallback((path: string, element: HTMLElement | null) => {
    if (element) elements.current.set(path, element)
    else elements.current.delete(path)
  }, [])

  return { beside, held, bring, letGo, clear, restSoon, setElement }
}

const Feed = memo(function Feed({ peek, path, draw }: { peek: Peek; path: string; draw: (path: string) => ReactNode }) {
  return <PeekContext value={peek}>{draw(path)}</PeekContext>
})

/** Loads the pictures of `feed` that will be on screen as it comes in, and has
 *  them drawn with what is around them. The browser would leave them until
 *  they are, as they are out of sight. */
function loadOnScreen(feed: HTMLElement, scroll: number) {
  const { top, height } = feed.getBoundingClientRect()
  if (height === 0) return
  // Where the row begins on the page: what is over it is over the feed too.
  const start = feed.parentElement!.getBoundingClientRect().top + window.scrollY
  const from = top + scroll - start
  for (const picture of feed.querySelectorAll('img')) {
    const box = picture.getBoundingClientRect()
    if (box.bottom < from || box.top > from + window.innerHeight) continue
    picture.decoding = 'sync'
    picture.loading = 'eager'
  }
}

/** One of `useBeside`'s, in the place it comes in from. */
export function BesideFeed({ it, path, draw, floor, setElement }: {
  it: Beside
  path: string
  draw: (path: string) => ReactNode
  floor?: () => number
  setElement: (path: string, element: HTMLElement | null) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    setElement(path, ref.current)
    return () => setElement(path, null)
  }, [path, setElement])
  // As its posts come, and as it is to come in elsewhere.
  useEffect(() => {
    const feed = ref.current!
    const load = () => loadOnScreen(feed, it.scroll)
    load()
    const observer = new ResizeObserver(load)
    observer.observe(feed)
    return () => observer.disconnect()
  }, [it.scroll])
  return (
    <div ref={ref} className={`${it.coming ? 'timeline-peek' : 'timeline-rest'} space-y-2`} style={{ top: it.top }}>
      {it.drawn ? (
        <Feed key={it.peek.entry} peek={it.peek} path={path} draw={draw} />
      ) : (
        // At the top of the window, wherever its posts will be, or right under
        // tabs that have not reached it.
        <div style={{ paddingTop: Math.max(0, window.scrollY - it.top - (floor?.() ?? 0)) }}>
          <FeedSkeleton />
        </div>
      )}
    </div>
  )
}

/** What a drag sets on what it moves, taken off again after it. */
const LIFTED = ['transform', 'transform-origin', 'will-change', 'opacity']

export const putDown = (element: HTMLElement | null | undefined) => {
  for (const property of LIFTED) element?.style.removeProperty(property)
}

/** A tab's name as the current one's and as another's, and how much wider it is
 *  as the first. */
type Name = { on: HTMLElement; off: HTMLElement; wider: number }

/** How a name is drawn, `lit` of the way to being the current tab's: as the one
 *  shows through the other, both are as wide, so that their letters meet. */
const nameAt = ({ wider }: Name, lit: number) => {
  const width = 1 + (wider - 1) * lit
  return {
    on: { opacity: `${lit}`, transform: `scaleX(${width / wider})` },
    off: { opacity: `${1 - lit}`, transform: `scaleX(${width})` },
  }
}

/** The bar under the tabs' names, where each name's would be, and the names,
 *  each drawn both as the current tab's and as another's (`TabName`). */
export type Bar = {
  element: HTMLElement
  from: DOMRect
  labels: DOMRect[]
  names: Name[]
  /** What `tieBar` has the scrolling do to the names. */
  ties: Animation[]
}

export function liftBar(frame: HTMLElement): Bar | null {
  const nav = frame.querySelector('[data-slot="timeline-tabs"]')
  const element = nav?.querySelector<HTMLElement>('[data-slot="timeline-indicator"]')
  if (!nav || !element) return null
  // Measured where it rests, not where the last drag had taken it.
  putDown(element)
  const from = element.getBoundingClientRect()
  const tabs = [...nav.querySelectorAll('[data-slot="timeline-label"]')]
  const labels = tabs.map((it) => it.getBoundingClientRect())
  const names = tabs.map((it) => {
    const [on, off] = ['tab-on', 'tab-off'].map((slot) => it.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!)
    putDown(on)
    putDown(off)
    return { on, off, wider: on.getBoundingClientRect().width / off.getBoundingClientRect().width || 1 }
  })
  element.style.willChange = 'transform'
  element.style.transformOrigin = 'left'
  for (const { on, off } of names) on.style.willChange = off.style.willChange = 'opacity, transform'
  return { element, from, labels, names, ties: [] }
}

/** Leaves the bar and the names to the page again. */
export function putBarDown(bar: Bar | null | undefined) {
  if (!bar) return
  for (const tie of bar.ties) tie.cancel()
  putDown(bar.element)
  for (const { on, off } of bar.names) {
    putDown(on)
    putDown(off)
  }
}

const barAt = ({ from, labels }: Bar, a: number, b: number, part: number) => {
  const start = labels[a] ?? from
  const end = labels[b] ?? start
  const left = start.left + (end.left - start.left) * part
  const width = start.width + (end.width - start.width) * part
  // Scaled, not resized, so that no move of the finger lays the page out.
  return [`translateX(${left - from.left}px)`, `scaleX(${width / from.width})`].join(' ')
}

/** Puts the bar `part` of the way from the tab at `a` to the one at `b`, and
 *  has the one's name give way to the other's as much. */
export function drawBar(bar: Bar, a: number, b: number, part: number) {
  bar.element.style.transform = barAt(bar, a, b, part)
  const there = bar.names[b] ? part : 0
  bar.names.forEach((name, place) => {
    const { on, off } = nameAt(name, (place === a ? 1 - there : 0) + (place === b ? there : 0))
    Object.assign(name.on.style, on)
    Object.assign(name.off.style, off)
  })
}

/** Has the bar and the names go from how they are drawn to where `to` puts
 *  them. */
export function glideBar(bar: Bar, to: () => void, options: KeyframeAnimationOptions): Animation[] {
  const looks = () =>
    [bar.element, ...bar.names.flatMap(({ on, off }) => [on, off])].map((element) => {
      const { transform, opacity } = element.style
      return { element, look: element === bar.element ? { transform } : { transform, opacity } }
    })
  const before = looks()
  to()
  return looks().map(({ element, look }, i) => element.animate([before[i].look, look], options))
}

// Not in TypeScript's own types yet.
type ScrollTimelineClass = new (options: { source: Element; axis: 'x' }) => AnimationTimeline

/** A place along the row, 0 at its start and 1 at its end, and which tab the bar
 *  is under with the row there: 1.5 is halfway from the second to the third. */
export type Stop = { at: number; tab: number }

/** Right with the row, all the way. */
const inStep = ({ labels }: Bar): Stop[] => labels.map((_, tab) => ({ at: tab / (labels.length - 1), tab }))

/** What the bar and then each of the names look like at `stops`. */
const looksAt = (bar: Bar, stops: Stop[]): Keyframe[][] => [
  stops.map(({ at, tab }) => ({ offset: at, transform: barAt(bar, Math.floor(tab), Math.ceil(tab), tab % 1) })),
  ...bar.names.flatMap((name, place) => {
    const looks = stops.map(({ at, tab }) => ({ offset: at, ...nameAt(name, Math.max(0, 1 - Math.abs(tab - place))) }))
    return [
      looks.map(({ offset, on }) => ({ offset, ...on })),
      looks.map(({ offset, off }) => ({ offset, ...off })),
    ]
  }),
]

/** Follows `row` as it scrolls sideways, in place of the clock. Null where the browser cannot. */
export function rowTimeline(row: HTMLElement): AnimationTimeline | null {
  const { ScrollTimeline } = window as unknown as { ScrollTimeline?: ScrollTimelineClass }
  return ScrollTimeline ? new ScrollTimeline({ source: row, axis: 'x' }) : null
}

/**
 * Has the browser move the bar, and light the names, as `row`, a place for
 * each tab, scrolls sideways: at the scrolling's own frame rate, where a
 * script gets 60 a second in Safari (from 26.4 it does so apart from the
 * page's scripts). Null where it cannot, and the bar is for `drawBar` to move.
 */
export function tieBar(bar: Bar, row: HTMLElement): Animation | null {
  const timeline = rowTimeline(row)
  if (!timeline || bar.labels.length < 2) return null
  const options = { timeline, fill: 'both' } as const
  const [look, ...names] = looksAt(bar, inStep(bar))
  const elements = bar.names.flatMap(({ on, off }) => [on, off])
  bar.ties = elements.map((element, i) => element.animate(names[i], options))
  return bar.element.animate(look, options)
}

/** Has the bar tied by `tie` go by `stops`, and not in step with the row, between the first of them and the last. */
export function retieBar(bar: Bar, tie: Animation, stops: Stop[]) {
  const [first, last] = [stops[0].at, stops.at(-1)!.at]
  const all = [
    ...inStep(bar).filter(({ at }) => at < first),
    ...stops,
    ...inStep(bar).filter(({ at }) => at > last),
  ]
  const looks = looksAt(bar, all)
  for (const [i, it] of [tie, ...bar.ties].entries()) (it.effect as KeyframeEffect).setKeyframes(looks[i])
}
