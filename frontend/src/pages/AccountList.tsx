import { useEffect, useState } from 'react'
import { MoreHorizontal, UserMinus } from 'lucide-react'
import { Navigate, NavLink, useLocation, useParams } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { getFamiliarFollowers, getFollowers, getFollowing, lookupAccount } from '../api.ts'
import { getToken } from '../auth.ts'
import { getMeId } from '../me.ts'
import { useInfinitePaginator } from '../hooks/use-infinite-paginator.ts'
import { useListRelationships } from '../hooks/use-list-relationships.ts'
import { EmptyNote } from '@/components/page-notes.tsx'
import { Handle } from '@/components/handle.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { PageHeader, PageTabs } from '@/components/page-header.tsx'
import { useFamiliarFollowers } from '@/components/familiar-followers.tsx'
import { AccountRow } from '@/components/account-row.tsx'
import { FollowButton } from '@/components/follow-button.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { RemoteHint } from '@/components/remote-hint.tsx'
import { removeFollowerLabel, useRemoveFollower } from '@/components/remove-follower.tsx'
import { Button } from '@/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx'
import { knowAccount, knownAccount } from '@/lib/known.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { AccountListSkeleton, FollowButtonSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

const tab =
  'border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground no-underline hover:text-foreground'
const cls = ({ isActive }: { isActive: boolean }) =>
  cn(tab, isActive && 'border-primary text-foreground')

// How long the tabs wait for whether anyone the reader knows is a follower.
const ORDER_WAIT_MS = 1000

// The list of an account still being looked up: not known, rather than empty.
async function* unknownPages<T>(): AsyncIterable<T[]> {
  await new Promise(() => {})
}

// Those the reader follows, which the server gives all at once.
async function* familiarPages(id: string, token: string): AsyncIterable<mastodon.v1.Account[]> {
  yield await getFamiliarFollowers(id, token)
}

export default function AccountList() {
  const { acct = '' } = useParams()
  const handle = acct.replace(/^@/, '')
  const { pathname } = useLocation()
  const following = pathname.endsWith('/following')
  const familiar = pathname.endsWith('/followers_you_know')
  const token = getToken()

  const [account, setAccount] = useState(() => knownAccount(handle) ?? null)
  const [lookupError, setLookupError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setAccount(knownAccount(handle) ?? null)
    setLookupError(null)
    lookupAccount(handle, token ?? undefined)
      .then((found) => {
        knowAccount(found)
        if (!cancelled) setAccount(found)
      })
      .catch((e) => {
        if (!cancelled) setLookupError(errorMessage(e))
      })
    return () => {
      cancelled = true
    }
  }, [handle, token])

  // Followers and following are ordered by relationship IDs, not account IDs.
  // Their Link headers therefore carry the only safe next-page cursor.
  const feed = useInfinitePaginator<mastodon.v1.Account>(
    () =>
      account
        ? following
          ? getFollowing(account.id, token ?? undefined)
          : familiar && token
            ? familiarPages(account.id, token)
            : getFollowers(account.id, token ?? undefined)
        : unknownPages<mastodon.v1.Account>(),
    [account?.id, following, familiar, token],
    'account-list',
  )
  // The member's own followers can be removed from the list. The paginator
  // keeps what it has loaded, so those gone are left out here.
  const removeFollower = useRemoveFollower()
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set())
  const mine = !!token && !following && !!account && account.id === getMeId()
  const accounts = mine ? (feed.items?.filter((a) => !removed.has(a.id)) ?? null) : feed.items
  const error = lookupError ?? feed.error
  // masto types it only on `source`. The member's own lists are shown to them.
  const hidden =
    !!(account as { hideCollections?: boolean | null } | null)?.hideCollections && account?.id !== getMeId()

  // A visitor knows no one, and one's own followers are not looked up this way.
  const knows = !!token && (account ? account.id !== getMeId() : familiar)
  const known = useFamiliarFollowers(knows && account ? account.id : null, token)
  // Their tab is first if there are any. The tabs wait a moment to be drawn
  // until that is known, as it is coming from the profile, and then keep their
  // places.
  const [order, setOrder] = useState<{ handle: string; knownFirst: boolean } | null>(null)
  const ordered = order?.handle === handle
  if (!ordered && (!token || error || (account && known))) {
    setOrder({ handle, knownFirst: !!known?.length })
  }
  useEffect(() => {
    if (ordered) return
    const timer = window.setTimeout(() => setOrder({ handle, knownFirst: false }), ORDER_WAIT_MS)
    return () => window.clearTimeout(timer)
  }, [handle, ordered])
  const knownFirst = ordered && order.knownFirst
  const knownTab = knows && (
    <NavLink to={`/@${handle}/followers_you_know`} className={cls}>
      {t({ id: 'eunha.profile.followers_you_know', defaultMessage: 'Followers you know' })}
    </NavLink>
  )

  const { relationshipOf, setRelationship, isAsked } = useListRelationships(accounts, token)

  if (familiar && !knows) return <Navigate to={`/@${handle}/followers`} replace />

  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={<Handle acct={account?.acct ?? handle} />} back={`/@${handle}`} rule={false} />
      <PageTabs>
        <div className={cn('flex gap-1', !ordered && 'invisible')}>
          {knownFirst && knownTab}
          <NavLink to={`/@${handle}/followers`} className={cls}>
            {t({ id: 'account.followers', defaultMessage: 'Followers' })}
          </NavLink>
          <NavLink to={`/@${handle}/following`} className={cls}>
            {t({ id: 'account.following', defaultMessage: 'Following' })}
          </NavLink>
          {!knownFirst && knownTab}
        </div>
      </PageTabs>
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
              isAsked(a.id) ? <FollowButtonSkeleton /> : token && relationshipOf(a.id) ? (
                <div className="flex items-center gap-1">
                  <FollowButton
                    account={a}
                    relationship={relationshipOf(a.id)!}
                    token={token}
                    onChange={setRelationship}
                  />
                  {mine && (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t({ id: 'eunha.profile.more_actions_for', defaultMessage: 'More actions for @{acct}' }, { acct: a.acct })}
                          >
                            <MoreHorizontal />
                          </Button>
                        }
                      />
                      <DropdownMenuContent align="end" className="w-auto">
                        <DropdownMenuItem
                          onClick={() =>
                            void removeFollower(a, token).then((gone) => {
                              if (gone) setRemoved((all) => new Set(all).add(a.id))
                            })
                          }
                        >
                          <UserMinus /> {removeFollowerLabel()}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              ) : undefined
            }
          />
        ))}
        {accounts?.length === 0 && (
          <EmptyNote>
            {hidden
              ? t({ id: 'empty_column.account_hides_collections', defaultMessage: 'This user has chosen to not make this information available' })
              : t({ id: 'eunha.account_list.nobody_here_yet', defaultMessage: 'Nobody here yet.' })}
          </EmptyNote>
        )}
        <InfiniteScroll
          onLoadMore={feed.loadMore}
          loading={feed.loadingMore}
          done={feed.done}
          hasItems={!!accounts?.length}
        />
        {account && accounts && feed.done && <RemoteHint account={account} list={following ? 'following' : 'followers'} />}
      </div>
    </div>
  )
}
