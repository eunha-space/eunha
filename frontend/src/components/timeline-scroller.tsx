// The timelines side by side in a row the browser itself scrolls.
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { ARRIVING, BesideFeed, drawBar, liftBar, putBarDown, takeOver, tieBar, useBeside, type Bar, type Timelines } from '@/components/timeline-beside.tsx'
import { arriveByFinger } from '@/components/timeline-tabs.tsx'
import { hasTrackpad, useSwipesTabs } from '@/hooks/use-mobile.ts'
import { FeedOverlayContext } from '@/lib/feed-overlay.ts'
import { isIos } from '@/lib/install.ts'

// How long after the last scroll the row is taken to have come to rest, where
// the browser has no `scrollend` to say so (Safari before 26.2).
const REST = 100
// How many frames it has not moved in when it is taken to be stuck between two
// timelines. Not a time, which passes without any on a busy page.
const STILL = 10
// iOS takes the row on to its place as it takes any scroll to its stop: each
// tenth of a second covers about two thirds of what is left. That is quick at
// first and then creeps, for half a second over the last few pixels, and a page
// has no say in it. So the last of the way, from this share of the row's width,
// is the page's to scroll: it goes on as fast as the row came, and is there in
// this many milliseconds. Before that it is the browser's, at the screen's full
// rate.
const LAST = 1 / 3
const LANDS = 170
const landed = (elapsed: number) => (1 - Math.min(1, elapsed / LANDS)) ** (LANDS / 100)
// Where the page finds the row is where it was drawn a frame ago, and where it
// scrolls it to shows a frame from now: in milliseconds, so that the row does
// not go back a little as the page takes it on.
const BEHIND = 33

/** How far `row` has to scroll for the one at `place` to be right in it. */
const awayFrom = (row: HTMLElement, place: number) =>
  row.children[place].getBoundingClientRect().left - row.getBoundingClientRect().left

/**
 * `TimelinePager` for iPhone and iPad, and for a trackpad. Safari there draws what a script moves
 * at 60 frames a second whatever the screen can do, and only its own
 * scrolling at the screen's full rate, so the timelines are places in a row
 * that scrolls sideways and snaps to each. Once it rests at another one, the
 * page goes there.
 *
 * The row stays as the page changes (`Home` is the page of all the timelines,
 * `Profile` of all its tabs), for the
 * next finger to find: only what its places hold is drawn anew.
 *
 * On iPhone and iPad the last of the way to a place, which the browser takes
 * its time over, is scrolled by the page (`landed`).
 *
 * The places either side of the page's own have their timelines in them before
 * the row is on its way (`useBeside`). The row is as tall
 * as the page's own timeline, and the window still scrolls it up and down.
 */
