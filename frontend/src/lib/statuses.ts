import type { mastodon } from '../masto.ts'
import { t } from '@/i18n.tsx'

/**
 * Drop direct messages from a list of statuses.
 *
 * Mastodon 5.0 takes messages out of the timeline and out of profiles
 * entirely — they live on the Messages page, where a thread has somewhere to
 * belong, and notifications are unaffected. The server still sends them, so
 * the client is where it happens.
 *
 * Filtered where the list is rendered rather than where it is fetched, on
 * purpose. `useInfiniteFeed` pages from the last item it holds and stops when
 * a page comes back empty, so removing statuses from a page before the feed
 * sees it would end a timeline early for anyone whose next page happened to be
 * all messages. Filtering here leaves the cursor on what the server actually
 * returned.
 */
export function withoutMessages(
  statuses: mastodon.v1.Status[] | null,
): mastodon.v1.Status[] | null {
  if (!statuses) return statuses
  // A boost carries its own visibility, so the underlying status is the one to
  // ask — though a direct status cannot be boosted in the first place.
  return statuses.filter((s) => (s.reblog ?? s).visibility !== 'direct')
}

/** What the Quote item of a post's menu says, and whether it can be chosen. */
export interface QuoteItemState {
  title: string
  // The line under the title saying why, or what follows.
  meta?: string
  disabled: boolean
}

/**
 * Mastodon's `quoteItemState` (`boost_button_utils.ts`), over the conditions
 * `selectStatusConditions` works out: a post can be quoted only when the
 * server says the viewer's quote would be accepted, automatically or by hand,
 * and it is public or unlisted. Anything else — `denied`, `unknown`, or no
 * policy at all — leaves the item there but disabled, saying why.
 */
export function quoteItemState(
  status: mastodon.v1.Status,
  meId: string | null,
): QuoteItemState {
  const isLoggedIn = !!meId
  const isPublic = status.visibility === 'public' || status.visibility === 'unlisted'
  const isMine = isLoggedIn && status.account.id === meId
  // Your own followers-only post is yours to quote, to the same followers.
  const isMineAndPrivate = isMine && status.visibility === 'private'
  // Absent when the post came over a public or hashtag stream, whose payload
  // was written for no one in particular (see `useStatusStreaming`).
  const approval = status.quoteApproval as mastodon.v1.QuoteApproval | null | undefined
  const currentUser = approval?.currentUser
  const isFollowersOnly =
    approval?.automatic[0] === 'followers' || approval?.manual[0] === 'followers'

  if (!isPublic && !isMine) {
    return { title: t({ id: 'status.quote', defaultMessage: 'Quote' }), meta: t({ id: 'status.quote_private', defaultMessage: 'Private posts cannot be quoted' }), disabled: true }
  }
  if (currentUser === 'automatic' && (isPublic || isMineAndPrivate)) {
    return { title: t({ id: 'status.quote', defaultMessage: 'Quote' }), disabled: false }
  }
  // The quote will wait for the author to approve it.
  if (currentUser === 'manual' && (isPublic || isMineAndPrivate)) {
    return { title: t({ id: 'status.request_quote', defaultMessage: 'Request to quote' }), meta: t({ id: 'status.quote_manual_review', defaultMessage: 'Author will manually review' }), disabled: false }
  }
  if (isLoggedIn) {
    return {
      title: t({ id: 'status.quote', defaultMessage: 'Quote' }),
      meta: isFollowersOnly
        ? t({ id: 'status.quote_followers_only', defaultMessage: 'Only followers can quote this post' })
        : t({ id: 'status.cannot_quote', defaultMessage: 'You are not allowed to quote this post' }),
      disabled: true,
    }
  }
  return { title: t({ id: 'status.quote', defaultMessage: 'Quote' }), disabled: false }
}

/** What the boost button says, and whether it can be pressed. */
export interface BoostItemState {
  title: string
  meta?: string
  disabled: boolean
}

/**
 * Mastodon's `boostItemState`: public and unlisted posts can be boosted, and
 * so can your own followers-only post, which shares it again with your
 * followers; anything else cannot.
 */
export function boostItemState(
  status: mastodon.v1.Status,
  meId: string | null,
): BoostItemState {
  const isPublic = status.visibility === 'public' || status.visibility === 'unlisted'
  const isPrivateReblog =
    !!meId && status.account.id === meId && status.visibility === 'private'
  if (status.reblogged) return { title: t({ id: 'status.cancel_reblog_private', defaultMessage: 'Undo repost' }), disabled: false }
  if (isPrivateReblog) {
    return { title: t({ id: 'status.reblog', defaultMessage: 'Repost' }), meta: t({ id: 'status.reblog_private', defaultMessage: 'Share again with your followers' }), disabled: false }
  }
  if (!isPublic) return { title: t({ id: 'status.reblog', defaultMessage: 'Repost' }), meta: t({ id: 'status.cannot_reblog', defaultMessage: 'This post cannot be reposted' }), disabled: true }
  return { title: t({ id: 'status.reblog', defaultMessage: 'Repost' }), disabled: false }
}

