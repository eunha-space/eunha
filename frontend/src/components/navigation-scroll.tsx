import { RefreshBar } from '@/components/refresh-bar.tsx'
import { onMovedOn } from '@/lib/glide.ts'
import { isIos } from '@/lib/install.ts'
import { pageDrawn } from '@/lib/page-change.ts'
import { loadPage, useRefreshKey } from '@/lib/refresh.ts'
import { Suspense, useEffect, useLayoutEffect } from 'react'
import { Outlet, useLocation, useNavigationType } from 'react-router-dom'
import { getToken } from '../auth.ts'
import { arrivalPosition, onScreenSavedBy, savePosition } from '@/lib/resume.ts'

/**
 * Keeps the browser from scrolling a page come back to, which is done below.
 *
 * On iPhone and iPad a finger from the screen's side uncovers a picture of the
 * page before, and WebKit leaves it empty for an entry whose scrolling is not
 * its own, unless both pages are scrolled alike. So there every entry is its
 * own but while it is being gone to: WebKit scrolls right after `popstate`, and
 * only if the entry still says so then.
 */
function holdScrolling() {
  const previous = history.scrollRestoration
  const hold = () => { history.scrollRestoration = 'manual' }
  if (!isIos()) {
    hold()
    return () => { history.scrollRestoration = previous }
  }
  const letGo = () => { history.scrollRestoration = 'auto' }
  let timer = 0
  const onPop = () => {
    hold()
    window.clearTimeout(timer)
    timer = window.setTimeout(letGo)
  }
  letGo()
  window.addEventListener('popstate', onPop, { capture: true })
  // Loaded anew, the page starts at its top, as anywhere else.
  window.addEventListener('pagehide', hold)
  window.addEventListener('pageshow', letGo)
  return () => {
    window.clearTimeout(timer)
    window.removeEventListener('popstate', onPop, { capture: true })
    window.removeEventListener('pagehide', hold)
    window.removeEventListener('pageshow', letGo)
    history.scrollRestoration = previous
  }
}

export function NavigationScroll() {
  const location = useLocation()
  const navigationType = useNavigationType()
  const key = JSON.stringify([getToken(), location.key])
  const refreshKey = useRefreshKey()

  useLayoutEffect(holdScrolling, [])

  useLayoutEffect(() => {
    const target = arrivalPosition(location, navigationType)
    let restoring = target > 0
    let lastPosition = target
    // Profile headers and feed pages arrive asynchronously. Retry as their
    // layout grows, and yield immediately when the reader interacts.
    const restore = () => {
      if (window.scrollY !== target) window.scrollTo({ top: target, behavior: 'instant' })
    }
    const observer = new ResizeObserver(() => { if (restoring) restore() })
    const stop = () => {
      restoring = false
      observer.disconnect()
      lastPosition = window.scrollY
    }
    const record = () => {
      // Further down than it is held was somebody's doing, such as dragging
      // the scrollbar, which none of the events below tell of. A page too
      // short only ever stops above it, and where the browser moves the page
      // as it grows, the observer has put it back before this hears of it.
      if (restoring && window.scrollY > target + 1) stop()
      if (!restoring) lastPosition = window.scrollY
    }
    restore()
    // The address was there before. The browser tests wait for this
    // (e2e/still-page.ts).
    document.documentElement.dataset.drawn = location.key
    pageDrawn()
    if (restoring) observer.observe(document.body)
    const timer = window.setTimeout(stop, 10_000)
    window.addEventListener('scroll', record, { passive: true })
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
    for (const event of events) window.addEventListener(event, stop, { passive: true })
    // Taken somewhere by the client itself, as by an app's Home button, which is
    // no touch on the page.
    const unhold = onMovedOn(stop)
    const save = () => savePosition(location.key, lastPosition)
    const unregister = onScreenSavedBy(save)
    return () => {
      save()
      unregister()
      unhold()
      window.clearTimeout(timer)
      observer.disconnect()
      window.removeEventListener('scroll', record)
      for (const event of events) window.removeEventListener(event, stop)
    }
    // `key` stands for the location: its entry, and whose page it is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, navigationType])

  // The first page of the visit shows the bar while it loads. The page's own
  // effects, which send its requests, have run by the time this one does.
  useEffect(() => { loadPage() }, [])

  // `refreshPage` remounts a page with no feed on it, so it loads again.
  return (
    <>
      <RefreshBar />
      {/* For a page whose code is yet to come (`lazyPage`). Gone to from
          another, that one stays until it is here. */}
      <Suspense fallback={null}>
        <Outlet key={refreshKey} />
      </Suspense>
    </>
  )
}
