import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { getHomeTimeline, getPublicTimeline } from '../api.ts'
import { useInfiniteFeed } from '../hooks/use-infinite-feed.ts'
import { useStatusStreaming } from '../hooks/use-status-streaming.ts'
import { gatherThreads, THREAD_PREVIEW, threadHasMore, withoutMessages, type TimelineRow } from '../lib/statuses.ts'
import { useOwnPosts, withOwnPosts } from '../lib/own-posts.ts'
import { fetchAbove, postsAbove, rowLead, withoutRepeats } from '../lib/posts-above.ts'
import { EmptyNote, FeedError } from '@/components/page-notes.tsx'
import { lastHome } from '@/lib/last-home.ts'
import { StatusCard } from '@/components/status-card.tsx'
import { NewPostsButton } from '@/components/new-posts-button.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { FeedSkeleton } from '@/components/skeletons.tsx'
import { HomeSuggestions, HomeWelcome, LocalAfterHome, useGoesOnLocally } from '@/components/home-welcome.tsx'
import { NewHere } from '@/components/new-here.tsx'
import { AdSlot, adSlotAfter, useTimelineAds } from '@/components/ad-card.tsx'
import { useRightSidebar } from '@/components/right-sidebar.tsx'
import { scrollerOf } from '@/lib/glide.ts'
import { PeekContext } from '@/lib/resume.ts'
import { useArrivedIds, useTurnedOn } from '@/lib/motion.ts'
import { useReadingPreferences } from '@/reading-preferences.ts'
import { t } from '@/i18n.tsx'

// A new member's suggestions come after this many posts of their timeline.
const SUGGESTIONS_AFTER = 3

export type TimelineKind = 'home' | 'local' | 'public'

const EMPTY: Record<TimelineKind, string> = {
  get home() { return t({ id: 'eunha.status_feed.your_home_timeline_is_empty', defaultMessage: 'Your home timeline is empty.' }) },
  get local() { return t({ id: 'eunha.status_feed.nothing_here_yet', defaultMessage: 'Nothing here yet.' }) },
  get public() { return t({ id: 'eunha.status_feed.nothing_here_yet', defaultMessage: 'Nothing here yet.' }) },
}

