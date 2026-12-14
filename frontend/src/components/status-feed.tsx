import { useCallback, useMemo, useRef } from 'react'
import { Link } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { getHomeTimeline, getPublicTimeline } from '../api.ts'
import { useInfiniteFeed } from '../hooks/use-infinite-feed.ts'
import { useStatusStreaming } from '../hooks/use-status-streaming.ts'
import { gatherThreads, THREAD_PREVIEW, threadHasMore, withoutMessages } from '../lib/statuses.ts'
import { StatusCard } from '@/components/status-card.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { FeedSkeleton } from '@/components/skeletons.tsx'
import { useArrivedIds, useTurnedOn } from '@/lib/motion.ts'
import { t } from '@/i18n.tsx'

export type TimelineKind = 'home' | 'local' | 'public'

const EMPTY: Record<TimelineKind, string> = {
  get home() { return t({ id: 'eunha.status_feed.your_home_timeline_is_empty', defaultMessage: 'Your home timeline is empty.' }) },
  get local() { return t({ id: 'eunha.status_feed.nothing_here_yet', defaultMessage: 'Nothing here yet.' }) },
  get public() { return t({ id: 'eunha.status_feed.nothing_here_yet', defaultMessage: 'Nothing here yet.' }) },
}

/**
 * One timeline's worth of statuses, with its own pagination and stream.
 *
 * Extracted so a page and a pane render the same feed rather than two copies
 * that drift — the advanced layout shows three of these at once, and a fix to
 * one of them should be a fix to all.
 */
export function StatusFeed({
  kind,
  token,
  onReply,
}: {
  kind: TimelineKind
  token: string | null
  onReply?: (status: mastodon.v1.Status, prepend: (s: mastodon.v1.Status) => void) => void
}) {
  const feed = useInfiniteFeed<mastodon.v1.Status>(
    (maxId) =>
      kind === 'home'
        ? token
          ? getHomeTimeline(token, maxId)
          : Promise.resolve([])
        : getPublicTimeline(kind === 'local', token ?? undefined, maxId),
    [kind, token],
    `timeline:${kind}`,
  )

  const subscribe = useCallback(
    (client: mastodon.streaming.Client) =>
      kind === 'home'
        ? client.user.subscribe()
        : kind === 'local'
          ? client.public.local.subscribe()
          : client.public.subscribe(),
    [kind],
  )

  useStatusStreaming({
    enabled: kind !== 'home' || !!token,
    token: token ?? undefined,
    subscribe,
    feed,
    bogusQuotePolicy: kind !== 'home',
  })

  // Messages are kept out of the home timeline; the public ones never carry
  // them, so the filter is harmless there and applied uniformly.
  const statuses = withoutMessages(feed.items)
  // Posts that come in at the top while the reader is there settle into
  // place; the first page takes its placeholder's place with a fade.
  const top = useRef<HTMLDivElement>(null)
  const ids = useMemo(() => withoutMessages(feed.items)?.map((s) => s.id) ?? null, [feed.items])
  const arrived = useArrivedIds(ids, top)
  const settle = useTurnedOn(statuses !== null) > 0
  const card = (s: mastodon.v1.Status, threadLine = false) => (
    <StatusCard
      key={s.id}
      status={s.reblog ?? s}
      token={token ?? ''}
      filterContext={kind === 'home' ? 'home' : 'public'}
      boostedBy={s.reblog ? s.account : undefined}
      onReply={onReply ? (status) => onReply(status, feed.prepend) : undefined}
      threadLine={threadLine}
    />
  )

  return (
    <>
      {feed.error && <p className="text-destructive text-sm">{feed.error}</p>}
      {statuses === null && !feed.error && (
        <FeedSkeleton />
      )}
      {!!statuses?.length && (
        <TimelineStack ref={top} className={settle ? 'motion-settle' : undefined}>
          {(kind === 'home'
            ? gatherThreads(statuses)
            : statuses.map((status) => ({ kind: 'status' as const, status }))
          ).map((row) =>
            row.kind === 'status' ? (
              <div key={row.status.id} className={arrived.has(row.status.id) ? 'motion-arrive' : undefined}>
                {card(row.status)}
              </div>
            ) : (
              // A thread of one author's own, X's way: its first few posts,
              // joined by a line between their avatars, then the way to the
              // rest, where there is a rest.
              <div
                key={`thread-${row.posts[0].id}`}
                className={row.posts.some((p) => arrived.has(p.id)) ? 'motion-arrive' : undefined}
              >
                {row.posts
                  .slice(0, THREAD_PREVIEW)
                  .map((p, i, shown) => card(p, i < shown.length - 1))}
                {threadHasMore(row.posts) && (
                  <Link
                    to={`/@${row.posts[0].account.acct}/${row.posts[0].id}`}
                    // Indented past the avatars, under the posts' text.
                    className="text-primary block pr-3 pb-3 pl-16 text-sm hover:underline sm:pl-[68px]"
                  >
                    {row.posts.length > THREAD_PREVIEW
                      ? t(
                          {
                            id: 'eunha.status_feed.show_more_of_thread',
                            defaultMessage:
                              'Show {count, plural, one {# more post} other {# more posts}} in this thread',
                          },
                          { count: row.posts.length - THREAD_PREVIEW },
                        )
                      : t({ id: 'eunha.status_feed.show_this_thread', defaultMessage: 'Show this thread' })}
                  </Link>
                )}
              </div>
            ),
          )}
        </TimelineStack>
      )}
      {statuses?.length === 0 && (
        <p className="text-muted-foreground text-sm">{EMPTY[kind]}</p>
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
