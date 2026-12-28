// The timelines side by side in a row the browser itself scrolls.
import { Fragment, startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { FeedSkeleton } from '@/components/skeletons.tsx'
import { BesideFeed, drawBar, liftBar, peekAt, putDown, takeOver, tieBar, type Bar, type Beside, type Timelines } from '@/components/timeline-beside.tsx'
import { arriveByFinger } from '@/components/timeline-tabs.tsx'
import { useSwipesTabs } from '@/hooks/use-mobile.ts'
import { FeedOverlayContext } from '@/lib/feed-overlay.ts'

// How long after the last scroll the row is taken to have come to rest, where
// the browser has no `scrollend` to say so (Safari before 26.2).
const REST = 100

type Brought = Beside & { drawn: boolean }

/**
 * `TimelinePager` for iPhone and iPad. Safari there draws what a script moves
 * at 60 frames a second whatever the screen can do, and only its own
 * scrolling at the screen's full rate, so the timelines are places in a row
 * that scrolls sideways and snaps to each. Once it rests at another one, the
 * page goes there.
 *
 * The row stays as the page changes (`Home` is the page of all the timelines,
 * `Profile` of all its tabs), for the
 * next finger to find: only what its places hold is drawn anew.
 *
 * Each place is empty until the row is on its way to it. The row is as tall
 * as the page's own timeline, and the window still scrolls it up and down.
 */
export function TimelineScroller({ paths: timelines, at: address, draw, floor, children }: Timelines & { children: ReactNode }) {
  const swipes = useSwipesTabs()
  const navigate = useNavigate()
  const { pathname } = useLocation()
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
    putDown(bar.current?.element)
    bar.current = null
  }, [])
  const [overlay, setOverlay] = useState<HTMLElement | null>(null)
  const [beside, setBeside] = useState<Record<string, Brought>>({})
  // The same, as the scroll's handlers know it: ahead of what is drawn.
  const brought = useRef<Record<string, Brought>>({})

  const width = useRef(0)
  const rest = useCallback(() => {
    const row = scroller.current!
    width.current = row.clientWidth
    // Already there, or a hair away and on its way, it is let be.
    if (Math.abs(row.scrollLeft - current * row.clientWidth) > 1) row.scrollLeft = current * row.clientWidth
  }, [current])
  useLayoutEffect(rest, [rest, paths.length])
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
      brought.current = {}
      setBeside({})
    },
    [here, dropBar],
  )

  const touching = useRef(false)
  const settled = useRef(() => {})
  const latest = useRef({ paths, current, navigate, floor })
  latest.current = { paths, current, navigate, floor }

  useEffect(() => {
    const row = scroller.current!
    let gone = false
    let timer = 0

    const settle = () => {
      window.clearTimeout(timer)
      const { paths, current, navigate } = latest.current
      if (gone || touching.current || paths.length < 2) return
      const at = Math.round(row.scrollLeft / row.clientWidth)
      // Not at rest: more scrolling is to come, and ends here again.
      if (Math.abs(row.scrollLeft - at * row.clientWidth) > 1) return
      if (at === current) {
        dropBar()
        if (Object.keys(brought.current).length > 0) {
          brought.current = {}
          setBeside({})
        }
        overlay?.removeAttribute('data-away')
        return
      }
      const path = paths[at]
      if (path === undefined) return
      // Left where it is: the page it goes to is drawn in its place.
      gone = true
      arriveByFinger(path)
      const it = brought.current[path]
      navigate(path, { replace: true, state: it && takeOver(it) })
    }

    settled.current = settle

    const bring = (path: string) => {
      if (brought.current[path]) return
      const it = { ...peekAt(path, latest.current.floor?.()), drawn: false }
      brought.current = { ...brought.current, [path]: it }
      setBeside(brought.current)
      // Its posts take a moment, which must not hold up the page.
      startTransition(() =>
        setBeside((all) => (all[path]?.peek === it.peek ? { ...all, [path]: { ...it, drawn: true } } : all)),
      )
    }

    const onScroll = () => {
      const { paths, current } = latest.current
      if (gone || paths.length < 2) return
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
      overlay?.setAttribute('data-away', '')
    }

    // The page is not changed under a finger, which would take the row away
    // from it. Heard from what was touched, as that may leave the page.
    const onTouch = (event: TouchEvent) => {
      touching.current = true
      const { target } = event
      const up = (end: Event) => {
        if ((end as TouchEvent).touches.length > 0) return
        target!.removeEventListener('touchend', up)
        target!.removeEventListener('touchcancel', up)
        touching.current = false
        window.setTimeout(() => settled.current(), REST)
      }
      target!.addEventListener('touchend', up)
      target!.addEventListener('touchcancel', up)
    }

    row.addEventListener('scroll', onScroll, { passive: true })
    row.addEventListener('scrollend', settle)
    row.addEventListener('touchstart', onTouch, { passive: true })
    return () => {
      gone = true
      window.clearTimeout(timer)
      overlay?.removeAttribute('data-away')
      row.removeEventListener('scroll', onScroll)
      row.removeEventListener('scrollend', settle)
      row.removeEventListener('touchstart', onTouch)
    }
  }, [overlay, here, dropBar])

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
              {it && (
                <div className="timeline-peek space-y-2" style={{ top: it.top }}>
                  {it.drawn ? (
                    <BesideFeed peek={it.peek}>{draw(path)}</BesideFeed>
                  ) : (
                    // At the top of the window, wherever its posts will be,
                    // or right under tabs that have not reached it.
                    <div style={{ paddingTop: Math.max(0, window.scrollY - it.top - (floor?.() ?? 0)) }}>
                      <FeedSkeleton />
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}
