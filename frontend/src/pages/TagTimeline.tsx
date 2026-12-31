import { useCallback, useRef } from 'react'
import { useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { TrendingUp } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { getTagTimeline } from '../api.ts'
import { getToken } from '../auth.ts'
import { can } from '../admin-api.ts'
import { useMyPermissions } from '../hooks/use-my-permissions.ts'
import { usePromotion } from '../hooks/use-promotion.ts'
import { trendsSettingOn } from '@/lib/server-meta.ts'
import { noteTagDecision } from '@/lib/trend-review.ts'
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

// Makes the hashtag trend, however few people use it, or leaves it to its own
// score again. Only for a moderator with `manage_taxonomies`.
function TagTrendButton({ name, token }: { name: string; token: string }) {
  const may = can(useMyPermissions(token).permissions, 'manage_taxonomies') && trendsSettingOn()
  const { promoted, busy, set } = usePromotion('tags', may ? name : undefined, token)
  if (promoted === undefined) return null
  const label = promoted
    ? t({ id: 'eunha.promotion.stop_trending', defaultMessage: 'Stop trending' })
    : t({ id: 'eunha.promotion.make_trend', defaultMessage: 'Make it trend' })
  const toggle = async () => {
    const now = await set(!promoted)
    if (!now) return
    if (now.promoted && now.id) noteTagDecision(now.id, true)
    toast.success(
      now.promoted
        ? t({ id: 'eunha.promotion.tag_trends', defaultMessage: '#{name} is trending now, ahead of other hashtags.' }, { name })
        : t({ id: 'eunha.promotion.tag_left_to_itself', defaultMessage: '#{name} trends only if enough people use it now.' }, { name }),
    )
  }
  return (
    <Button size="sm" variant="outline" disabled={busy} onClick={() => void toggle()} title={label}>
      <TrendingUp aria-hidden />
      {/* A phone's header has room for the icon alone beside a long hashtag. */}
      <span className="max-sm:sr-only">{label}</span>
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
      <PageHeader title={`#${name}`} phoneBack="/explore/tags">
        {token && name && <TagTrendButton key={`trend:${name}`} name={name} token={token} />}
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
              <div key={s.id} data-row={s.id}>
                <StatusCard
                  status={s.reblog ?? s}
                  token={token ?? ''}
                  filterContext="public"
                  boostedBy={s.reblog ? s.account : undefined}
                />
              </div>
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