// Where the reader is in a timeline, to be put back there once a post has gone
// in above. Only for Safari: other browsers keep the page still themselves
// (scroll anchoring). `null` at the top, where the post is to be seen.
function placeIn(list: HTMLElement | null) {
  if (!list || CSS.supports('overflow-anchor', 'auto')) return null
  const edge = scrollerOf(list)?.getBoundingClientRect().top ?? 0
  if (list.getBoundingClientRect().top - edge >= -40) return null
  const row = [...list.children].find((child) => child.getBoundingClientRect().bottom > edge)
  return row ? { row, y: row.getBoundingClientRect().top } : null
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
  empty,
  sidebar,
  newHere = true,
  after,
  heading,
}: {
  kind: TimelineKind
  token: string | null
  /** Drawn in place of the line saying there is nothing. */
  empty?: ReactNode
  /** Whether the right sidebar has the sidebar's ads; by the window's width
   *  unless said. */
  sidebar?: boolean
  /** Whether a member's local timeline introduces who has just joined. */
  newHere?: boolean
  /** For a timeline that goes on where another ends: the ids of the posts
   *  that one shows, left out here. It takes in no new posts by itself, as
   *  they would go in further down the page than its top. */
  after?: ReadonlySet<string>
  /** Drawn above the posts, and not without them. */
  heading?: ReactNode
}) {
  const feed = useInfiniteFeed<mastodon.v1.Status>(
    (maxId) =>
      kind === 'home'
        ? token
          ? getHomeTimeline(token, maxId)
          : Promise.resolve([])
        : getPublicTimeline(kind === 'local' ? 'local' : 'remote', token ?? undefined, maxId),
    [kind, token],
    `timeline:${kind}`,
    kind === 'home' && token ? lastHome : undefined,
  )

  const subscribe = useCallback(
    (client: mastodon.streaming.Client) =>
      kind === 'home'
        ? client.user.subscribe()
        : kind === 'local'
          ? client.public.local.subscribe()
          : client.public.remote.subscribe(),
    [kind],
  )

  // Home draws a reply under the posts above it, so one that comes in by
  // itself waits for them: put in later, they would move what is under them.
  const prepare = useCallback(
    (status: mastodon.v1.Status) => (kind === 'home' && token ? fetchAbove(status, token) : null),
    [kind, token],
  )

  const peeking = useContext(PeekContext) !== null
  const top = useRef<HTMLDivElement>(null)
  const fresh = useStatusStreaming({
    // Brought in beside another, it may yet go back unread.
    enabled: !peeking && !after && (kind !== 'home' || !!token),
    token: token ?? undefined,
    subscribe,
    feed,
    top,
    bogusQuotePolicy: kind !== 'home',
    prepare,
  })

  // What the reader has just posted goes in as soon as it is made, wherever
  // they are in the timeline: it is what they will look for. Before the
  // browser paints, and after each load, which may be older than the post.
  const own = useOwnPosts(kind, token)
  const { items, mutate } = feed
  // Put back first, as the post goes in only with the next render.
  const place = useRef<{ row: Element; y: number } | null>(null)
  useLayoutEffect(() => {
    const was = place.current
    if (!was) return
    place.current = null
    if (!was.row.isConnected) return
    const moved = was.row.getBoundingClientRect().top - was.y
    if (moved) (scrollerOf(was.row) ?? window).scrollBy({ top: moved, behavior: 'instant' })
  }, [items])
  useLayoutEffect(() => {
    if (!items || withOwnPosts(items, own) === items) return
    place.current = placeIn(top.current)
    mutate((now) => withOwnPosts(now, own))
  }, [items, own, mutate])

  // Messages are kept out of the home timeline; the public ones never carry
  // them, so the filter is harmless there and applied uniformly.
  const statuses = useMemo(() => {
    const posts = withoutMessages(feed.items)
    return after && posts ? posts.filter((s) => !after.has((s.reblog ?? s).id)) : posts
  }, [feed.items, after])
  // Posts that come in at the top while the reader is there settle into
  // place; the first page takes its placeholder's place with a fade.
  const ids = useMemo(() => statuses?.map((s) => s.id) ?? null, [statuses])
  const arrived = useArrivedIds(ids, top)
  const settle = useTurnedOn(statuses !== null) > 0
  const rows = useMemo<TimelineRow[] | null>(
    () =>
      statuses &&
      (kind === 'home'
        ? gatherThreads(statuses)
        : statuses.map((status) => ({ kind: 'status' as const, status }))),
    [kind, statuses],
  )
  // Home shows a reply under the conversation's first post and the post it
  // answers, as X does; the other timelines show posts alone.
  const above = useMemo(() => postsAbove(kind === 'home' && rows ? rows : []), [kind, rows])
  const { groupBoosts } = useReadingPreferences()
  // The server's timeline ads, between the posts where its staff set them to go.
  const wide = useRightSidebar()
  const besideSidebar = sidebar ?? wide
  const ads = useTimelineAds(kind, token, besideSidebar)
  const drawn = useMemo(() => rows && withoutRepeats(rows, above, groupBoosts), [rows, above, groupBoosts])
  // The feed's own copy of a post is the one streamed edits reach, so it is
  // drawn above a reply too, now that its own row may be left out.
  const held = useMemo(() => new Map(statuses?.map((s) => [s.id, s])), [statuses])
  // Where the home timeline of someone who follows few people ends, the local
  // one goes on. While the timeline is loaded again it stays, as long as the
  // same post is the last, rather than go and come back.
  const goesOn = useGoesOnLocally(kind === 'home' ? token : null)
  const last = statuses?.at(-1)?.id
  const [endedAt, setEndedAt] = useState<string>()
  if (feed.done && last !== endedAt) setEndedAt(last)
  const continued = goesOn && !!last && (feed.done || last === endedAt)
  const shown = useMemo(
    () =>
      new Set([
        ...(statuses ?? []).map((s) => (s.reblog ?? s).id),
        ...[...above.values()].flatMap(({ posts }) => posts.map((s) => s.id)),
      ]),
    [statuses, above],
  )
  const card = (s: mastodon.v1.Status, threadLine: boolean | 'gap' = false) => (
    <StatusCard
      key={s.id}
      status={s.reblog ?? s}
      token={token ?? ''}
      filterContext={kind === 'home' ? 'home' : 'public'}
      boostedBy={s.reblog ? s.account : undefined}
      threadLine={threadLine}
    />
  )

  const drawRow = (row: NonNullable<typeof drawn>[number]) => {
    const posts = row.kind === 'thread' ? row.posts : [row.status]
    const lead = rowLead(row)
    const before = lead && above.get(lead.id)
    const chain = before ? [...before.posts.map((p) => held.get(p.id) ?? p), ...posts] : posts
    const skipped = before?.skipped.length ?? 0
    const own = chain.every((p) => p.account.id === chain[0].account.id)
    const key = row.kind === 'thread' ? `thread-${posts[0].id}` : posts[0].id
    const className = posts.some((p) => arrived.has(p.id)) ? 'motion-arrive' : undefined
    if (chain.length === 1) {
      return (
        <div key={key} className={className}>
          {card(chain[0])}
        </div>
      )
    }
    const root = chain[0]
    const rootPath = `/@${root.account.acct}/${root.id}`
    // A long one, X's way: its first post, the way to the rest, the
    // post the newest answers, and the newest, which brought it here.
    if (skipped > 0 || chain.length > THREAD_PREVIEW) {
      const hidden = skipped + chain.length - THREAD_PREVIEW
      const newest = chain.at(-1)!
      // A conversation's first post may have many other replies, so
      // the newest post's page is where the ones left out here are.
      const rest = own ? rootPath : `/@${newest.account.acct}/${newest.id}`
      return (
        <div key={key} className={className}>
          {card(root, 'gap')}
          <ThreadGap to={rest} count={hidden} />
          {card(chain.at(-2)!, true)}
          {card(newest)}
        </div>
      )
    }
    // A short one whole, joined by a line between their avatars; then
    // the way to the thread's replies by others, where it has some.
    return (
      <div key={key} className={className}>
        {chain.map((p, i) => card(p, i < chain.length - 1))}
        {own && threadHasMore(chain) && (
          <Link
            to={rootPath}
            // Indented past the avatars, under the posts' text, and
            // pulled up into the last post's bottom padding so it
            // reads as part of the thread above, not a row of its own.
            className="text-primary -mt-1.5 block pr-3 pb-3 pl-16 text-sm hover:underline sm:pl-[68px]"
          >
            {t({ id: 'eunha.status_feed.show_this_thread', defaultMessage: 'Show this thread' })}
          </Link>
        )}
      </div>
    )
  }

  return (
    <>
      <NewPostsButton fresh={fresh} />
      {/* The column has no padding under the timelines' tabs, since each post
          carries its own; a line of text in the posts' place does too. */}
      {statuses?.length !== 0 && heading}
      {feed.error && <FeedError onRetry={feed.reload}>{feed.error}</FeedError>}
      {statuses === null && !feed.error && (
        <FeedSkeleton />
      )}
      {!!statuses?.length && (
        <TimelineStack ref={top} className={settle ? 'motion-settle' : undefined}>
          {drawn!.flatMap((row, i) => {
            const post = drawRow(row)
            const out = [post]
            if (token && i === Math.min(SUGGESTIONS_AFTER, drawn!.length) - 1) {
              if (kind === 'home') out.push(<HomeSuggestions key="suggestions" token={token} />)
              if (kind === 'local' && newHere) out.push(<NewHere key="new-here" token={token} />)
            }
            const slot = ads && adSlotAfter(i, ads.firstAfter, ads.every)
            const placed = slot != null ? ads?.queue[slot] : undefined
            // A sidebar ad that stood in here is the sidebar's once there is one.
            const elsewhere = besideSidebar && placed?.ad.placement === 'sidebar'
            if (placed && !elsewhere) out.push(<AdSlot key={`ad-${slot}-${placed.ad.id}`} placement="timeline" placed={placed} token={token} />)
            return out
          })}
        </TimelineStack>
      )}
      {/* All of a page may be above already, with more to come after it. */}
      {statuses?.length === 0 && (!after || feed.done) &&
        (empty !== undefined ? (
          empty
        ) : kind === 'home' && token ? (
          <HomeWelcome token={token} onShowPosts={feed.reload} />
        ) : (
          <EmptyNote>{EMPTY[kind]}</EmptyNote>
        ))}
      <InfiniteScroll
        onLoadMore={feed.loadMore}
        loading={feed.loadingMore}
        done={feed.done}
        hasItems={!!statuses?.length}
        continued={continued}
      />
      {continued && token && <LocalAfterHome token={token} shown={shown} />}
    </>
  )
}

// Where a thread's middle is left out: dots carry the line between the
// avatars on either side, and the count beside them leads to the thread.
function ThreadGap({ to, count }: { to: string; count: number }) {
  return (
    // Pulled up into the post above's bottom padding, so the row starts
    // right under its buttons. That post's line ends 4px into this row, so
    // the dots start 4px under it, as the next avatar starts 4px under a
    // line, and the link's text is centred on the dots.
    <div className="-mt-2 flex gap-3 px-3 sm:px-4">
      <div aria-hidden className="relative flex w-10 shrink-0 flex-col items-center gap-1 pt-2 pb-1">
        <span className="bg-border size-1 rounded-full" />
        <span className="bg-border size-1 rounded-full" />
        <span className="bg-border size-1 rounded-full" />
        <span data-thread-line="" className="bg-border absolute -bottom-2 left-1/2 h-2 w-0.5 -translate-x-1/2" />
      </div>
      <Link to={to} className="text-primary self-center pt-1 text-sm hover:underline">
        {t(
          {
            id: 'eunha.status_feed.show_more_of_thread',
            defaultMessage: 'Show {count, plural, one {# more post} other {# more posts}} in this thread',
          },
          { count },
        )}
      </Link>
    </div>
  )
}
