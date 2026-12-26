// What a search finds, a list for each kind, and the tabs of the search page
// that go on through all of one.
import { useEffect, type ReactNode } from 'react'
import { Link } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { getRelationships, search, SEARCH_PAGE } from '../api.ts'
import { getMeId } from '../me.ts'
import { useInfiniteFeed, type CursorPage } from '../hooks/use-infinite-feed.ts'
import { AccountRow } from '@/components/account-row.tsx'
import { FollowButton } from '@/components/follow-button.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { EmptyNote, FeedError, SignInNote } from '@/components/page-notes.tsx'
import { AccountListSkeleton, FeedSkeleton, LinesSkeleton } from '@/components/skeletons.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { t } from '@/i18n.tsx'

/** The kinds a search finds, by their `type` in the API. */
export type Kind = 'accounts' | 'hashtags' | 'statuses'

/** The reader's relationships to the people found, by account id. One the
 *  server had nothing to say of is there with none, so it is not asked about
 *  again. */
export type Relationships = Record<string, mastodon.v1.Relationship | undefined>

// The most the API gives at once, which is all a visitor gets: the server
// has only members go on to a next page.
const VISITOR_LIMIT = 40
// How many people one request asks about, so that a long list brought back
// whole does not make an address too long to send.
const ASK_ABOUT = 40

/** This server's own people come before other servers', of those that arrive together. */
export const hereFirst = (accounts: mastodon.v1.Account[]) => {
  const rank = (a: mastodon.v1.Account) => (a.acct.includes('@') ? 1 : 0)
  return [...accounts].sort((a, b) => rank(a) - rank(b))
}

