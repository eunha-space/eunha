// The switcher between the timelines, as X's phone app has For you and
// Following along its top bar.
import { useEffect, useState, type ReactNode } from 'react'
import { NavLink, useLocation } from 'react-router-dom'

import { getCachedInstance, getInstance } from '../api.ts'
import { getToken } from '../auth.ts'
import { getMeAccount } from '../me.ts'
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
 * `tabs`), so switching is always a thumb away.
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
