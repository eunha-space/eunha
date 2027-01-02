import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { getHomeTimeline, getPublicTimeline } from '../api.ts'
import { useInfiniteFeed } from '../hooks/use-infinite-feed.ts'
import { useStatusStreaming } from '../hooks/use-status-streaming.ts'
import { gatherThreads, withoutMessages, type TimelineRow } from '../lib/statuses.ts'
import { idsOf, rowsOf, viewOf } from '../lib/timeline-view.ts'
import { runsOf, type UnreadPosts } from '../lib/unread-posts.ts'
import { useOwnPosts, withOwnPosts } from '../lib/own-posts.ts'
import { fetchAbove, postsAbove, rowLead, withoutRepeats } from '../lib/posts-above.ts'
import { EmptyNote, FeedError } from '@/components/page-notes.tsx'
import { lastHomeOf } from '@/lib/last-home.ts'
import { StatusCard } from '@/components/status-card.tsx'
import { ThreadPosts } from '@/components/thread-posts.tsx'
import { NewPostsButton } from '@/components/new-posts-button.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { FeedSkeleton } from '@/components/skeletons.tsx'
import { HomeSuggestions, HomeWelcome, LocalAfterHome, useGoesOnLocally } from '@/components/home-welcome.tsx'
import { NewHere, useNewHere } from '@/components/new-here.tsx'
import { AdSlot, adSlotAfter, useTimelineAds } from '@/components/ad-card.tsx'
import { useRightSidebar } from '@/components/right-sidebar.tsx'
import { scrollerOf } from '@/lib/glide.ts'
import { loadFirstPictures } from '@/lib/post-pictures.ts'
import { PeekContext, takenFromPeek } from '@/lib/resume.ts'
import { useArrivedIds, useTurnedOn } from '@/lib/motion.ts'
import { useReadingPreferences } from '@/reading-preferences.ts'
import { t } from '@/i18n.tsx'

// A new member's suggestions come after this many posts of their timeline.
const SUGGESTIONS_AFTER = 3
// How long a timeline a finger brought in may take to land what is new in it.
const LANDING = 3000

export type TimelineKind = 'home' | 'local' | 'public'

const nothingBeyondFollows = () =>
  t({ id: 'eunha.status_feed.nothing_beyond_follows', defaultMessage: 'Nothing here from people you don’t follow yet.' })

const EMPTY: Record<TimelineKind, string> = {
  get home() { return t({ id: 'eunha.status_feed.your_home_timeline_is_empty', defaultMessage: 'Your home timeline is empty.' }) },
  get local() { return t({ id: 'eunha.status_feed.nothing_here_yet', defaultMessage: 'Nothing here yet.' }) },
  get public() { return t({ id: 'eunha.status_feed.nothing_here_yet', defaultMessage: 'Nothing here yet.' }) },
}