/**
 * Mastodon's `quoteComposeByStatus` checks this before it opens a quote, and
 * says "You are not authorized to quote this post." when it fails.
 */
export function mayQuote(status: mastodon.v1.Status): boolean {
  const currentUser = (status.quoteApproval as mastodon.v1.QuoteApproval | null | undefined)
    ?.currentUser
  return currentUser === 'automatic' || currentUser === 'manual'
}

/**
 * How many posts of a thread or conversation the home timeline shows: X's
 * number, the first, the one the newest answers, and the newest.
 */
export const THREAD_PREVIEW = 3

/**
 * Whether a thread's own page holds more than its row in the timeline: posts
 * past the preview, a post above the first one shown, or replies by others
 * (each post's replies, beyond the author's own reply that continues it).
 * When it holds nothing more, the row needs no link to it.
 */
export function threadHasMore(posts: mastodon.v1.Status[]): boolean {
  if (posts.length > THREAD_PREVIEW) return true
  if (posts[0]?.inReplyToId) return true
  const replies = posts.reduce((sum, p) => sum + (p.repliesCount ?? 0), 0)
  return replies > posts.length - 1
}

/** One row of a timeline: a post, or a thread of one author's own. */
export type TimelineRow =
  | { kind: 'status'; status: mastodon.v1.Status }
  // `posts` oldest first, as the thread reads.
  | { kind: 'thread'; posts: mastodon.v1.Status[] }

/**
 * Gather each thread of one author's own into one row, as X's Following
 * timeline does.
 *
 * The server lets a reply to its author's own post into the home timeline
 * only when the thread above it is wholly theirs, so every post of such a
 * thread arrives as its own item, newest first. Read that way a long thread
 * is a column of fragments, backwards. The posts linked to each other
 * through `inReplyToId` here, by the same author, become one row instead,
 * where the newest of them was, in reading order; the timeline shows
 * its first and last two and links to the rest (`THREAD_PREVIEW`).
 *
 * Only what is loaded is gathered: a thread whose start is a page further
 * down joins up when that page comes.
 */
export function gatherThreads(statuses: mastodon.v1.Status[]): TimelineRow[] {
  const byId = new Map<string, mastodon.v1.Status>()
  for (const s of statuses) if (!s.reblog) byId.set(s.id, s)
  const parentOf = (s: mastodon.v1.Status) => {
    if (s.reblog || !s.inReplyToId || s.inReplyToAccountId !== s.account.id) return undefined
    const parent = byId.get(s.inReplyToId)
    return parent && parent.account.id === s.account.id ? parent : undefined
  }
  const top = (s: mastodon.v1.Status) => {
    let current = s
    const seen = new Set<string>()
    for (let p = parentOf(current); p && !seen.has(p.id); p = parentOf(current)) {
      seen.add(current.id)
      current = p
    }
    return current
  }

  const threads = new Map<string, mastodon.v1.Status[]>()
  for (const s of statuses) {
    if (s.reblog) continue
    const root = top(s)
    const posts = threads.get(root.id) ?? []
    posts.push(s)
    threads.set(root.id, posts)
  }

  const rows: TimelineRow[] = []
  const placed = new Set<string>()
  for (const s of statuses) {
    if (s.reblog) {
      rows.push({ kind: 'status', status: s })
      continue
    }
    const root = top(s).id
    const posts = threads.get(root) ?? [s]
    if (posts.length < 2) {
      rows.push({ kind: 'status', status: s })
      continue
    }
    if (placed.has(root)) continue
    placed.add(root)
    rows.push({
      kind: 'thread',
      posts: [...posts].sort(
        (a, b) => a.createdAt.localeCompare(b.createdAt) || Number(BigInt(a.id) - BigInt(b.id)),
      ),
    })
  }
  return rows
}

/**
 * Splits a thread's replies, in the order the server sends them, into runs in
 * which each post replies to the one before it.
 */
export function replyRuns(statuses: mastodon.v1.Status[]): mastodon.v1.Status[][] {
  const runs: mastodon.v1.Status[][] = []
  for (const s of statuses) {
    const run = runs.at(-1)
    if (run && s.inReplyToId === run.at(-1)!.id) run.push(s)
    else runs.push([s])
  }
  return runs
}
