import { useCallback, useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { useIsMobile } from '@/hooks/use-mobile.ts'
import { isClearOfEdges, OVERLAY, useSwipe } from '@/hooks/use-swipe.ts'
import { hostDrawsNavigation, isFirstPage, isPlace } from '@/lib/host.ts'
import { motionReduced } from '@/lib/motion.ts'
import { comesByFinger } from '@/lib/page-change.ts'

// Faster than this, in pixels a millisecond, a finger letting go is a flick.
const FLICK = 0.3
const SETTLE = { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
// How long the page before may take to come, before this one is put back.
const PATIENCE = 1000

/**
 * Whether a finger going right on this page goes back: in an app that draws
 * the navigation, wherever there is a page to go back to. The app's tabs have
 * the drawer there instead (`swipeOpensDrawer`), and a browser its own swipe
 * from the screen's side.
 */
export const swipeGoesBack = () =>
  hostDrawsNavigation() &&
  !isFirstPage() &&
  !isPlace(window.location.pathname) &&
  // From another timeline or tab it goes to the one before.
  !document.querySelector('.timeline-pager:not([data-first]), .timeline-scroller:not([data-first])')

/** The phone's page under a finger going right, and off to the one before it. */
export function useBackSwipe(): void {
  const isMobile = useIsMobile()
  const navigate = useNavigate()
  const { key } = useLocation()
  const held = useRef<{ frame: HTMLElement; at: number } | null>(null)
  const leaving = useRef(false)
  const timer = useRef(0)

  const release = useCallback(() => {
    window.clearTimeout(timer.current)
    leaving.current = false
    const frame = held.current?.frame
    held.current = null
    if (!frame) return
    for (const animation of frame.getAnimations()) animation.cancel()
    frame.style.removeProperty('transform')
    frame.parentElement?.style.removeProperty('overflow-x')
  }, [])
  // The page before may be drawn in this one's own element.
  useLayoutEffect(() => release, [key, release])

  const settle = (go: boolean) => {
    const it = held.current
    if (!it || leaving.current) return
    leaving.current = true
    const end = go ? window.innerWidth : 0
    const done = () => {
      if (held.current !== it) return
      if (!go) return release()
      comesByFinger()
      navigate(-1)
      timer.current = window.setTimeout(release, PATIENCE)
    }
    it.frame.style.transform = `translateX(${end}px)`
    if (motionReduced()) return done()
    it.frame.animate(
      [{ transform: `translateX(${it.at}px)` }, { transform: `translateX(${end}px)` }],
      SETTLE,
    ).onfinish = done
  }

  useSwipe(isMobile && hostDrawsNavigation(), {
    onMove: (dx) => {
      if (leaving.current) return
      if (!held.current) {
        const frame = document.querySelector<HTMLElement>('.page-frame')
        if (!frame) return
        held.current = { frame, at: 0 }
        // Out to the side, it does not make the page wider.
        if (frame.parentElement) frame.parentElement.style.overflowX = 'clip'
      }
      held.current.at = Math.max(0, dx)
      held.current.frame.style.transform = `translateX(${held.current.at}px)`
    },
    onEnd: (dx, velocity) =>
      settle(velocity > FLICK || (velocity > -FLICK && dx > window.innerWidth / 2)),
    onCancel: () => settle(false),
  }, undefined, {
    way: 1,
    from: (touch) => !leaving.current && !document.querySelector(OVERLAY) && isClearOfEdges(touch) && swipeGoesBack(),
  })
}