export function PeopleFound({
  accounts,
  token,
  relationships,
  learn,
}: {
  accounts: mastodon.v1.Account[]
  token: string | null
  relationships: Relationships
  /** Adds to `relationships`. */
  learn: (more: Relationships) => void
}) {
  const meId = getMeId()
  // People arrive at their own pace; ask only about the ones not asked about
  // yet.
  const unknown = token
    ? accounts.filter((a) => a.id !== meId && !(a.id in relationships)).slice(0, ASK_ABOUT).map((a) => a.id).join(',')
    : ''
  useEffect(() => {
    if (!token || !unknown) return
    let cancelled = false
    const ids = unknown.split(',')
    getRelationships(ids, token)
      .then((rels) => {
        if (cancelled) return
        learn({
          ...Object.fromEntries(ids.map((id) => [id, undefined])),
          ...Object.fromEntries(rels.map((r) => [r.id, r])),
        })
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [unknown, token, learn])

  return (
    <div className="space-y-1">
      {accounts.map((a) => {
        // Without a relationship yet, no button.
        const relationship = relationships[a.id]
        return (
          <AccountRow
            key={a.id}
            account={a}
            action={
              token && relationship ? (
                <FollowButton
                  account={a}
                  relationship={relationship}
                  token={token}
                  onChange={(r) => learn({ [r.id]: r })}
                />
              ) : undefined
            }
          />
        )
      })}
    </div>
  )
}

export function HashtagsFound({ hashtags }: { hashtags: mastodon.v1.Tag[] }) {
  return (
    <div className="space-y-1">
      {hashtags.map((tag) => (
        <Link
          key={tag.name}
          to={`/tags/${tag.name}`}
          className="hover:bg-muted/50 block rounded-lg p-2 font-medium no-underline"
        >
          #{tag.name}
        </Link>
      ))}
    </div>
  )
}

export function PostsFound({ statuses, token }: { statuses: mastodon.v1.Status[]; token: string | null }) {
  return (
    <TimelineStack>
      {statuses.map((s) => (
        <StatusCard
          key={s.id}
          status={s.reblog ?? s}
          token={token ?? ''}
          boostedBy={s.reblog ? s.account : undefined}
        />
      ))}
    </TimelineStack>
  )
}

/** One kind of result, going on as the reader scrolls until there are no more. */
function EndlessResults<T extends { id: string }>({
  kind,
  query,
  token,
  accountId,
  fetchPage,
  skeleton,
  end,
  children,
}: {
  kind: Kind
  query: string
  token: string | null
  /** Whose posts alone are searched, where they are one account's. */
  accountId?: string
  fetchPage: (cursor?: string) => Promise<T[] | CursorPage<T>>
  skeleton: ReactNode
  /** What follows the last of them, or that there are none. */
  end?: ReactNode
  children: (items: T[]) => ReactNode
}) {
  const feed = useInfiniteFeed<T>(fetchPage, accountId ? [kind, query, token, accountId] : [kind, query, token], 'search')
  const { items } = feed
  // A visitor's list may stop short of its end, and must not say it has ended.
  const cutShort = !token && items !== null && items.length >= VISITOR_LIMIT
  return (
    <>
      {feed.error && <FeedError onRetry={feed.reload}>{feed.error}</FeedError>}
      {items === null && !feed.error && skeleton}
      {!!items?.length && children(items)}
      {items?.length === 0 && (
        <EmptyNote>{t({ id: 'eunha.search.no_results_for', defaultMessage: 'No results for “{q}”.' }, { q: query })}</EmptyNote>
      )}
      {cutShort ? (
        <SignInNote>{t({ id: 'eunha.search.sign_in_for_more', defaultMessage: 'Sign in to see more results.' })}</SignInNote>
      ) : (
        <InfiniteScroll
          onLoadMore={feed.loadMore}
          loading={feed.loadingMore}
          done={feed.done}
          hasItems={!!items?.length}
        />
      )}
      {items && feed.done && end}
    </>
  )
}

/**
 * The people or hashtags from `cursor` on. The server counts these from the
 * start (`offset`) rather than from the last one shown, so where the next
 * page starts is counted by what was asked for, not by how many came: it may
 * leave out some it had found. The feed drops what a page repeats, and ends
 * with an empty one.
 */
async function foundFrom(
  kind: 'accounts' | 'hashtags',
  query: string,
  token: string | null,
  cursor: string | undefined,
): Promise<{ found: mastodon.v2.Search; next: string | null }> {
  if (!token) {
    return { found: await search(query, undefined, { type: kind, limit: VISITOR_LIMIT }), next: null }
  }
  const offset = Number(cursor ?? 0)
  const found = await search(query, token, { type: kind, resolve: false, besideAccountSearch: true, offset })
  // The account a whole handle names takes a place on the first page without
  // counting, so the page after it starts one sooner.
  const uncounted = kind === 'accounts' && offset === 0 && query.includes('@') ? 1 : 0
  return { found, next: String(offset + SEARCH_PAGE - uncounted) }
}

/**
 * The `max_id` for the posts after `id`. Posts are found newest first, so
 * unlike an `offset` it stays right as posts come and go. With Elasticsearch
 * the server reads it as a time, to the second, and would leave out the rest
 * of the second `id` is from: so it is that second's end, and the feed drops
 * the posts of it that come again. An id from before Mastodon's ids held a
 * time stands for itself.
 */
function endOfSecond(id: string): string {
  const ms = BigInt(id) >> 16n
  return ms < 1_000_000_000_000n ? id : String(((ms / 1000n + 1n) * 1000n) << 16n)
}

/** The posts a search finds on this server, everyone's or one account's. */
export function PostSearch({
  query,
  token,
  accountId,
  end,
}: {
  query: string
  token: string | null
  accountId?: string
  end?: ReactNode
}) {
  return (
    <EndlessResults<mastodon.v1.Status>
      kind="statuses"
      query={query}
      token={token}
      accountId={accountId}
      end={end}
      fetchPage={async (maxId) => {
        if (!token) return []
        const { statuses } = await search(query, token, {
          type: 'statuses',
          resolve: false,
          besideAccountSearch: true,
          maxId,
          accountId,
        })
        const next = statuses.length > 0 ? endOfSecond(statuses[statuses.length - 1].id) : null
        // Nothing older than the second the last page ended in.
        return { items: statuses, next: next === maxId ? null : next }
      }}
      skeleton={<FeedSkeleton />}
    >
      {(statuses) => <PostsFound statuses={statuses} token={token} />}
    </EndlessResults>
  )
}

/** The tab of one kind of result. It asks this server alone: the first tab
 *  has by then looked elsewhere, and what it found is known here. */
export function SearchTab({
  kind,
  query,
  token,
  relationships,
  learn,
}: {
  kind: Kind
  query: string
  token: string | null
  relationships: Relationships
  learn: (more: Relationships) => void
}) {
  const shared = { kind, query, token }
  if (kind === 'accounts') {
    return (
      <div className="pt-1">
        <EndlessResults<mastodon.v1.Account>
          {...shared}
          fetchPage={async (cursor) => {
            const { found, next } = await foundFrom(kind, query, token, cursor)
            return { items: hereFirst(found.accounts), next }
          }}
          skeleton={<AccountListSkeleton count={6} />}
        >
          {(accounts) => <PeopleFound accounts={accounts} token={token} relationships={relationships} learn={learn} />}
        </EndlessResults>
      </div>
    )
  }
  if (kind === 'hashtags') {
    return (
      <div className="pt-1">
        <EndlessResults<mastodon.v1.Tag>
          {...shared}
          fetchPage={async (cursor) => {
            const { found, next } = await foundFrom(kind, query, token, cursor)
            return { items: found.hashtags, next }
          }}
          skeleton={<LinesSkeleton count={6} className="p-2" />}
        >
          {(hashtags) => <HashtagsFound hashtags={hashtags} />}
        </EndlessResults>
      </div>
    )
  }
  return <PostSearch query={query} token={token} />
}
