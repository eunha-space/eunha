import { useState, type ReactNode } from 'react'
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
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select.tsx'
import { useIsDeleted } from '@/lib/deleted-posts.ts'
import { errorMessage } from '@/lib/utils.ts'
import { Pending, PostListSkeleton } from '@/components/skeletons.tsx'
import { useSectionData } from '@/hooks/use-section-data.ts'
import { t } from '@/i18n.tsx'

const choices = { get accept() { return t({ id: 'notification_requests.accept', defaultMessage: 'Accept' }) }, get filter() { return t({ id: 'eunha.notification_requests.send_to_requests', defaultMessage: 'Send to requests' }) }, get drop() { return t({ id: 'notifications.policy.drop', defaultMessage: 'Ignore' }) } }
const rules = {
  get forNotFollowing() { return t({ id: 'eunha.notification_requests.accounts_you_don_t_follow', defaultMessage: 'Accounts you don’t follow' }) },
  get forNotFollowers() { return t({ id: 'eunha.notification_requests.accounts_that_don_t_follow_you', defaultMessage: 'Accounts that don’t follow you' }) },
  get forNewAccounts() { return t({ id: 'notifications.policy.filter_new_accounts_title', defaultMessage: 'New accounts' }) },
  get forPrivateMentions() { return t({ id: 'tabs_bar.messages', defaultMessage: 'Messages' }) },
  get forLimitedAccounts() { return t({ id: 'eunha.notification_requests.moderation_limited_accounts', defaultMessage: 'Moderation-limited accounts' }) },
  get forBots() { return t({ id: 'notifications.policy.filter_bots_title', defaultMessage: 'Bots' }) },
}
type Rule = keyof typeof rules
type Policy = Record<Rule, mastodon.v2.NotificationPolicyType>

// Mastodon's own, drawn until the reader's is in.
const UNSET: Policy = {
  forNotFollowing: 'accept',
  forNotFollowers: 'accept',
  forNewAccounts: 'accept',
  forPrivateMentions: 'filter',
  forLimitedAccounts: 'filter',
  forBots: 'accept',
}

function NotificationPolicy({ token }: { token: string }) {
  const { value, setValue: setPolicy, waiting, missing } = useSectionData<Policy>('notification-policy', async () => ({
    forBots: 'accept',
    ...(await restClient(token).v2.notifications.policy.fetch()),
  }))
  const policy = value ?? UNSET
  const [saving, setSaving] = useState(false)

  const change = async (rule: Rule, value: mastodon.v2.NotificationPolicyType) => {
    setSaving(true)
    try {
      const updated = await restClient(token).v2.notifications.policy.update({ [rule]: value })
      setPolicy({ forBots: 'accept', ...updated })
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Pending when={!value && !missing} held={waiting}>
      <section className="space-y-2 rounded-md border p-3">
        <h2 className="font-semibold">{t({ id: 'eunha.notification_requests.notification_policy', defaultMessage: 'Notification policy' })}</h2>
        {missing && <p role="alert">{t({ id: 'eunha.notification_requests.could_not_load_your_notification_policy', defaultMessage: 'Could not load your notification policy.' })}</p>}
        {!missing && (Object.keys(rules) as Rule[]).map((rule) => (
          <div key={rule} className="flex items-center justify-between gap-2 text-sm">
            <span>{rules[rule]}</span>
            <Select items={choices} value={policy[rule]} disabled={saving}
              onValueChange={(value) => { if (value) void change(rule, value) }}>
              {/* As wide for one choice as for another. */}
              <SelectTrigger className="w-40 max-w-1/2 shrink-0" aria-label={rules[rule]}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {Object.entries(choices).map(([value, label]) => (
                    <SelectItem key={value} value={value}>{label}</SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        ))}
      </section>
    </Pending>
  )
}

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

// `children` follow the list, and wait for it: it may be any length.
function RequestList({ token, children }: { token: string; children: ReactNode }) {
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
      <section className="space-y-2">
        <h2 className="font-semibold">{t({ id: 'eunha.notification_requests.pending_requests', defaultMessage: 'Pending requests' })}</h2>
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
      </section>
      {(feed.done || feed.error) && children}
    </>
  )
}

export default function NotificationRequests() {
  const token = getToken()
  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={t({ id: 'eunha.notification_requests.notification_requests', defaultMessage: 'Notification requests' })}>
        <Button variant="outline" size="sm" render={<Link to="/notifications" />}>{t({ id: 'column.notifications', defaultMessage: 'Notifications' })}</Button>
      </PageHeader>
      <PageBody className="space-y-3">
        {token ? <RequestList token={token}><NotificationPolicy token={token} /></RequestList>
          : <SignInNote />}
      </PageBody>
    </div>
  )
}
