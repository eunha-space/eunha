import { Suspense } from 'react'
import { Navigate, useLocation } from 'react-router-dom'

import { getToken } from '../auth.ts'
import { hostDrawsSidebar } from '../lib/host.ts'
import { isAdvancedLayout } from '../lib/panes.ts'
import { useIsMobile } from '@/hooks/use-mobile.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { AdvancedFramePlaceholder } from '@/components/advanced-frame.tsx'
import { FeedSkeleton } from '@/components/skeletons.tsx'
import { StatusFeed, type TimelineKind } from '@/components/status-feed.tsx'
import { TimelinePager } from '@/components/timeline-pager.tsx'
import { TimelineTabs, useTimelines } from '@/components/timeline-tabs.tsx'
import { lazyPage } from '@/lib/lazy-page.ts'
import {
  AnnouncementsButton,
  AnnouncementsPanel,
  useAnnouncements,
} from '@/components/announcements.tsx'
import { useFederatedFeed } from '@/hooks/use-federated-feed.ts'
import { isIos } from '@/lib/install.ts'
import { LandingFeed } from '@/components/landing-feed.tsx'
import { landingPage } from '@/lib/server-meta.ts'
import Cover from './Cover.tsx'
import { t } from '@/i18n.tsx'

// The columns, which only a wide screen asked for them has.
const AdvancedLayout = lazyPage(() => import('@/components/advanced-layout.tsx').then((module) => module.AdvancedLayout))

// Signed out there is no home timeline, and what a visitor arrived to look at
// is the instance's own posts — so "/" is the local timeline unless the
// administrator chose another landing page, or visitors may not read it
// (`landingPage`). Explore and About have pages of their own to go to.
// `/local` shows a visitor the same as "/" does then (`LandingFeed`).
//
// One page for all the timelines, `/local` and `/public` too, so that on
// iPhone and iPad the row they are swiped along stays the same element as the
// page goes from one to another: a finger that comes down just then would find
// a new one not yet ready to scroll (`TimelineScroller`).
//
// A narrow screen overrides the preference rather than consulting it. The
// advanced layout is a row of 24rem panes that scrolls sideways, which on a
// phone is one column you cannot see the edges of and a second you have to
// swipe the first away to reach — so it is not a worse way to read a phone,
// it is not a way to read a phone. The setting is per browser, so a phone can
// already be left on the single column; this covers the two cases that are
// not a choice anyone made — a desktop browser dragged narrow, and the same
// browser profile syncing its localStorage to a phone.
export default function Home() {
  const isMobile = useIsMobile()
  const { pathname } = useLocation()
  const federated = useFederatedFeed()
  const kind = pathname === '/public' ? 'public' : pathname === '/local' || !getToken() ? 'local' : 'home'
  if (kind === 'public' && federated === 'away') return <Navigate to="/" replace />
  if (pathname === '/' && !getToken()) {
    const page = landingPage()
    if (page === 'trends') return <Navigate to="/explore/posts" replace />
    if (page === 'about') return <Navigate to="/about" replace />
    if (page === 'overview') return <Cover />
  }
  if (kind === 'home' && isAdvancedLayout() && !isMobile && !hostDrawsSidebar()) {
    return (
      <>
        <TopBar />
        <Suspense fallback={<AdvancedFramePlaceholder />}>
          <AdvancedLayout />
        </Suspense>
      </>
    )
  }
  return (
    <Timeline
      key={isIos() ? 'row' : kind === 'home' ? 'home' : 'public'}
      kind={kind}
      waiting={kind === 'public' && federated === 'wait'}
    />
  )
}

// A timeline as it is drawn beside another, on its way in.
const drawTimeline = (path: string) =>
  path !== '/public' && !getToken() ? (
    <LandingFeed />
  ) : (
    <StatusFeed kind={path === '/public' ? 'public' : path === '/local' ? 'local' : 'home'} token={getToken()} />
  )

function Timeline({ kind, waiting }: { kind: TimelineKind; waiting: boolean }) {
  const token = getToken()
  const { pathname } = useLocation()
  const home = kind === 'home'
  const paths = useTimelines().map((tab) => tab.to)
  const announcements = useAnnouncements(home ? token : null)

  return (
    <div className="page-frame">
      {/* The tabs name the feed: "Following", not "Home", since the
          navigation already says where you are and this names what the
          feed actually is. */}
      <TopBar
        tabs={
          <TimelineTabs>
            {home && announcements.items.length > 0 && (
              <AnnouncementsButton
                unread={announcements.unread}
                shown={announcements.shown}
                onToggle={announcements.toggle}
              />
            )}
          </TimelineTabs>
        }
      />
      {/* Keyed, so that going from one to the other does not draw the first
          one's posts for a frame. The row on iPhone and iPad does so itself. */}
      <TimelinePager key={isIos() ? 'row' : pathname} paths={paths} draw={drawTimeline} ahead={!!token}>
        {home ? (
          <>
            {/* In the pager, so that it goes with its timeline. */}
            {announcements.shown && token && (
              <AnnouncementsPanel
                items={announcements.items}
                token={token}
                update={announcements.update}
              />
            )}
            <section aria-label={t({ id: 'column.home', defaultMessage: 'Home' })} className="space-y-2">
              <StatusFeed kind="home" token={token} />
            </section>
          </>
        ) : waiting ? (
          // Until the instance says whether the feed is offered, the
          // federated feed is not asked for.
          <FeedSkeleton />
        ) : kind === 'local' && !token ? (
          <LandingFeed />
        ) : (
          <StatusFeed kind={kind} token={token} />
        )}
      </TimelinePager>
    </div>
  )
}