// Where the reader is in a timeline, to be put back there once a post of their
// own has gone in above. Only for Safari: other browsers keep the page still
// themselves (scroll anchoring). `null` at the top, where the post is to be
// seen. It is to be seen as well at the first post they have got to, with
// nothing but `unread` further up, as it goes in under those: it is then
// `inPlace` of the row.
function placeIn(list: HTMLElement | null, unread: UnreadPosts) {
  if (!list) return null
  const ids = new Set(unread.get().map((s) => s.id))
  const first = ids.size ? [...rowsOf(list)].find((row) => !idsOf(row).some((id) => ids.has(id))) : undefined
  if (first) {
    const y = first.getBoundingClientRect().top
    if (Math.abs(y - viewOf(list).top) <= 40) return { row: first, y, inPlace: true }
  }
  if (CSS.supports('overflow-anchor', 'auto')) return null
  const edge = scrollerOf(list)?.getBoundingClientRect().top ?? 0
  if (list.getBoundingClientRect().top - edge >= -40) return null
  const row = [...rowsOf(list)].find((row) => row.getBoundingClientRect().bottom > edge)
  return row ? { row, y: row.getBoundingClientRect().top, inPlace: false } : null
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
    kind === 'home' && token ? lastHomeOf(token) : undefined,
    loadFirstPictures,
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
  // Brought in by a finger, and what came with it still landing.
  const { state } = useLocation()
  const [broughtIn] = useState(() => (takenFromPeek(state) ? performance.now() : null))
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

  const { unread } = fresh

  // What the reader has just posted goes in as soon as it is made, wherever
  // they are in the timeline: it is what they will look for. Before the
  // browser paints, and after each load, which may be older than the post.
  const own = useOwnPosts(kind, token)
  const { items, mutate } = feed
  // Put back first, as the post goes in only with the next render.
  const place = useRef<ReturnType<typeof placeIn>>(null)
  useLayoutEffect(() => {
    const was = place.current
    if (!was) return
    place.current = null
    if (!was.row.isConnected) return
    const row = (was.inPlace && was.row.previousElementSibling) || was.row
    const moved = row.getBoundingClientRect().top - was.y
    if (moved) (scrollerOf(was.row) ?? window).scrollBy({ top: moved, behavior: 'instant' })
  }, [items])
  useLayoutEffect(() => {
    if (!items || withOwnPosts(items, own) === items) return
    place.current = placeIn(top.current, unread)
    mutate((now) => withOwnPosts(now, own))
  }, [items, own, mutate, unread])

  // Messages are kept out of the home timeline; the public ones never carry
  // them, so the filter is harmless there and applied uniformly.
  const statuses = useMemo(() => {
    const posts = withoutMessages(feed.items)
    return after && posts ? posts.filter((s) => !after.has((s.reblog ?? s).id)) : posts
  }, [feed.items, after])
  // The reader's own post, or the first on an empty timeline, settles into
  // place at the top; the first page takes its placeholder's place with a fade.
  const ids = useMemo(() => statuses?.map((s) => s.id) ?? null, [statuses])
  const arrived = useArrivedIds(ids, top, fresh.gliding, () =>
    peeking || (broughtIn !== null && performance.now() - broughtIn < LANDING))
  const settle = useTurnedOn(statuses !== null) > 0
  // Those that went in above the reader leave the rows under them as they are
  // (`groupOf`).
  const runs = useMemo<TimelineRow[][] | null>(
    () =>
      statuses &&
      runsOf(statuses).map((run) =>
        kind === 'home' ? gatherThreads(run) : run.map((status) => ({ kind: 'status' as const, status }))),
    [kind, statuses],
  )
  // Home shows a reply under the conversation's first post and the post it
  // answers, as X does; the other timelines show posts alone.
  const above = useMemo(() => postsAbove(kind === 'home' && runs ? runs.flat() : []), [kind, runs])
  const { groupBoosts } = useReadingPreferences()
  // The server's timeline ads, between the posts where its staff set them to go.
  const wide = useRightSidebar()
  const besideSidebar = sidebar ?? wide
  const ads = useTimelineAds(kind, token, besideSidebar, top)
  const newcomers = useNewHere(kind === 'local' && newHere && !after ? token : null, top, SUGGESTIONS_AFTER - 1)
  const drawn = useMemo(() => {
    const shown = new Set<string>()
    return runs?.map((rows) => withoutRepeats(rows, above, groupBoosts, shown))
  }, [runs, above, groupBoosts])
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

  const drawRow = (row: TimelineRow) => {
    const posts = row.kind === 'thread' ? row.posts : [row.status]
    const lead = rowLead(row)
    const before = lead && above.get(lead.id)
    const chain = before ? [...before.posts.map((p) => held.get(p.id) ?? p), ...posts] : posts
    const skipped = before?.skipped.length ?? 0
    const ids = posts.map((p) => p.id).join(' ')
    const key = row.kind === 'thread' ? `thread-${posts[0].id}` : posts[0].id
    const className = posts.some((p) => arrived.has(p.id)) ? 'motion-arrive' : undefined
    if (chain.length === 1) {
      return (
        <div key={key} data-row={ids} className={className}>
          {card(chain[0])}
        </div>
      )
    }
    return (
      <div key={key} data-row={ids} className={className}>
        <ThreadPosts posts={chain} skipped={skipped} card={card} />
      </div>
    )
  }

  const drawAmong = (row: TimelineRow, i: number, { length }: TimelineRow[]) => {
    const out = [drawRow(row)]
    if (kind === 'home' && token && i === Math.min(SUGGESTIONS_AFTER, length) - 1) {
      out.push(<HomeSuggestions key="suggestions" token={token} />)
    }
    if (newcomers && token && i === Math.min(newcomers.after, length - 1)) {
      out.push(<NewHere key="new-here" token={token} newcomers={newcomers} />)
    }
    const slot = ads && adSlotAfter(i, ads.firstAfter, ads.every)
    const placed = slot != null ? ads?.queue[slot] : undefined
    // A sidebar ad that stood in here is the sidebar's once there is one.
    const elsewhere = besideSidebar && placed?.ad.placement === 'sidebar'
    if (placed && !elsewhere) out.push(<AdSlot key={`ad-${slot}-${placed.ad.id}`} placement="timeline" placed={placed} token={token} />)
    return out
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
          {/* What is between the posts is among those the pages held, to stay
              there as others go in above. */}
          {drawn!.slice(0, -1).flat().map(drawRow)}
          {drawn!.at(-1)?.flatMap(drawAmong)}
        </TimelineStack>
      )}
      {/* All of a page may be above already, with more to come after it. */}
      {statuses?.length === 0 && (!after || feed.done) &&
        (empty !== undefined ? (
          empty
        ) : kind === 'home' && token ? (
          <HomeWelcome token={token} onShowPosts={feed.reload} />
        ) : (
          <EmptyNote>{token && kind !== 'home' ? nothingBeyondFollows() : EMPTY[kind]}</EmptyNote>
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
