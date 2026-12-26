import { useEffect, useState } from 'react'
import { MoreHorizontal, UserMinus } from 'lucide-react'
import { NavLink, useLocation, useParams } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { getFollowers, getFollowing, getRelationships, lookupAccount } from '../api.ts'
import { getToken } from '../auth.ts'
import { getMeId } from '../me.ts'
import { useInfinitePaginator } from '../hooks/use-infinite-paginator.ts'
import { EmptyNote } from '@/components/page-notes.tsx'
import { Handle } from '@/components/handle.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { PageHeader, PageTabs } from '@/components/page-header.tsx'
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
import { knowAccount, knownAccount, relationships as knownRelationships } from '@/lib/known.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { AccountListSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

const tab =
  'border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground no-underline hover:text-foreground'
const cls = ({ isActive }: { isActive: boolean }) =>
  cn(tab, isActive && 'border-primary text-foreground')

// The list of an account still being looked up: not known, rather than empty.
async function* unknownPages<T>(): AsyncIterable<T[]> {
  await new Promise(() => {})
}

export default function AccountList() {
  const { acct = '' } = useParams()
  const handle = acct.replace(/^@/, '')
  const following = useLocation().pathname.endsWith('/following')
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
          : getFollowers(account.id, token ?? undefined)
        : unknownPages<mastodon.v1.Account>(),
    [account?.id, following, token],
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

  // Each person's relationship to the reader, so each row can be followed
  // from the list — Follow back, for a follower not followed yet — as on
  // Mastodon. Asked about a page at a time, as the pages come in.
  const [relationships, setRelationships] = useState<Record<string, mastodon.v1.Relationship>>({})
  const meId = getMeId()
  const unknownKey = token
    ? (accounts ?? [])
        .filter((a) => a.id !== meId && !(a.id in relationships))
        .map((a) => a.id)
        .join(',')
    : ''
  useEffect(() => {
    if (!token || !unknownKey) return
    let cancelled = false
    getRelationships(unknownKey.split(','), token)
      .then((rels) => {
        for (const r of rels) knownRelationships.set(r.id, r)
        if (cancelled) return
        setRelationships((all) => ({ ...all, ...Object.fromEntries(rels.map((r) => [r.id, r])) }))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [unknownKey, token])
  const setRelationship = (r: mastodon.v1.Relationship) => {
    knownRelationships.set(r.id, r)
    setRelationships((all) => ({ ...all, [r.id]: r }))
  }
  const relationshipOf = (id: string) =>
    token && id !== meId ? (relationships[id] ?? knownRelationships.get(id)) : undefined

  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={<Handle acct={account?.acct ?? handle} />} back={`/@${handle}`} rule={false} />
      <PageTabs>
        <NavLink to={`/@${handle}/followers`} className={cls}>
          {t({ id: 'account.followers', defaultMessage: 'Followers' })}
        </NavLink>
        <NavLink to={`/@${handle}/following`} className={cls}>
          {t({ id: 'account.following', defaultMessage: 'Following' })}
        </NavLink>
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
              token && relationshipOf(a.id) ? (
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
