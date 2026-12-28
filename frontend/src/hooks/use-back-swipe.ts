import { useCallback, useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { useIsMobile } from '@/hooks/use-mobile.ts'
import { isAtStart, isClearOfEdges, OVERLAY, useSwipe } from '@/hooks/use-swipe.ts'
import { hostDrawsNavigation, hostLeavesBackSwipe, isFirstPage, isPlace } from '@/lib/host.ts'
import { motionReduced } from '@/lib/motion.ts'
import { showPageBefore } from '@/lib/page-before.ts'
import { comesByFinger, place } from '@/lib/page-change.ts'

// Faster than this, in pixels a millisecond, a finger letting go is a flick.
const FLICK = 0.3
const SETTLE = { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
// How far to the side the page before starts, coming in slower than this one goes.
const BEHIND = 0.3
// How long the page before may take to come, before this one is put back.
const PATIENCE = 1000

/**
 * Whether a finger going right on this page goes back: in an app that draws
 * the navigation, wherever there is a page to go back to. The app's tabs have
 * the drawer there instead (`swipeOpensDrawer`), and a browser its own swipe
 * from the screen's side. `target` is what the finger is on.
 */
export const swipeGoesBack = (target: Element | null = null) =>
  hostDrawsNavigation() &&
  !isFirstPage() &&
  !isPlace(window.location.pathname) &&
  // Across another timeline or tab it goes to the one before, but not over
  // what is above the tabs, such as a profile's head.
  !target?.closest('.timeline-pager:not([data-first]), .timeline-scroller:not([data-first])')

// WebKit's own swipe from the side uncovers nothing where the page before was
// scrolled to another place than this one: it shows its picture of that page
// only if the scroll is WebKit's to bring back, which it is not
// (`NavigationScroll`). So an app that can holds it back where the page says it
// goes back itself (`HostState`). The page alone cannot: a quick finger has
// WebKit's under way before the page has answered for it.
const takesFromSystem = (touch: Touch) => hostLeavesBackSwipe() && isAtStart(touch)

const underAt = (at: number) => `translateX(${(at / window.innerWidth - 1) * BEHIND * 100}%)`

/** The phone's page under a finger going right, and off to the one before it. */
export function useBackSwipe(): void {
  const isMobile = useIsMobile()
  const navigate = useNavigate()
  const { key } = useLocation()
  const held = useRef<{ frame: HTMLElement; under: HTMLElement | null; at: number } | null>(null)
  const leaving = useRef(false)
  const timer = useRef(0)

  const release = useCallback(() => {
    window.clearTimeout(timer.current)
    leaving.current = false
    const { frame, under } = held.current ?? {}
    held.current = null
    if (!frame) return
    // Until the page itself is drawn, scrolled to where it was.
    if (under) requestAnimationFrame(() => requestAnimationFrame(() => under.remove()))
    for (const animation of frame.getAnimations()) animation.cancel()
    frame.style.removeProperty('transform')
    frame.classList.remove('page-over')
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
      if (!go) {
        it.under?.remove()
        return release()
      }
      comesByFinger()
      navigate(-1)
      timer.current = window.setTimeout(release, PATIENCE)
    }
    it.frame.style.transform = `translateX(${end}px)`
    if (it.under) it.under.style.transform = underAt(end)
    if (motionReduced()) return done()
    it.under?.animate([{ transform: underAt(it.at) }, { transform: underAt(end) }], SETTLE)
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
        held.current = { frame, under: showPageBefore(place(), frame), at: 0 }
        frame.classList.add('page-over')
        // Out to the side, it does not make the page wider.
        if (frame.parentElement) frame.parentElement.style.overflowX = 'clip'
      }
      held.current.at = Math.max(0, dx)
      held.current.frame.style.transform = `translateX(${held.current.at}px)`
      if (held.current.under) held.current.under.style.transform = underAt(held.current.at)
    },
    onEnd: (dx, velocity) =>
      settle(velocity > FLICK || (velocity > -FLICK && dx > window.innerWidth / 2)),
    onCancel: () => settle(false),
  }, undefined, {
    way: 1,
    from: (touch, target) => !leaving.current && !document.querySelector(OVERLAY) &&
      // From the side it goes back whatever is there, as the system's does.
      (takesFromSystem(touch) ? swipeGoesBack() : isClearOfEdges(touch) && swipeGoesBack(target)),
    takes: hostLeavesBackSwipe() ? takesFromSystem : undefined,
  })
}
