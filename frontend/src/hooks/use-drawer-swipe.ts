import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import { useIsMobile } from '@/hooks/use-mobile.ts'
import { isClearOfEdges, OVERLAY, useSwipe } from '@/hooks/use-swipe.ts'
import { hostDrawsNavigation } from '@/lib/host.ts'
import { motionReduced } from '@/lib/motion.ts'

// Faster than this, in pixels a millisecond, a finger letting go is a flick.
const FLICK = 0.3
const SETTLE = { duration: 240, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'forwards' as const }

// The pages an app's own tabs open, which have none before them there.
const PLACES = ['/', '/local', '/public', '/explore', '/notifications', '/messages']

/** Nothing in the web client comes before this page. */
const isFirst = () => !((window.history.state as { idx?: number } | null)?.idx ?? 0)

/**
 * Whether a finger going right on this page opens the drawer, as in X's app:
 * in an app that draws the navigation, where there is no page to go back to.
 * In a browser no swipe opens it: from the screen's side the same swipe is the
 * way back, so one motion would do two things by where it began.
 */
export const swipeOpensDrawer = () =>
  hostDrawsNavigation() &&
  (isFirst() || PLACES.includes(window.location.pathname)) &&
  // From another timeline or tab it goes to the one before.
  !document.querySelector('.timeline-pager:not([data-first]), .timeline-scroller:not([data-first])')

let held = false
/** A finger has the drawer: what it lets go over is no press outside it. */
export const isDrawerHeld = () => held

const parts = () => ({
  drawer: document.querySelector<HTMLElement>('[data-slot="sidebar"][data-mobile="true"]'),
  shade: document.querySelector<HTMLElement>('[data-slot="sheet-overlay"]'),
})

/**
 * The phone's drawer under a finger, opening and closing. Returns whether one
 * is bringing it in, when it is drawn but not open yet.
 */
export function useDrawerSwipe(open: boolean, setOpen: (open: boolean) => void): boolean {
  const isMobile = useIsMobile()
  const [arriving, setArriving] = useState(false)
  // How far in it is, 0 to 1, and how far it was as the finger took it.
  const at = useRef(0)
  const from = useRef<number | null>(null)
  const settling = useRef<Animation[]>([])

  const draw = useCallback((to: number) => {
    at.current = to
    const { drawer, shade } = parts()
    // styles.css holds it off screen, and still, until it is drawn here.
    if (drawer) drawer.style.transform = `translateX(${(to - 1) * 100}%)`
    if (shade) shade.style.opacity = String(to)
  }, [])

  const release = useCallback(() => {
    for (const animation of settling.current) animation.cancel()
    settling.current = []
    const { drawer, shade } = parts()
    drawer?.style.removeProperty('transform')
    shade?.style.removeProperty('opacity')
    delete document.documentElement.dataset.drawerHeld
    held = false
  }, [])

  // Gone, it can be let go of: before, it would come back to fade away.
  useLayoutEffect(() => {
    if (open || !held) return
    const look = () => {
      if (from.current !== null) return
      if (parts().drawer) requestAnimationFrame(look)
      else release()
    }
    look()
  }, [open, release])
  useLayoutEffect(() => release, [release])

  const settle = (to: 0 | 1) => {
    const { drawer, shade } = parts()
    const start = at.current
    from.current = null
    const done = () => {
      setArriving(false)
      if (to === 0) {
        setOpen(false)
        return
      }
      release()
    }
    // At its end already, under the animation: let go of from where the finger
    // left it, the drawer's own transition would start over from there.
    draw(to)
    if (!drawer || motionReduced()) return done()
    const slide = drawer.animate(
      [{ transform: `translateX(${(start - 1) * 100}%)` }, { transform: `translateX(${(to - 1) * 100}%)` }],
      SETTLE,
    )
    settling.current = [slide]
    if (shade) settling.current.push(shade.animate([{ opacity: start }, { opacity: to }], SETTLE))
    slide.onfinish = done
  }

  const follow = (opens: boolean) => ({
    onMove: (dx: number) => {
      // Caught on its way, it is left to arrive.
      if (settling.current.length > 0) return
      if (from.current === null) {
        from.current = opens ? 0 : 1
        held = true
        document.documentElement.dataset.drawerHeld = ''
        if (opens) {
          setArriving(true)
          setOpen(true)
        }
      }
      const { drawer } = parts()
      const width = drawer?.offsetWidth || 264
      draw(Math.min(1, Math.max(0, from.current + dx / width)))
    },
    onEnd: (_: number, velocity: number) => {
      if (from.current === null) return
      settle(velocity > FLICK || (velocity > -FLICK && at.current > 0.5) ? 1 : 0)
    },
    onCancel: () => {
      if (from.current !== null) settle(opens ? 0 : 1)
    },
  })

  const canSwipe = isMobile && hostDrawsNavigation()
  // Which of the two is for `from` to say, as a swipe outlives a render.
  useSwipe(canSwipe && (!open || arriving), follow(true), undefined, {
    way: 1,
    from: (touch) =>
      !held && !document.querySelector(OVERLAY) && swipeOpensDrawer() && (isClearOfEdges(touch) || isFirst()),
  })
  useSwipe(canSwipe && open && !arriving, follow(false), undefined, { way: -1, from: () => !held })
  return arriving
}
