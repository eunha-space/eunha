// The timelines side by side under a finger, as in X's phone app.
import { startTransition, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { getToken } from '../auth.ts'
import { StatusFeed, type TimelineKind } from '@/components/status-feed.tsx'
import { arriveByFinger, useTimelines } from '@/components/timeline-tabs.tsx'
import { useIsMobile } from '@/hooks/use-mobile.ts'
import { useSwipe } from '@/hooks/use-swipe.ts'
import { motionReduced } from '@/lib/motion.ts'
import { PeekContext, positionOf, resumeState, type Peek } from '@/lib/resume.ts'

// Faster than this, in pixels a millisecond, a finger letting go is a flick,
// which goes the way it was moving however far it got.
const FLICK = 0.3
const SETTLE = { duration: 260, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
// Past the last timeline there is nothing to bring in: the feed gives a
// little and comes back.
const GIVE = 0.2

// What a drag sets on the feed and the bar, taken off again after it.
const LIFTED = ['transform', 'transform-origin', 'will-change']

let peeks = 0

const kindOf = (path: string): TimelineKind =>
  path === '/public' ? 'public' : path === '/local' || !getToken() ? 'local' : 'home'

type Drag = {
  frame: HTMLElement
  width: number
  /** The bar under the tabs' names, and where it is and would go. */
  bar: HTMLElement | null
  from: DOMRect | null
  to: DOMRect | null
  next: string | undefined
  peek: Peek | null
  /** Let go and on its way there; run at once, it is there. */
  arrive?: () => void
}

/**
 * Holds a timeline. On a phone, a finger going sideways across it takes it
 * along and brings in the timeline whose tab is on that side, where the
 * reader left it. Let go past the middle, or with a flick, it goes there;
 * otherwise the timeline comes back and nothing has happened.
 *
 * The timeline brought in is a feed of its own, drawn beside this one. The
 * page it leads to then takes up from it (`PeekContext`), so what is on
 * screen does not change as one stands in for the other.
 */
export function TimelinePager({ children }: { children: ReactNode }) {
  const isMobile = useIsMobile()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const paths = useTimelines().map((tab) => tab.to)
  const current = paths.indexOf(pathname)
  const pager = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const settling = useRef<Animation[]>([])
  // Where the feed was when a finger caught it on its way back.
  const caught = useRef(0)
  const [beside, setBeside] = useState<{ path: string; side: 1 | -1; top: number; peek: Peek } | null>(null)

  const draw = ({ bar, from, to, width }: Drag, dx: number) => {
    pager.current!.style.transform = `translateX(${dx}px)`
    if (!bar || !from) return
    const part = to ? Math.min(1, Math.abs(dx) / width) : 0
    // Scaled, not resized, so that no move of the finger lays the page out.
    const scale = 1 + ((to ?? from).width / from.width - 1) * part
    bar.style.transform = `translateX(${((to ?? from).left - from.left) * part}px) scaleX(${scale})`
  }

  const clear = () => {
    const { frame, bar } = drag.current ?? {}
    drag.current = null
    settling.current = []
    caught.current = 0
    for (const property of LIFTED) pager.current?.style.removeProperty(property)
    frame?.style.removeProperty('overflow-x')
    for (const property of LIFTED) bar?.style.removeProperty(property)
  }

  // The feed on that side of this one, if there is one, to be drawn there.
  const begin = (side: 1 | -1) => {
    const frame = pager.current!.closest<HTMLElement>('.page-frame')!
    const next = paths[current + side]
    const nav = frame.querySelector('.timeline-tabs')
    const bar = nav?.querySelector<HTMLElement>('[data-slot="timeline-indicator"]') ?? null
    // Measured where it rests, not where the last side had taken it.
    for (const property of LIFTED) bar?.style.removeProperty(property)
    const label = next === undefined ? null : nav?.querySelectorAll('[data-slot="timeline-label"]')[current + side]
    const resume = next === undefined ? null : resumeState(next)?.resume ?? null
    const position = positionOf(resume)
    const peek = next === undefined ? null : { entry: `peek:${++peeks}`, resume: position > 0 ? resume : null }
    drag.current = {
      frame,
      width: frame.clientWidth,
      bar,
      from: bar?.getBoundingClientRect() ?? null,
      to: label?.getBoundingClientRect() ?? null,
      next,
      peek,
    }
    // Clipped at the column, so a feed beside it does not make the page
    // wider. `clip`, unlike `hidden`, leaves the top bar sticky.
    frame.style.overflowX = 'clip'
    // Layers of their own, so that following the finger only moves what is
    // already painted: without them each move paints both feeds again. Only
    // for the drag, as a layer the length of a feed takes memory.
    pager.current!.style.willChange = 'transform'
    if (bar) {
      bar.style.willChange = 'transform'
      bar.style.transformOrigin = 'left'
    }
    // Drawn as if the page were scrolled to where that timeline was left. A
    // long one takes a moment, which must not hold up the finger.
    startTransition(() =>
      setBeside(peek && { path: next!, side, top: Math.max(0, window.scrollY) - position, peek }),
    )
  }

  const settle = (dx: number, go: boolean) => {
    const it = drag.current
    if (!it) return
    const done = () => {
      if (drag.current !== it) return
      settling.current = []
      if (!go) {
        clear()
        setBeside(null)
        return
      }
      // Left where it is: the page it goes to is drawn in its place. Once.
      it.arrive = () => {}
      arriveByFinger(it.next!)
      navigate(it.next!, { replace: true, state: { resume: it.peek!.resume ?? it.peek!.entry } })
    }
    const page = pager.current!
    const { bar } = it
    const before = [page.style.transform, bar?.style.transform]
    const end = go ? Math.sign(dx) * it.width : 0
    draw(it, end)
    if (motionReduced()) return done()
    const slide = page.animate([{ transform: before[0] }, { transform: page.style.transform }], SETTLE)
    settling.current = [slide]
    if (bar && before[1]) {
      settling.current.push(
        bar.animate([{ transform: before[1] }, { transform: bar.style.transform }], SETTLE),
      )
    }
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

  useSwipe(isMobile && current >= 0 && paths.length > 1, {
    onMove: (moved) => {
      hold()
      const dx = moved + caught.current
      if (drag.current?.arrive || dx === 0) return
      const side = dx < 0 ? 1 : -1
      if (!drag.current || drag.current.next !== paths[current + side]) begin(side)
      draw(drag.current!, damped(dx))
    },
    onEnd: (moved, velocity) => {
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
  })

  // Gone somewhere else meanwhile, the frame may outlive this feed.
  useLayoutEffect(() => clear, [])

  return (
    <div ref={pager} className="timeline-pager space-y-2">
      {children}
      {beside && (
        <div
          key={beside.peek.entry}
          inert
          className="timeline-peek space-y-2"
          data-side={beside.side > 0 ? 'after' : 'before'}
          style={{ top: beside.top }}
        >
          <PeekContext value={beside.peek}>
            <StatusFeed kind={kindOf(beside.path)} token={getToken()} />
          </PeekContext>
        </div>
      )}
    </div>
  )
}
