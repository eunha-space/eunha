import { useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'

import { getToken } from '../auth.ts'
import { restClient, type mastodon } from '../masto.ts'
import { useInfinitePaginator } from '../hooks/use-infinite-paginator.ts'
import { EmptyNote, SignInNote } from '@/components/page-notes.tsx'
import { AccountRow } from '@/components/account-row.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { PageBody, PageHeader } from '@/components/page-header.tsx'
import { Button } from '@/components/ui/button.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { useIsDeleted } from '@/lib/deleted-posts.ts'
import { errorMessage } from '@/lib/utils.ts'
import { PostListSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

// Who a request is from: their last post, which names them itself, or the
// account alone where there is no post of theirs to show.
function Sender({ request, token }: { request: mastodon.v1.NotificationRequest; token: string }) {
  const { account, lastStatus } = request
  const deleted = useIsDeleted(lastStatus?.id ?? '')
  if (lastStatus && !deleted && lastStatus.account.id === account.id) {
    return <StatusCard status={lastStatus} token={token} mediaThumbnail />
  }
  return <div className="p-1 sm:px-2"><AccountRow account={account} /></div>
}

function RequestList({ token }: { token: string }) {
  const requests = restClient(token).v1.notifications.requests
  const feed = useInfinitePaginator(() => requests.list({ limit: 40 }), [token])
  const [busy, setBusy] = useState(false)

  const resolve = async (id: string, accept: boolean) => {
    setBusy(true)
    try {
      const request = requests.$select(id)
      if (accept) await request.accept()
      else await request.dismiss()
      feed.mutate((items) => items.filter((item) => item.id !== id))
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {feed.error && <p role="alert">{feed.error}</p>}
      {!feed.items && !feed.error && <PostListSkeleton />}
      {feed.items?.length === 0 && <EmptyNote>{t({ id: 'eunha.notification_requests.no_pending_requests', defaultMessage: 'No pending requests.' })}</EmptyNote>}
      {feed.items?.map((request) => (
        <div key={request.id} className="rounded-md border">
          <Sender request={request} token={token} />
          <div className="space-y-2 px-3 pb-3 sm:px-4">
            <p className="text-muted-foreground text-sm">{t({ id: 'eunha.notification_requests.filtered_count', defaultMessage: '{count, plural, one {# filtered notification} other {# filtered notifications}}' }, { count: request.notificationsCount })}</p>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => void resolve(request.id, true)}>{t({ id: 'notification_requests.accept', defaultMessage: 'Accept' })}</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void resolve(request.id, false)}>{t({ id: 'dismissable_banner.dismiss', defaultMessage: 'Dismiss' })}</Button>
            </div>
          </div>
        </div>
      ))}
      {feed.items && !feed.error && (
        <InfiniteScroll onLoadMore={feed.loadMore} loading={feed.loadingMore}
          done={feed.done} hasItems={feed.items.length > 0} />
      )}
    </>
  )
}

export default function NotificationRequests() {
  const token = getToken()
  const policy = t({ id: 'eunha.notification_requests.notification_policy', defaultMessage: 'Notification policy' })
  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={t({ id: 'eunha.notification_requests.notification_requests', defaultMessage: 'Notification requests' })} back="/notifications">
        {token && (
          <Button variant="ghost" size="icon-sm" nativeButton={false} aria-label={policy} title={policy} render={<Link to="/settings/preferences/notifications" />}>
            <SlidersHorizontal />
          </Button>
        )}
      </PageHeader>
      <PageBody className="space-y-3">
        {token ? <RequestList token={token} /> : <SignInNote />}
      </PageBody>
    </div>
  )
}
