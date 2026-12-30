import { useState } from 'react'
import { useParams } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { getNotification, getNotificationGroupAccounts } from '../api.ts'
import { getToken } from '../auth.ts'
import { useInfinitePaginator } from '../hooks/use-infinite-paginator.ts'
import { useListRelationships } from '../hooks/use-list-relationships.ts'
import { SignInNote } from '@/components/page-notes.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { PageBody, PageHeader } from '@/components/page-header.tsx'
import { AccountRow } from '@/components/account-row.tsx'
import { FollowButton } from '@/components/follow-button.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { AccountListSkeleton, FollowButtonSkeleton } from '@/components/skeletons.tsx'
import { openedNotifications } from '@/lib/known.ts'
import { t } from '@/i18n.tsx'

function titleFor(type: string | undefined): string {
  switch (type) {
    case 'follow':
      return t({ id: 'eunha.browser_push.new_followers', defaultMessage: 'New followers' })
    case 'admin.sign_up':
      return t({ id: 'eunha.notification_group.new_sign_ups', defaultMessage: 'New sign-ups' })
    case 'favourite':
      return t({ id: 'eunha.status_reactions.favourites', defaultMessage: 'Likes' })
    case 'reblog':
      return t({ id: 'notifications.filter.boosts', defaultMessage: 'Reposts' })
    default:
      return t({ id: 'column.notifications', defaultMessage: 'Notifications' })
  }
}

/**
 * Everyone in a group of notifications that Notifications draws as one ("A and
 * 4 others followed you"), under the post they liked or reposted. Its address
 * has the newest one's id, so more of the kind coming in later make a group,
 * and an address, of their own, and this one goes on naming the same people.
 */
export default function NotificationGroup() {
  const { id = '' } = useParams()
  const token = getToken()
  const [fetched, setFetched] = useState<mastodon.v1.Notification | null>(null)
  const newest = openedNotifications.get(id) ?? (fetched?.id === id ? fetched : undefined)

  const feed = useInfinitePaginator<mastodon.v1.Account>(
    async function* () {
      if (!token) return
      let first = openedNotifications.get(id)
      if (!first) {
        first = await getNotification(id, token)
        setFetched(first)
      }
      yield* getNotificationGroupAccounts(first, token)
    },
    [id, token],
    'notification-group',
  )
  const accounts = feed.items
  const { relationshipOf, setRelationship, isAsked } = useListRelationships(accounts, token)
  const status = newest && 'status' in newest ? newest.status : undefined

  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={titleFor(newest?.type)} back="/notifications" />
      <PageBody>
        {!token ? (
          <SignInNote>
            {t({ id: 'eunha.notifications.sign_in_to_see_your_notifications', defaultMessage: 'Sign in to see your notifications.' })}
          </SignInNote>
        ) : (
          <>
            {status && (
              <div className="mb-2 overflow-hidden rounded-md border">
                <StatusCard status={status.reblog ?? status} token={token} mediaThumbnail />
              </div>
            )}
            {feed.error && <p className="text-destructive text-sm">{feed.error}</p>}
            <div className="space-y-1">
              {accounts === null && !feed.error && <AccountListSkeleton />}
              {accounts?.map((a) => {
                const relationship = relationshipOf(a.id)
                return (
                  <AccountRow
                    key={a.id}
                    account={a}
                    action={
                      isAsked(a.id) ? <FollowButtonSkeleton /> : relationship && (
                        <FollowButton
                          account={a}
                          relationship={relationship}
                          token={token}
                          onChange={setRelationship}
                        />
                      )
                    }
                  />
                )
              })}
              <InfiniteScroll
                onLoadMore={feed.loadMore}
                loading={feed.loadingMore}
                done={feed.done}
                hasItems={!!accounts?.length}
              />
            </div>
          </>
        )}
      </PageBody>
    </div>
  )
}
