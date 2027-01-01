import { useEffect, useState } from 'react'
import { Link, NavLink, useLocation, useParams, useSearchParams } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { getFavouritedBy, getRebloggedBy, getStatus } from '../api.ts'
import { getToken } from '../auth.ts'
import { getReactionAccounts, type EmojiReactionWithAccounts } from '../eunha-api.ts'
import { EmptyNote } from '@/components/page-notes.tsx'
import { ReactionEmoji, reactionLabel } from '@/components/reactions.tsx'
import { useInfinitePaginator } from '../hooks/use-infinite-paginator.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { PageBody, PageHeader } from '@/components/page-header.tsx'
import { AccountRow } from '@/components/account-row.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { knownPost } from '@/lib/known.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { AccountListSkeleton, Loading, StatusSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

const tab =
  'flex-auto border-b-2 border-transparent px-3 py-2 text-center text-sm font-medium text-muted-foreground no-underline hover:text-foreground'
const cls = ({ isActive }: { isActive: boolean }) =>
  cn(tab, isActive && 'border-primary text-foreground')

export default function StatusReactions() {
  const { acct = '', id = '' } = useParams()
  const handle = acct.replace(/^@/, '')
  const boosts = useLocation().pathname.endsWith('/reblogs')
  // The one reaction whose accounts are listed, which holding its chip opens.
  const [params] = useSearchParams()
  const emoji = boosts ? null : params.get('emoji')
  const token = getToken()

  const [status, setStatus] = useState(() => knownPost(id) ?? null)
  const [statusError, setStatusError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setStatus(knownPost(id) ?? null)
    setStatusError(null)
    getStatus(id, token ?? undefined)
      .then((found) => {
        if (!cancelled) setStatus(found)
      })
      .catch((e) => {
        if (!cancelled) setStatusError(errorMessage(e))
      })
    return () => {
      cancelled = true
    }
  }, [id, token])

  const feed = useInfinitePaginator<mastodon.v1.Account>(
    () =>
      boosts
        ? getRebloggedBy(id, token ?? undefined)
        : getFavouritedBy(id, token ?? undefined),
    [id, boosts, token],
    'interactions',
  )

  // Which emoji each favourite was, where it was a reaction: a reaction is a
  // favourite with an emoji, so the list is the favourites, and Pleroma's
  // list of reactions says which of them carried one.
  const [reactions, setReactions] = useState<EmojiReactionWithAccounts[] | null>(null)
  const [reactionsError, setReactionsError] = useState<string | null>(null)
  useEffect(() => {
    setReactions(null)
    setReactionsError(null)
    if (boosts) return
    let cancelled = false
    getReactionAccounts(id, token ?? undefined)
      .then((found) => {
        if (!cancelled) setReactions(found)
      })
      .catch((e) => {
        if (!cancelled) setReactionsError(errorMessage(e))
      })
    return () => {
      cancelled = true
    }
  }, [id, boosts, token])
  const reactionOf = new Map(
    reactions?.flatMap((reaction) => reaction.accounts.map((a) => [a.id, reaction] as const)),
  )
  const chosen = reactions?.find((r) => r.name === emoji)
  const accounts = emoji ? (reactions && (chosen?.accounts ?? [])) : feed.items
  // A post nobody may see 404s on both requests; say so once rather than
  // showing an empty list under a missing post.
  // A remote post's server may count more people than it names, or than this
  // one was told of. Said once the list has ended, and only of a remote post:
  // whom a local one leaves out, it leaves out on purpose.
  const count = (boosts ? status?.reblogsCount : status?.favouritesCount) ?? 0
  const unnamed =
    !emoji && feed.done && accounts && status?.account.acct.includes('@')
      ? Math.max(0, count - accounts.length)
      : 0
  const settled = !!status || !!statusError
  const error = statusError ?? (emoji ? reactionsError : feed.error)

  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={t({ id: 'eunha.status_reactions.interactions', defaultMessage: 'Interactions' })} back={`/@${handle}/${id}`} />
      <PageBody>
        {status && (
          <div className="mb-2 overflow-hidden rounded-md border">
            <StatusCard status={status} token={token ?? ''} />
          </div>
        )}
        {/* The post may be any height, so what is under it waits for it. */}
        {!settled && (
          <Loading className="mb-2 overflow-hidden rounded-md border">
            <StatusSkeleton />
          </Loading>
        )}
        {settled && <>
          <nav className="mb-2 flex gap-1 border-b">
            <NavLink to={`/@${handle}/${id}/favourites`} replace className={({ isActive }) => cls({ isActive: isActive && !emoji })}>
              {t({ id: 'eunha.status_reactions.favourites', defaultMessage: 'Likes' })}
            </NavLink>
            <NavLink to={`/@${handle}/${id}/reblogs`} replace className={cls}>
              {t({ id: 'notifications.filter.boosts', defaultMessage: 'Reposts' })}
            </NavLink>
            {chosen && (
              <Link
                to={`/@${handle}/${id}/favourites?emoji=${encodeURIComponent(chosen.name)}`}
                aria-current="page"
                aria-label={reactionLabel(chosen)}
                className={cn(cls({ isActive: true }), 'flex items-center justify-center')}
              >
                <ReactionEmoji reaction={chosen} small />
              </Link>
            )}
          </nav>
          {error && <p className="text-destructive text-sm">{error}</p>}
          <div className="space-y-1">
            {accounts === null && !error && (
              <AccountListSkeleton />
            )}
            {accounts?.map((a) => (
              <AccountRow
                key={a.id}
                account={a}
                action={
                  reactionOf.has(a.id) ? (
                    <span className="flex size-6 items-center justify-center">
                      <ReactionEmoji reaction={reactionOf.get(a.id)!} />
                    </span>
                  ) : undefined
                }
              />
            ))}
            {unnamed > 0 && (
              <EmptyNote>
                {accounts?.length
                  ? t({ id: 'eunha.status_reactions.others', defaultMessage: 'And {count, plural, one {# other} other {# others}} on other sites, whose names are not known here.' }, { count: unnamed })
                  : t({ id: 'eunha.status_reactions.unnamed', defaultMessage: '{count, plural, one {# person} other {# people}} on other sites, whose names are not known here.' }, { count: unnamed })}
              </EmptyNote>
            )}
            {accounts?.length === 0 && unnamed === 0 && (
              <EmptyNote>
                {boosts ? t({ id: 'eunha.status_reactions.nobody_has_boosted_this_yet', defaultMessage: 'Nobody has reposted this yet.' }) : t({ id: 'eunha.status_reactions.nobody_has_favourited_this_yet', defaultMessage: 'Nobody has liked this yet.' })}
              </EmptyNote>
            )}
            {/* A reaction's accounts come all at once. */}
            {!emoji && (
              <InfiniteScroll
                onLoadMore={feed.loadMore}
                loading={feed.loadingMore}
                done={feed.done}
                hasItems={!!accounts?.length}
              />
            )}
          </div>
        </>}
      </PageBody>
    </div>
  )
}
