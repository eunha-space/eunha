import { useCallback, useRef } from 'react'
import { useParams } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { getTagTimeline } from '../api.ts'
import { getToken } from '../auth.ts'
import { useInfiniteFeed } from '../hooks/use-infinite-feed.ts'
import { useStatusStreaming } from '../hooks/use-status-streaming.ts'
import { EmptyNote, FeedError } from '@/components/page-notes.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { PageHeader } from '@/components/page-header.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { NewPostsButton } from '@/components/new-posts-button.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'

import { Button } from '@/components/ui/button.tsx'
import { useTagFollow } from '../hooks/use-tag-follow.ts'
import { FeedSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

function TagFollowButton({ name, token }: { name: string; token: string }) {
  const { following, known, disabled, toggle } = useTagFollow(name, token)
  return (
    <Button size="sm" variant="outline" disabled={disabled} onClick={toggle} className={known ? undefined : 'invisible'}>
      {following ? t({ id: 'account.unfollow', defaultMessage: 'Unfollow' }) : t({ id: 'account.follow', defaultMessage: 'Follow' })}
    </Button>
  )
}

export default function TagTimeline() {
  const { name = '' } = useParams()
  const token = getToken()

  const feed = useInfiniteFeed<mastodon.v1.Status>(
    (maxId) => getTagTimeline(name, token ?? undefined, maxId),
    [name, token],
    'timeline:tag',
  )
  const subscribeTag = useCallback(
    (client: mastodon.streaming.Client) => client.hashtag.subscribe({ tag: name }),
    [name],
  )

  const top = useRef<HTMLDivElement>(null)
  const fresh = useStatusStreaming({
    enabled: !!name,
    token: token ?? undefined,
    subscribe: subscribeTag,
    feed,
    top,
    bogusQuotePolicy: true,
  })
  const statuses = feed.items

  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={`#${name}`}>
        {token && name && <TagFollowButton key={name} name={name} token={token} />}
      </PageHeader>
      {feed.error && <FeedError onRetry={feed.reload}>{feed.error}</FeedError>}
      <div className="space-y-2">
        <NewPostsButton fresh={fresh} />
        {statuses === null && !feed.error && (
          <FeedSkeleton />
        )}
        {!!statuses?.length && (
          <TimelineStack ref={top}>
            {statuses.map((s) => (
              <StatusCard
                key={s.id}
                status={s.reblog ?? s}
                token={token ?? ''}
                filterContext="public"
                boostedBy={s.reblog ? s.account : undefined}
              />
            ))}
          </TimelineStack>
        )}
        {statuses?.length === 0 && (
          <EmptyNote>{t({ id: 'eunha.tag_timeline.no_posts_yet', defaultMessage: 'No posts yet.' })}</EmptyNote>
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
