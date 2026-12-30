import { useCallback, useRef } from 'react'
import { useLocation } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { getSavedPosts } from '../api.ts'
import { getToken } from '../auth.ts'
import { useInfiniteFeed } from '../hooks/use-infinite-feed.ts'
import { EmptyNote, FeedError, SignInNote } from '@/components/page-notes.tsx'
import { HeadingTabs } from '@/components/heading-tabs.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { PageBody, PageHeader } from '@/components/page-header.tsx'
import { tabsFloor } from '@/components/profile-tabs.tsx'
import { FeedSkeleton } from '@/components/skeletons.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { TimelinePager } from '@/components/timeline-pager.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { isIos } from '@/lib/install.ts'
import { useTurnedOn } from '@/lib/motion.ts'
import { loadFirstPictures } from '@/lib/post-pictures.ts'
import { t } from '@/i18n.tsx'

// The tabs' paths, which are Mastodon's for its two pages.
const BOOKMARKS = '/bookmarks'
const LIKES = '/favourites'
const PATHS = [BOOKMARKS, LIKES]

function SavedFeed({ likes }: { likes: boolean }) {
  const token = getToken()
  const kind = likes ? 'favourites' : 'bookmarks'
  const feed = useInfiniteFeed<mastodon.v1.Status>(
    (maxId) => (token ? getSavedPosts(kind, token, maxId) : Promise.resolve([])),
    [kind, token],
    'saved',
    undefined,
    loadFirstPictures,
  )
  const statuses = feed.items
  // The first page takes its placeholder's place with a fade.
  const settle = useTurnedOn(statuses !== null) > 0

  if (!token) {
    return (
      <SignInNote>
        {likes
          ? t({ id: 'eunha.likes.sign_in', defaultMessage: 'Sign in to see the posts you have liked.' })
          : t({ id: 'eunha.bookmarks.sign_in_to_see_the_posts', defaultMessage: 'Sign in to see the posts you have bookmarked.' })}
      </SignInNote>
    )
  }

  return (
    <>
      {likes && (
        <p className="text-muted-foreground px-4 py-2 text-xs">
          {t({ id: 'eunha.likes.who_sees', defaultMessage: 'Only you can see this list, but anyone who can see a post can see that you liked it. What you like while your posts are protected is seen only by your followers.' })}
        </p>
      )}
      {feed.error && <FeedError onRetry={feed.reload}>{feed.error}</FeedError>}
      {statuses === null && !feed.error && (
        <FeedSkeleton />
      )}
      {!!statuses?.length && (
        <TimelineStack className={settle ? 'motion-settle' : undefined}>
          {statuses.map((s) => (
            <StatusCard
              key={s.id}
              status={s.reblog ?? s}
              token={token}
              boostedBy={s.reblog ? s.account : undefined}
            />
          ))}
        </TimelineStack>
      )}
      {statuses?.length === 0 && (
        <EmptyNote>
          {likes
            ? t({ id: 'eunha.likes.empty', defaultMessage: 'No likes yet. The heart on a post adds it here.' })
            : t({ id: 'eunha.bookmarks.nothing_bookmarked_yet_the_bookmark_button', defaultMessage: 'Nothing bookmarked yet. The bookmark button on a post saves it here.' })}
        </EmptyNote>
      )}
      <InfiniteScroll
        onLoadMore={feed.loadMore}
        loading={feed.loadingMore}
        done={feed.done}
        hasItems={!!statuses?.length}
      />
    </>
  )
}

const drawFeed = (path: string) => <SavedFeed likes={path === LIKES} />

// The posts the member has bookmarked and those they have liked, a tab each
// (`saved-page`). One page for both, so that on iPhone and iPad the row they
// are swiped along stays the same element as the page goes from one to the
// other (`Home`).
export default function Saved() {
  const token = getToken()
  const { pathname } = useLocation()
  const mark = useRef<HTMLDivElement>(null)
  const floor = useCallback(() => tabsFloor(mark.current), [])
  const title = t({ id: 'eunha.saved.title', defaultMessage: 'Saved' })
  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={title} phoneBack="/" rule={!token} />
      {token ? (
        <>
          <HeadingTabs
            mark={mark}
            label={title}
            tabs={[
              { to: BOOKMARKS, label: t({ id: 'column.bookmarks', defaultMessage: 'Bookmarks' }) },
              { to: LIKES, label: t({ id: 'eunha.likes.title', defaultMessage: 'Likes' }) },
            ]}
          />
          {/* Keyed, so that neither shows the other's while it loads. The row
              on iPhone and iPad does so itself. */}
          <TimelinePager key={isIos() ? 'row' : pathname} paths={PATHS} draw={drawFeed} floor={floor}>
            {drawFeed(pathname)}
          </TimelinePager>
        </>
      ) : (
        <PageBody>{drawFeed(pathname)}</PageBody>
      )}
    </div>
  )
}
