// The timelines side by side under a finger, as in X's phone app.
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { ARRIVING, BesideFeed, drawBar, glideBar, liftBar, putBarDown, putDown, takeOver, useBeside, type Bar, type Beside, type Timelines } from '@/components/timeline-beside.tsx'
import { TimelineScroller } from '@/components/timeline-scroller.tsx'
import { arriveByFinger } from '@/components/timeline-tabs.tsx'
import { hasTrackpad, useIsMobile, useSwipesTabs } from '@/hooks/use-mobile.ts'
import { swipeGoesBack } from '@/hooks/use-back-swipe.ts'
import { swipeOpensDrawer } from '@/hooks/use-drawer-swipe.ts'
import { useSwipe } from '@/hooks/use-swipe.ts'
import { motionReduced } from '@/lib/motion.ts'
import { isIos } from '@/lib/install.ts'

// Faster than this, in pixels a millisecond, a finger letting go is a flick,
// which goes the way it was moving however far it got.
const FLICK = 0.3
const SETTLE = { duration: 260, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
// Past the last timeline there is nothing to bring in: the feed gives a
// little and comes back.
const GIVE = 0.2

type Drag = {
  frame: HTMLElement
  width: number
  bar: Bar | null
  /** Which side the feed it brings in is on. */
  side: 1 | -1
  next: string | undefined
  beside: Beside | null
  /** Let go and on its way there; run at once, it is there. */
  arrive?: () => void
}

/**
 * Holds a timeline, or one of a profile's tabs. On a phone or any other
 * touch screen, a finger going sideways across it takes it
 * along and brings in the timeline whose tab is on that side, where the
 * reader left it. Let go past the middle, or with a flick, it goes there;
 * otherwise the timeline comes back and nothing has happened.
 *
 * The timeline brought in is a feed of its own, drawn beside this one. The
 * page it leads to then takes up from it (`PeekContext`), so what is on
 * screen does not change as one stands in for the other. The pager stays as
 * the page changes, for the finger already on it: only what it holds is drawn
 * anew.
 *
 * On iPhone and iPad the browser's own scrolling does this instead, for its
 * frame rate, and on a computer, for a trackpad, which scrolls and has no
 * finger to follow: `TimelineScroller`.
 */
export function TimelinePager(props: Timelines & { children: ReactNode }) {
  const [scrolls] = useState(() => isIos() || hasTrackpad())
  return scrolls ? <TimelineScroller {...props} /> : <DraggedPager {...props} />
}

function DraggedPager({ paths, at, draw: drawFeed, floor, ahead, children }: Timelines & { children: ReactNode }) {
  const isMobile = useIsMobile()
  const swipes = useSwipesTabs()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const here = at ?? pathname
  const current = paths.indexOf(here)
  const pager = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const settling = useRef<Animation[]>([])
  // Where the feed was when a finger caught it on its way back.
  const caught = useRef(0)
  const { beside, bring, letGo, clear: clearBeside, setElement } = useBeside(
    { paths: swipes ? paths : [], current: swipes ? current : -1, floor, ahead },
    () => drag.current !== null,
  )

  const draw = ({ bar, side, width }: Drag, dx: number) => {
    pager.current!.style.transform = `translateX(${dx}px)`
    if (bar) drawBar(bar, current, current + side, Math.min(1, Math.abs(dx) / width))
  }

  const clear = () => {
    const { frame, bar } = drag.current ?? {}
    drag.current = null
    settling.current = []
    caught.current = 0
    putDown(pager.current)
    frame?.style.removeProperty('overflow-x')
    putBarDown(bar)
  }

  // The feed on that side of this one, if there is one, to be drawn there.
  const begin = (side: 1 | -1) => {
    const frame = pager.current!.closest<HTMLElement>('.page-frame')!
    const next = paths[current + side]
    drag.current = {
      frame,
      width: frame.clientWidth,
      bar: liftBar(frame),
      side,
      next,
      // Drawn as if the page were scrolled to where that timeline was left.
      beside: next === undefined ? null : bring(next),
    }
    // Clipped at the column, so a feed beside it does not make the page
    // wider. `clip`, unlike `hidden`, leaves the top bar sticky.
    frame.style.overflowX = 'clip'
    // A layer of its own, as the bar has, so that following the finger only
    // moves what is already painted: without it each move paints both feeds
    // again. Only for the drag, as a layer the length of a feed takes memory.
    pager.current!.style.willChange = 'transform'
  }

  const settle = (dx: number, go: boolean) => {
    const it = drag.current
    if (!it) return
    const done = () => {
      if (drag.current !== it) return
      settling.current = []
      if (!go) {
        clear()
        letGo()
        return
      }
      // Left where it is: the page it goes to is drawn in its place. Once.
      it.arrive = () => {}
      arriveByFinger(it.next!)
      navigate(it.next!, { ...ARRIVING, state: takeOver(it.beside!) })
    }
    const page = pager.current!
    const before = page.style.transform
    const end = go ? Math.sign(dx) * it.width : 0
    const to = () => draw(it, end)
    if (motionReduced()) {
      to()
      return done()
    }
    const glides = it.bar ? glideBar(it.bar, to, SETTLE) : (to(), [])
    const slide = page.animate([{ transform: before }, { transform: page.style.transform }], SETTLE)
    settling.current = [slide, ...glides]
    slide.onfinish = done
    if (go) it.arrive = done
  }

  // A finger on a feed still on its way back takes it from where it is; one
  // on its way out is let go at once, for the next swipe to start from there.
  const hold = () => {
    if (settling.current.length === 0) return
    if (drag.current?.arrive) return drag.current.arrive()
    const at = new DOMMatrix(getComputedStyle(pager.current!).transform).m41
    for (const animation of settling.current) animation.cancel()
    settling.current = []
    caught.current = at
  }

  const damped = (dx: number) => (drag.current?.next === undefined ? dx * GIVE : dx)

  const follow = (moved: number) => {
    hold()
    const dx = moved + caught.current
    if (drag.current?.arrive || dx === 0) return
    const side = dx < 0 ? 1 : -1
    // Before the first timeline is the drawer, or the page before this one,
    // where a swipe goes to either: on a phone's width.
    if (isMobile && !drag.current && side < 0 && current === 0 && (swipeOpensDrawer() || swipeGoesBack())) return
    if (!drag.current || drag.current.next !== paths[current + side]) begin(side)
    draw(drag.current!, damped(dx))
  }

  useSwipe(swipes && current >= 0 && paths.length > 1, {
    onMove: follow,
    onEnd: (moved, velocity) => {
      // Gone again as soon as the page it came down on was drawn.
      if (!drag.current) follow(moved)
      if (!drag.current || drag.current.arrive) return
      const dx = moved + caught.current
      caught.current = 0
      const along = velocity * Math.sign(dx)
      const go =
        drag.current.next !== undefined &&
        (along > FLICK || (along > -FLICK && Math.abs(dx) > drag.current.width / 2))
      settle(damped(dx), go)
    },
    onCancel: () => {
      caught.current = 0
      if (!drag.current?.arrive) settle(0, false)
    },
    // What is over the tabs, or beside them on a wide screen, does not go with
    // the finger, so is not swiped.
  }, floor || !isMobile ? pager : undefined)

  // What the last swipe set, once the page is another timeline's or is gone.
  useLayoutEffect(
    () => () => {
      clear()
      clearBeside()
    },
    [here],
  )

  return (
    <div ref={pager} className="timeline-pager space-y-2" data-first={current <= 0 ? '' : undefined}>
      <Fragment key={here}>{children}</Fragment>
      {[-1, 1].map((side) => {
        const path = paths[current + side]
        const it = current >= 0 && path !== undefined && beside[path]
        return it && (
          <div key={path} inert className="timeline-side" data-side={side > 0 ? 'after' : 'before'}>
            <BesideFeed it={it} path={path} draw={drawFeed} floor={floor} setElement={setElement} />
          </div>
        )
      })}
    </div>
  )
}
