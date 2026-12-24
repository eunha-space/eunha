import { EmptyNote, SignInNote } from '@/components/page-notes.tsx'
import { PageHeader } from '@/components/page-header.tsx'
import type { mastodon } from '../masto.ts'
import { getBookmarks } from '../api.ts'
import { getToken } from '../auth.ts'
import { useInfinitePaginator } from '../hooks/use-infinite-paginator.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { useTurnedOn } from '@/lib/motion.ts'
import { FeedSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

export default function Bookmarks() {
  const token = getToken()

  // Bookmarks are ordered by when they were saved, not by post age, and the
  // server's `Link` cursors are bookmark ids rather than status ids — so this
  // walks the paginator instead of paging by the last status's id.
  const feed = useInfinitePaginator<mastodon.v1.Status>(
    () => getBookmarks(token ?? ''),
    [token],
  )
  const statuses = feed.items
  // The first page takes its placeholder's place with a fade.
  const settle = useTurnedOn(statuses !== null) > 0

  if (!token) {
    return (
      <div className="page-frame">
        <TopBar />
        <SignInNote>
          {t({ id: 'eunha.bookmarks.sign_in_to_see_the_posts', defaultMessage: 'Sign in to see the posts you have bookmarked.' })}
        </SignInNote>
      </div>
    )
  }

  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={t({ id: 'column.bookmarks', defaultMessage: 'Bookmarks' })} />
      {feed.error && <p className="text-destructive text-sm">{feed.error}</p>}
      <div className="space-y-2">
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
            {t({ id: 'eunha.bookmarks.nothing_bookmarked_yet_the_bookmark_button', defaultMessage: 'Nothing bookmarked yet. The bookmark button on a post saves it here.' })}
          </EmptyNote>
        )}
        <InfiniteScroll
          onLoadMore={feed.loadMore}
          loading={feed.loadingMore}
          done={feed.done}
          hasItems={!!statuses?.length}
        />
      </div>
    </div>
  )
}
