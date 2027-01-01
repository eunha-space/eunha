// The switcher between the timelines, as X's phone app has For you and
// Following along its top bar.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { NavLink, useLocation } from 'react-router-dom'

import { getCachedInstance, getInstance } from '../api.ts'
import { getToken } from '../auth.ts'
import { Skeleton } from '@/components/ui/skeleton.tsx'
import { getMeAccount } from '../me.ts'
import { liveFeedsFor, useReclickRefresh } from '@/components/top-bar.tsx'
import { RefreshBar } from '@/components/refresh-bar.tsx'
import { landingPage, liveFeedAccessOfPage, localFeedHasPosts, siteName } from '@/lib/server-meta.ts'
import { motionReduced } from '@/lib/motion.ts'
import { useRefreshEdge } from '@/lib/refresh.ts'
import { noteVisit, resumeState } from '@/lib/resume.ts'
import { cn } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

/** The tabs, in order: the timelines this reader may read. Null stands for one
 *  most servers have, until the page or the instance has said which
 *  there are. */
export function useTimelineTabs() {
  const token = getToken()
  const [instance, setInstance] = useState(getCachedInstance)
  const [failed, setFailed] = useState(false)
  const { pathname } = useLocation()
  // The feeds' access is the instance's to say; until it has, a member's
  // tabs would be missing the very ones they came for. Looked at again on
  // going to another timeline, as what is known of it may be old by then.
  useEffect(() => {
    let cancelled = false
    getInstance()
      .then((instance) => !cancelled && setInstance(instance))
      .catch(() => !cancelled && setFailed(true))
    return () => {
      cancelled = true
    }
  }, [pathname])
  // The feed being read has its tab whatever the instance has said, so a
  // page never lacks the tab that names it; the server decides what it shows.
  const access = liveFeedsFor(token, getMeAccount())
  // Without posts, a visitor's local timeline is the About page (`Home`),
  // which is no tab.
  const local = (token || localFeedHasPosts()) && (access.local || pathname === '/local')
  const federated = access.federated || pathname === '/public'
  const unknown = !instance && !failed && !liveFeedAccessOfPage()
  const tabs: ({ to: string; label: string } | null)[] = [
    ...(token ? [{ to: '/', label: t({ id: 'account.following', defaultMessage: 'Following' }) }] : []),
    ...(local ? [{ to: !token && landingPage() === 'local_feed' && pathname !== '/local' ? '/' : '/local', label: siteName() }] : unknown && (token || !federated) ? [null] : []),
    ...(federated ? [{ to: '/public', label: t({ id: 'eunha.navigation.elsewhere', defaultMessage: 'Elsewhere' }) }] : unknown && token ? [null] : []),
  ]
  return tabs
}

export const useTimelines = () => useTimelineTabs().filter((tab) => tab !== null)

/**
 * A tab's name, for the tabs a finger swipes between: drawn as the current
 * tab's (`on`) and as another's (`off`), one over the other, so that a finger
 * on its way from one tab to the next can light the one as the other goes out
 * (`drawBar`). The page is the other tab's only once the finger has let go and
 * the row has come to rest, which is late to say so. It has the room of the wider
 * of the two, so that the row stays as it is.
 */
export function TabName({ label, current, on, off, className }: {
  label: string
  current: boolean
  on?: string
  off?: string
  className?: string
}) {
  return (
    <span className="grid min-w-0 justify-items-center text-center">
      <span data-slot="tab-off" className={cn('max-w-full min-w-0 [grid-area:1/1]', off, className, current && 'opacity-0')}>{label}</span>
      {/* Not text of its own, which would be read out, found and copied twice. */}
      <span
        aria-hidden
        data-slot="tab-on"
        data-label={label}
        className={cn('text-foreground max-w-full min-w-0 [grid-area:1/1] before:content-[attr(data-label)]', on, className, !current && 'opacity-0')}
      />
    </span>
  )
}

/**
 * Following, the site's own feed and Elsewhere as one row of tabs, each with
 * as much of the column, whatever its name, for the middle one to be in the
 * middle, and the current one in bold over a bar. It stands in for the
 * timeline's heading: the tab says which feed this is. Signed out, "/" is
 * the local timeline unless the administrator chose another landing page, so
 * its tab owns that path, except at `/local`, which it then names; a feed the
 * reader may not read has no tab. The row stays at the top as the page scrolls: on a phone it
 * rides in the sticky top bar (`TopBar`'s `tabs`), and a finger going sideways
 * across the feed brings in the one beside it (`TimelinePager`). Each timeline is
 * taken up where it was left (`resumeState`), and takes the place of the one
 * before it in the history: going back leaves the timelines, rather than going
 * over each one looked at. The tab already open fetches its timeline again, as
 * the navigation's row for the page already open does.
 *
 * `children`, what the timeline can do (Home's announcements), go at the end.
 */
