// The switcher between the timelines, as X's phone app has For you and
// Following along its top bar.
import { useEffect, useState, type ReactNode } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'

import { getCachedInstance, getInstance } from '../api.ts'
import { getToken } from '../auth.ts'
import { getMeAccount } from '../me.ts'
import { useIsMobile } from '@/hooks/use-mobile.ts'
import { liveFeedsFor } from '@/components/top-bar.tsx'
import { RefreshBar } from '@/components/refresh-bar.tsx'
import { useRefreshEdge } from '@/lib/refresh.ts'
import { cn } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

/**
 * Following, This server and Other servers as one row of tabs, each as wide as
 * the others, the current one in bold over a bar. It stands in for the
 * timeline's heading: the tab says which feed this is. Signed out, "/" is
 * the local timeline, so its tab owns that path; a feed the reader may not
 * read has no tab. On a phone it rides in the sticky top bar (`TopBar`'s
 * `tabs`), so switching is always a thumb away, and a swipe sideways across
 * the feed goes to the tab beside this one, as X's app does.
 *
 * `children`, what the timeline can do (Home's announcements), go at the end.
 */
export function TimelineTabs({ children }: { children?: ReactNode }) {
  useRefreshEdge()
  const token = getToken()
  const [, setInstance] = useState(getCachedInstance)
  // The feeds' access is the instance's to say; until it has, a member's
  // tabs would be missing the very ones they came for.
  useEffect(() => {
    let cancelled = false
    getInstance()
      .then((instance) => !cancelled && setInstance(instance))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])
  // The feed being read has its tab whatever the instance has said, so a
  // page never lacks the tab that names it; the server decides what it shows.
  const { pathname } = useLocation()
  const access = liveFeedsFor(token, getMeAccount())
  const local = access.local || pathname === '/local'
  const federated = access.federated || pathname === '/public'
  const tabs = [
    ...(token ? [{ to: '/', label: t({ id: 'account.following', defaultMessage: 'Following' }) }] : []),
    ...(local ? [{ to: token ? '/local' : '/', label: t({ id: 'firehose.local', defaultMessage: 'This server' }) }] : []),
    ...(federated ? [{ to: '/public', label: t({ id: 'eunha.navigation.other_servers', defaultMessage: 'Other servers' }) }] : []),
  ]
  useSwipeBetween(tabs.map((tab) => tab.to), pathname)
  return (
    <nav
      aria-label={t({ id: 'eunha.timeline_tabs.label', defaultMessage: 'Timelines' })}
      className="timeline-tabs frame-bleed relative flex items-stretch border-b"
    >
      {tabs.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          end
          className={({ isActive }) =>
            cn(
              'hover:bg-muted/60 relative flex h-12 min-w-0 flex-1 items-center justify-center px-2 text-[0.95rem] no-underline',
              isActive ? 'text-foreground font-bold' : 'text-muted-foreground font-medium',
            )
          }
        >
          {({ isActive }) => (
            <>
              <span className="truncate">{tab.label}</span>
              {isActive && <span aria-hidden className="bg-primary absolute bottom-0 h-1 w-14 rounded-full" />}
            </>
          )}
        </NavLink>
      ))}
      {children && <div className="flex shrink-0 items-center px-2">{children}</div>}
      <RefreshBar at="edge" />
    </nav>
  )
}

/** How far, in CSS pixels, a finger must travel sideways to switch. */
const SWIPE_DISTANCE = 64
// Near the screen's sides the system's own back and forward swipes start.
const EDGE = 24
// A drawer, dialog or menu open over the page takes the gesture for itself,
// as do the fields one types in.
const OVERLAY = '[data-slot="sheet-content"], [role="dialog"], [role="alertdialog"], [role="menu"]'
const FIELD = 'input, textarea, select, [contenteditable]'

// Something between the finger and the page that scrolls sideways itself
// (a row of chips, a wide table) keeps the swipe.
function scrollsSideways(element: Element | null) {
  for (let el = element; el && el !== document.body; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth) {
      const overflow = getComputedStyle(el).overflowX
      if (overflow === 'auto' || overflow === 'scroll') return true
    }
  }
  return false
}

/**
 * On a phone, a swipe left goes to the next of `paths` and a swipe right to
 * the one before, from wherever on the page it starts. A swipe that is more
 * up and down than sideways is the page's scroll and is left alone.
 */
function useSwipeBetween(paths: string[], pathname: string) {
  const isMobile = useIsMobile()
  const navigate = useNavigate()
  const key = paths.join(' ')
  useEffect(() => {
    const list = key.split(' ')
    const current = list.indexOf(pathname)
    if (!isMobile || current < 0 || list.length < 2) return
    let start: { x: number; y: number } | null = null
    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      const target = event.target instanceof Element ? event.target : null
      start =
        event.touches.length === 1 &&
        touch.clientX > EDGE &&
        touch.clientX < window.innerWidth - EDGE &&
        !document.querySelector(OVERLAY) &&
        !target?.closest(FIELD) &&
        !scrollsSideways(target)
          ? { x: touch.clientX, y: touch.clientY }
          : null
    }
    const onEnd = (event: TouchEvent) => {
      if (!start) return
      const touch = event.changedTouches[0]
      const dx = touch.clientX - start.x
      const dy = touch.clientY - start.y
      start = null
      if (Math.abs(dx) < SWIPE_DISTANCE || Math.abs(dx) < Math.abs(dy) * 2) return
      if (window.getSelection()?.toString()) return
      const next = list[current + (dx < 0 ? 1 : -1)]
      if (next !== undefined) navigate(next)
    }
    const onCancel = () => {
      start = null
    }
    window.addEventListener('touchstart', onStart, { passive: true })
    window.addEventListener('touchend', onEnd)
    window.addEventListener('touchcancel', onCancel)
    return () => {
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', onCancel)
    }
  }, [isMobile, key, pathname, navigate])
}