export function TimelineScroller({ paths: timelines, at: address, draw, floor, ahead, children }: Timelines & { children: ReactNode }) {
  const swipes = useSwipesTabs()
  const navigate = useNavigate()
  const { pathname, key } = useLocation()
  const here = address ?? pathname
  // Alone where no finger is to swipe, in the same elements, so that one coming
  // or going does not start the timeline over.
  const paths = swipes && timelines.includes(here) ? timelines : [here]
  const current = paths.indexOf(here)
  const scroller = useRef<HTMLDivElement>(null)
  const bar = useRef<Bar | null>(null)
  const tie = useRef<Animation | null>(null)
  const dropBar = useCallback(() => {
    tie.current?.cancel()
    tie.current = null
    putBarDown(bar.current)
    bar.current = null
  }, [])
  const [overlay, setOverlay] = useState<HTMLElement | null>(null)
  // The fingers that came down on the row and are still there.
  const fingers = useRef(new Set<number>())
  // Where the row was as the last of them left, and how it has moved since.
  const lift = useRef<{ at: number; moved: number } | null>(null)
  const { beside, held, bring, letGo, clear, restSoon, setElement } = useBeside(
    // Most at a computer go by the tabs: there, one never looked at is fetched
    // once it is on its way.
    { paths, current, floor, ahead: ahead && !hasTrackpad() },
    () => fingers.current.size > 0,
  )

  // Where the row came to rest, until the page has gone there.
  const going = useRef<string | null>(null)
  const width = useRef(0)
  const rest = useCallback(() => {
    const row = scroller.current!
    width.current = row.clientWidth
    const away = awayFrom(row, current)
    // Already there, or a hair away and on its way, it is let be.
    if (Math.abs(away) > 1) row.scrollLeft += away
  }, [current])
  // The page goes where the row is, or, by a tap on a tab, the row where the
  // page is. Not the row that has just brought it, which the next finger may
  // have by the time the page is drawn.
  useLayoutEffect(() => {
    const brought = going.current === here
    going.current = null
    if (!brought) rest()
  }, [rest, paths.length, here, key])
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => {
      if (scroller.current!.clientWidth !== width.current) rest()
    })
    observer.observe(scroller.current!)
    return () => observer.disconnect()
  }, [rest])

  // What the last swipe set, once the page is another timeline's or is gone.
  useLayoutEffect(
    () => () => {
      dropBar()
      clear()
    },
    [here, dropBar, clear],
  )

  const settled = useRef(() => {})
  const latest = useRef({ paths, current, navigate })
  latest.current = { paths, current, navigate }

  useEffect(() => {
    const row = scroller.current!
    let gone = false
    let timer = 0
    let frame = 0
    // A trackpad moved it last. Its fingers may be resting between two
    // timelines, which nothing says; the browser snaps the row as they go.
    let wheeled = false
    // Ends the page's own scrolling over the last of the way, right at the place.
    let arrive: (() => void) | null = null

    // Over the last of the way to `place`, with no finger on it.
    const land = (place: number) => {
      const from = row.scrollLeft
      const to = from + awayFrom(row, place)
      const began = performance.now() - BEHIND
      let step = 0
      const end = () => {
        cancelAnimationFrame(step)
        row.scrollLeft = to
        row.style.removeProperty('scroll-snap-type')
        arrive = null
      }
      const frames = (n: number, then: () => void) => {
        step = requestAnimationFrame(() => (n > 1 ? frames(n - 1, then) : then()))
      }
      const go = () => {
        const left = landed(performance.now() - began)
        if (left > 0) {
          row.scrollLeft = to + (from - to) * left
          step = requestAnimationFrame(go)
          return
        }
        // The browser has the row again, and has heard so, before the page is
        // drawn, which may take a while: what it hears of only then puts the row
        // back under the next finger.
        end()
        arrive = () => {
          cancelAnimationFrame(step)
          arrive = null
        }
        frames(3, () => {
          arrive = null
          settle()
        })
      }
      arrive = end
      // Or it would only go from place to place.
      row.style.scrollSnapType = 'none'
      go()
    }

    const settle = () => {
      window.clearTimeout(timer)
      const { paths, current, navigate } = latest.current
      if (gone || arrive || going.current !== null || fingers.current.size > 0 || paths.length < 2) return
      const at = Math.min(paths.length - 1, Math.max(0, Math.round(row.scrollLeft / row.clientWidth)))
      const away = awayFrom(row, at)
      if (Math.abs(away) > 1) {
        if (wheeled) return
        // More scrolling is to come, and ends here again. Or a finger that
        // caught the row on its way has let go of it there, and it is still.
        const { scrollLeft } = row
        const look = (frames: number) => {
          frame = requestAnimationFrame(() => {
            if (row.scrollLeft !== scrollLeft || fingers.current.size > 0) return
            if (frames > 1) look(frames - 1)
            else row.scrollTo({ left: scrollLeft + away, behavior: 'smooth' })
          })
        }
        cancelAnimationFrame(frame)
        look(STILL)
        return
      }
      if (at === current) {
        dropBar()
        if (Object.values(held.current).some((it) => it.coming)) letGo()
        else restSoon()
        overlay?.removeAttribute('data-away')
        return
      }
      const path = paths[at]
      // Left where it is: the page it goes to is drawn in its place.
      going.current = path
      arriveByFinger(path)
      const it = held.current[path]
      navigate(path, { ...ARRIVING, state: it && takeOver(it) })
    }

    settled.current = settle

    const onScroll = () => {
      const { paths, current } = latest.current
      if (gone || going.current !== null || paths.length < 2) return
      window.clearTimeout(timer)
      timer = window.setTimeout(settle, REST)
      // Past either end the row bounces, with nothing to bring in.
      const at = Math.min(paths.length - 1, Math.max(0, row.scrollLeft / row.clientWidth))
      if (Math.abs(at - current) * row.clientWidth < 1 && !bar.current) return
      const [before, after] = [Math.floor(at), Math.ceil(at)]
      for (const place of [before, after]) if (place !== current) bring(paths[place])
      if (!bar.current) {
        bar.current = liftBar(row.closest<HTMLElement>('.page-frame')!)
        tie.current = bar.current && tieBar(bar.current, row)
      }
      if (bar.current && !tie.current) drawBar(bar.current, before, after, at - before)
      if (lift.current && fingers.current.size === 0) {
        // Twice the same way, so not the last of the finger's own move, it is
        // on its way to the next place that way.
        const moved = row.scrollLeft - lift.current.at
        if (Math.abs(moved) >= 1) {
          const along = Math.sign(moved) === Math.sign(lift.current.moved)
          lift.current = { at: row.scrollLeft, moved }
          const place = moved > 0 ? after : before
          if (along && before !== after && Math.abs(place - at) <= LAST) {
            lift.current = null
            land(place)
          }
        }
      }
      overlay?.setAttribute('data-away', '')
    }

    // The page is not changed under a finger, which would take the row away
    // from it. Heard from what was touched, as that may leave the page.
    const onTouch = (event: TouchEvent) => {
      wheeled = false
      lift.current = null
      // Caught on the last of the way, it is there, for this one to start from.
      arrive?.()
      const down = [...event.touches].map((it) => it.identifier)
      for (const it of fingers.current) if (!down.includes(it)) fingers.current.delete(it)
      for (const { identifier, target } of event.changedTouches) {
        if (fingers.current.has(identifier) || !row.contains(target as Node)) continue
        fingers.current.add(identifier)
        // Its own: another may stay down, or leave from outside the row.
        const up = (end: Event) => {
          if (![...(end as TouchEvent).changedTouches].some((it) => it.identifier === identifier)) return
          target.removeEventListener('touchend', up)
          target.removeEventListener('touchcancel', up)
          fingers.current.delete(identifier)
          if (isIos() && fingers.current.size === 0) lift.current = { at: row.scrollLeft, moved: 0 }
          window.setTimeout(() => settled.current(), REST)
        }
        target.addEventListener('touchend', up)
        target.addEventListener('touchcancel', up)
      }
    }

    const onWheel = (event: WheelEvent) => {
      if (event.deltaX !== 0) wheeled = true
    }

    // Text selected with a mouse, or a picture dragged, past the row's edge
    // would have the browser scroll it there.
    const letLoose = () => row.style.removeProperty('overflow-x')
    const onPointer = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') row.style.overflowX = 'hidden'
    }

    row.addEventListener('wheel', onWheel, { passive: true })
    row.addEventListener('pointerdown', onPointer)
    for (const end of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(end, letLoose)
    row.addEventListener('scroll', onScroll, { passive: true })
    row.addEventListener('scrollend', settle)
    row.addEventListener('touchstart', onTouch, { passive: true })
    // Taken on from where it came to rest while this page was being drawn.
    if (Math.abs(awayFrom(row, latest.current.current)) > 1) onScroll()
    return () => {
      gone = true
      arrive?.()
      window.clearTimeout(timer)
      cancelAnimationFrame(frame)
      overlay?.removeAttribute('data-away')
      letLoose()
      row.removeEventListener('wheel', onWheel)
      row.removeEventListener('pointerdown', onPointer)
      for (const end of ['pointerup', 'pointercancel', 'blur']) window.removeEventListener(end, letLoose)
      row.removeEventListener('scroll', onScroll)
      row.removeEventListener('scrollend', settle)
      row.removeEventListener('touchstart', onTouch)
    }
  }, [overlay, here, key, dropBar, held, bring, letGo, restSoon])

  return (
    <>
      <div ref={setOverlay} className="timeline-overlay contents" />
      <div ref={scroller} className="timeline-scroller" data-first={current === 0 ? '' : undefined}>
        {paths.map((path) => {
          if (path === here) {
            return (
              <div key={path} className="timeline-place space-y-2">
                <FeedOverlayContext key="page" value={overlay}>
                  <Fragment key={path}>{children}</Fragment>
                </FeedOverlayContext>
              </div>
            )
          }
          const it = beside[path]
          return (
            <div key={path} inert className="timeline-place" data-beside>
              {it && <BesideFeed it={it} path={path} draw={draw} floor={floor} setElement={setElement} />}
            </div>
          )
        })}
      </div>
    </>
  )
}