export function TimelineTabs({ children }: { children?: ReactNode }) {
  useRefreshEdge()
  const { pathname, key } = useLocation()
  useLayoutEffect(() => noteVisit(pathname, key), [pathname, key])
  const slots = useTimelineTabs()
  const tabs = slots.filter((tab) => tab !== null)
  const reclick = useReclickRefresh()
  const nav = useSwitchMotion(tabs.map((tab) => tab.to), pathname)
  return (
    <nav
      ref={nav}
      aria-label={t({ id: 'eunha.timeline_tabs.label', defaultMessage: 'Timelines' })}
      data-slot="timeline-tabs"
      className="timeline-tabs frame-bleed relative flex items-stretch gap-1 border-b px-3"
    >
      {/* As much room as `children` take, where there is any, for the tabs to stay in the middle. */}
      {children && <div aria-hidden className="min-w-0 shrink basis-6" />}
      {slots.map((tab, i) => tab === null ? (
        <div key={i} aria-hidden className="flex h-12 flex-1 items-center justify-center px-3">
          <Skeleton className="h-3 w-14" />
        </div>
      ) : (
        <NavLink
          key={tab.to}
          to={tab.to}
          state={tab.to === pathname ? undefined : resumeState(tab.to)}
          onClick={reclick(tab.to)}
          replace
          end
          className="text-muted-foreground hover:text-foreground relative flex h-12 min-w-fit flex-1 items-center justify-center text-[0.95rem] no-underline"
        >
          {({ isActive }) => (
            // The bar is the name's width and 12px either side of it. A long name
            // takes some of the others' room, and is cut short before it takes all,
            // or that of `children`.
            <span data-slot="timeline-label" className={cn('relative flex h-full min-w-0 items-center px-3 md:max-w-80', children ? 'max-w-[calc(100vw-17rem)]' : 'max-w-[calc(100vw-15rem)]')}>
              <TabName label={tab.label} current={isActive} on="font-bold" off="font-medium" className="truncate" />
              {isActive && (
                <span aria-hidden data-slot="timeline-indicator" className="bg-primary absolute inset-x-0 bottom-0 z-10 h-1" />
              )}
            </span>
          )}
        </NavLink>
      ))}
      {children && <div className="-mr-1 flex shrink-0 items-center">{children}</div>}
      <RefreshBar at="edge" />
    </nav>
  )
}

// The timeline (or profile tab, `ProfileTabs`) last shown and where its bar
// was, measured from the row's left. Each timeline is a page with a row of its own, so what carries from
// one to the next is kept here. Null once the reader has gone elsewhere:
// coming back from another page is no switch.
let last: { path: string; left: number; width: number } | null = null
let forget = 0
// The timeline a finger has just brought in, bar and all (`TimelinePager`):
// it is where it should be, and has nothing left to do.
let brought: string | null = null
export const arriveByFinger = (path: string) => {
  brought = path
}

const SWITCH = { duration: 260, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }

/**
 * Going from one timeline to another, the bar glides from the old name to the
 * new one, and the feed comes in from the side its tab is on.
 */
export function useSwitchMotion(paths: string[], pathname: string) {
  const ref = useRef<HTMLElement>(null)
  // On every render: the row's names can come and go under the same path.
  useLayoutEffect(() => {
    const nav = ref.current
    const bar = nav?.querySelector<HTMLElement>('[data-slot="timeline-indicator"]')
    if (!nav || !bar) return
    window.clearTimeout(forget)
    const box = bar.getBoundingClientRect()
    const from = brought === pathname ? null : last
    if (brought === pathname) brought = null
    // Read back through any glide under way, which moves the box.
    if (from?.path === pathname && bar.getAnimations().length > 0) return
    const left = box.left - nav.getBoundingClientRect().left
    last = { path: pathname, left, width: box.width }
    if (!from || from.path === pathname || motionReduced()) return
    const before = paths.indexOf(from.path)
    if (before < 0) return
    bar.animate(
      [
        { transform: `translateX(${from.left - left}px)`, width: `${from.width}px` },
        { transform: 'none', width: `${box.width}px` },
      ],
      SWITCH,
    )
    const frame = nav.closest<HTMLElement>('.page-frame')
    const feed = frame?.querySelector('.timeline-pager, .timeline-scroller')
    if (!frame || !feed) return
    const side = paths.indexOf(pathname) > before ? 1 : -1
    // Clipped at the column, so that coming in from the right does not make
    // the page wider. `clip`, unlike `hidden`, leaves the top bar sticky.
    frame.style.overflowX = 'clip'
    const slide = feed.animate(
      [{ transform: `translateX(${side * 35}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }],
      SWITCH,
    )
    const done = () => {
      frame.style.overflowX = ''
    }
    slide.onfinish = done
    slide.oncancel = done
  })
  useLayoutEffect(
    () => () => {
      // The next timeline's row, if that is where this went, is drawn in the
      // same commit and has read `last` by then.
      window.clearTimeout(forget)
      forget = window.setTimeout(() => {
        last = null
      })
    },
    [],
  )
  return ref
}
