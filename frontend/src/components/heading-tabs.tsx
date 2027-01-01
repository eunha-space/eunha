// The timelines of a page that has a heading over their tabs.
import { useLayoutEffect, type MouseEvent, type RefObject } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'

import { tabsFloor } from '@/components/profile-tabs.tsx'
import { PullRoom } from '@/components/pull-to-refresh.tsx'
import { RefreshBar } from '@/components/refresh-bar.tsx'
import { TabName, useSwitchMotion } from '@/components/timeline-tabs.tsx'
import { refreshPage, useRefreshEdge } from '@/lib/refresh.ts'
import { noteVisit, takeUp, type Arrival } from '@/lib/resume.ts'
import { cn } from '@/lib/utils.ts'

/**
 * The tabs under a `PageHeader rule={false}`, each a timeline at a path of its
 * own: All and Mentions, Bookmarks and Likes, Followers and Following. They go from one to the other as
 * the home timelines' do (`TimelineTabs`): each is taken up where it was left,
 * in the place of the one before it in the history, and on a phone a finger
 * brings in the one beside it (`TimelinePager`). The one already open is
 * fetched again. The row stays at the top as the page scrolls. `mark` is set
 * to what is right above it, for `tabsFloor`. `at` is `Timelines`' own.
 */
export function HeadingTabs({
  label,
  tabs,
  mark,
  at,
  waiting = false,
}: {
  label: string
  tabs: { to: string; label: string }[]
  mark: RefObject<HTMLDivElement | null>
  at?: string
  /** Which tab comes first is yet to be known: the row has its room alone. */
  waiting?: boolean
}) {
  useRefreshEdge()
  const { pathname, key } = useLocation()
  const navigate = useNavigate()
  const here = at ?? pathname
  useLayoutEffect(() => noteVisit(here, key), [here, key])
  const nav = useSwitchMotion(tabs.map((tab) => tab.to), here)
  const go = (event: MouseEvent, to: string) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    const floor = tabsFloor(mark.current)
    if (to === here) refreshPage(floor)
    else navigate(to, { replace: true, state: takeUp(to, floor) satisfies Arrival })
  }
  return (
    <>
      <div ref={mark} />
      <nav
        ref={nav}
        data-slot="timeline-tabs"
        aria-label={label}
        className="heading-tabs frame-bleed flex gap-1 border-b px-3"
      >
        {tabs.map((tab) => (
          <Link
            key={tab.to}
            to={tab.to}
            replace
            onClick={(event) => go(event, tab.to)}
            aria-current={tab.to === here ? 'page' : undefined}
            className={cn('text-muted-foreground hover:text-foreground flex flex-1 justify-center text-sm font-medium whitespace-nowrap no-underline', waiting && 'invisible')}
          >
            <span data-slot="timeline-label" className="relative -mb-px block px-3 pt-2.5 pb-3">
              <TabName label={tab.label} current={tab.to === here} />
              {tab.to === here && (
                <span aria-hidden data-slot="timeline-indicator" className="bg-primary absolute inset-x-0 bottom-0 h-0.5" />
              )}
            </span>
          </Link>
        ))}
        <RefreshBar at="edge" />
      </nav>
      <PullRoom />
    </>
  )
}
