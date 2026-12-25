import { EmptyNote, SignInNote } from '@/components/page-notes.tsx'
import { PageHeader } from '@/components/page-header.tsx'
import type { mastodon } from '../masto.ts'
import { getFavourites } from '../api.ts'
import { getToken } from '../auth.ts'
import { useInfinitePaginator } from '../hooks/use-infinite-paginator.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { useTurnedOn } from '@/lib/motion.ts'
import { FeedSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

// The posts the member has liked, which X has as a tab on their own profile.
// The address is Mastodon's.
export default function Favourites() {
  const token = getToken()

  // Likes are ordered by when they were given, not by post age, and the
  // server's `Link` cursors are favourite ids rather than status ids — so this
  // walks the paginator instead of paging by the last status's id.
  const feed = useInfinitePaginator<mastodon.v1.Status>(
    () => getFavourites(token ?? ''),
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
          {t({ id: 'eunha.likes.sign_in', defaultMessage: 'Sign in to see the posts you have liked.' })}
        </SignInNote>
      </div>
    )
  }

  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={t({ id: 'eunha.likes.title', defaultMessage: 'Likes' })} />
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
            {t({ id: 'eunha.likes.empty', defaultMessage: 'No likes yet. The heart on a post adds it here.' })}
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
