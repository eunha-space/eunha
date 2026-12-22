import { RefreshBar } from '@/components/refresh-bar.tsx'
import { loadPage, useRefreshKey } from '@/lib/refresh.ts'
import { useEffect, useLayoutEffect } from 'react'
import { Outlet, useLocation, useNavigationType } from 'react-router-dom'
import { getToken } from '../auth.ts'
import { positionOf, resumedEntry, savePosition } from '@/lib/resume.ts'

export function NavigationScroll() {
  const location = useLocation()
  const navigationType = useNavigationType()
  const key = JSON.stringify([getToken(), location.key])
  const refreshKey = useRefreshKey()

  useLayoutEffect(() => {
    const previous = history.scrollRestoration
    history.scrollRestoration = 'manual'
    return () => { history.scrollRestoration = previous }
  }, [])

  useLayoutEffect(() => {
    const target = positionOf(resumedEntry(location, navigationType))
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
      if (!restoring) lastPosition = window.scrollY
    }
    restore()
    if (restoring) observer.observe(document.body)
    const timer = window.setTimeout(stop, 10_000)
    window.addEventListener('scroll', record, { passive: true })
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
    for (const event of events) window.addEventListener(event, stop, { passive: true })
    return () => {
      savePosition(location.key, lastPosition)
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
      <Outlet key={refreshKey} />
    </>
  )
}
