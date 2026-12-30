import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'

import { listAccounts, publicAccount, type AccountFilters, type AdminAccount } from '../../admin-api.ts'
import { getToken } from '../../auth.ts'
import { useInfinitePaginator } from '../../hooks/use-infinite-paginator.ts'
import { AdminError, AdminLayout } from '@/components/admin/admin-layout.tsx'
import {
  AccountStateBadges,
  AdminAvatar,
  ChoiceSelect,
} from '@/components/admin/admin-common.tsx'
import { AdminCell, AdminTable } from '@/components/admin/admin-table.tsx'
import { Handle } from '@/components/handle.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { SearchForm } from '@/components/search-input.tsx'
import { RelativeTime } from '@/components/relative-time.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { TableRow } from '@/components/ui/table.tsx'
import { cn } from '@/lib/utils.ts'
import { TableSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'
import { FormattedMessage } from 'react-intl'

const ORIGINS = { get all() { return t({ id: 'eunha.admin.accounts.anywhere', defaultMessage: 'Anywhere' }) }, get local() { return t({ id: 'mastodon.admin.accounts.location.local', defaultMessage: 'Local' }) }, get remote() { return t({ id: 'mastodon.admin.accounts.location.remote', defaultMessage: 'Remote' }) } }
const STATUSES = {
  get all() { return t({ id: 'eunha.admin.accounts.any_status', defaultMessage: 'Any status' }) },
  get active() { return t({ id: 'mastodon.admin.accounts.moderation.active', defaultMessage: 'Active' }) },
  get pending() { return t({ id: 'mastodon.admin.accounts.pending', defaultMessage: 'Pending review' }) },
  sensitized: 'Force-sensitive',
  get silenced() { return t({ id: 'about.domain_blocks.silenced.title', defaultMessage: 'Limited' }) },
  get disabled() { return t({ id: 'mastodon.admin.accounts.disabled', defaultMessage: 'Frozen' }) },
  get suspended() { return t({ id: 'about.domain_blocks.suspended.title', defaultMessage: 'Suspended' }) },
}
const ROLES = { get all() { return t({ id: 'eunha.admin.accounts.any_role', defaultMessage: 'Any role' }) }, get staff() { return t({ id: 'eunha.admin.accounts.moderators_and_admins', defaultMessage: 'Moderators and admins' }) } }

// The text filters `GET /api/v2/admin/accounts` takes, in Mastodon's order.
const TEXT_FILTERS: { key: keyof AccountFilters; label: string; remoteOnly?: boolean }[] = [
  { key: 'username', get label() { return t({ id: 'mastodon.admin.accounts.username', defaultMessage: 'Username' }) } },
  { key: 'display_name', get label() { return t({ id: 'account_edit.display_name.title', defaultMessage: 'Display name' }) } },
  { key: 'by_domain', get label() { return t({ id: 'mastodon.admin.accounts.by_domain', defaultMessage: 'Domain' }) }, remoteOnly: true },
  { key: 'email', get label() { return t({ id: 'email_subscriptions.email', defaultMessage: 'Email' }) } },
  { key: 'ip', label: 'IP' },
]

/** An account in a line: `contact` when the table has anyone's email and IP to show. */
function AccountTableRow({ account, contact }: { account: AdminAccount; contact: boolean }) {
  const pub = publicAccount(account)
  const joined = <RelativeTime value={account.created_at} />
  return (
    <TableRow className={cn((
        account.suspended || account.account.suspended ||
        (account.domain === null && (account.approved === null || account.confirmed === false))
      ) && 'opacity-60')}>
      <AdminCell className="w-full whitespace-normal">
        <Link to={`/admin/accounts/${pub.id}`} className="flex min-w-0 items-center gap-2 no-underline hover:underline">
          <AdminAvatar account={pub} className="size-6" />
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="line-clamp-1 font-medium break-all">{pub.display_name || pub.username}</span>
            <Handle acct={pub.acct} className="text-muted-foreground text-xs" />
          </span>
        </Link>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 pl-8 text-xs wrap-anywhere @2xl:hidden">
          <AccountStateBadges account={account} />
          {account.email && <span>{account.email}</span>}
          {account.ip && <span>{account.ip}</span>}
          <span>
            <FormattedMessage id='eunha.admin.accounts.joined' defaultMessage='Joined {when}' values={{ when: joined }} />
          </span>
        </div>
        {account.domain === null && account.approved === false && account.invite_request && (
          <p className="text-muted-foreground pl-8 text-xs wrap-anywhere italic">
            “{account.invite_request}”
          </p>
        )}
      </AdminCell>
      <AdminCell className="hidden @2xl:table-cell">
        <AccountStateBadges account={account} />
      </AdminCell>
      {contact && (
        <AdminCell className="text-muted-foreground hidden text-xs @2xl:table-cell">
          <span className="block max-w-44 truncate" title={account.email ?? undefined}>{account.email}</span>
        </AdminCell>
      )}
      {contact && (
        <AdminCell className="text-muted-foreground hidden text-xs tabular-nums @2xl:table-cell">
          <span className="block max-w-28 truncate" title={account.ip ?? undefined}>{account.ip}</span>
        </AdminCell>
      )}
      <AdminCell className="text-muted-foreground hidden text-xs @2xl:table-cell">{joined}</AdminCell>
    </TableRow>
  )
}

/**
 * Mastodon's account list for moderators, on `GET /api/v2/admin/accounts`.
 * The filters live in the query string, so a filtered list is a link that can
 * be shared with another moderator — and the dashboard's "pending" count links
 * straight to one.
 */
export default function Accounts() {
  const token = getToken()
  const [params, setParams] = useSearchParams()
  const origin = (params.get('origin') ?? 'all') as keyof typeof ORIGINS
  const status = (params.get('status') ?? 'all') as keyof typeof STATUSES
  const role = (params.get('permissions') ?? 'all') as keyof typeof ROLES
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(TEXT_FILTERS.map((f) => [f.key, params.get(f.key) ?? ''])),
  )

  const filters: AccountFilters = {
    origin: origin === 'all' ? undefined : origin,
    status: status === 'all' ? undefined : status,
    permissions: role === 'all' ? undefined : role,
  }
  for (const f of TEXT_FILTERS) {
    const v = params.get(f.key)
    if (v) (filters as Record<string, string>)[f.key] = v
  }
  const key = params.toString()

  const feed = useInfinitePaginator<AdminAccount>(
    () => listAccounts(token ?? '', filters),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [token, key],
  )

  // Only this server's own accounts have an email address and an IP.
  const contact = !!feed.items?.some((a) => a.email || a.ip)

  const set = (name: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value === 'all' || value === '') next.delete(name)
    else next.set(name, value)
    if (name === 'origin' && value !== 'remote') next.delete('by_domain')
    setParams(next)
  }

  const search = () => {
    const next = new URLSearchParams(params)
    for (const f of TEXT_FILTERS) {
      const v = draft[f.key]?.trim()
      if (v && (!f.remoteOnly || origin === 'remote')) next.set(f.key, v)
      else next.delete(f.key)
    }
    setParams(next)
  }

  return (
    <AdminLayout title={t({ id: 'mastodon.admin.accounts.title', defaultMessage: 'Accounts' })} permission="manage_users">
      <div className="mb-3 space-y-2">
        <div className="grid gap-2 sm:grid-cols-3">
          <ChoiceSelect label={t({ id: 'mastodon.admin.accounts.location.title', defaultMessage: 'Location' })} value={origin} items={ORIGINS} onChange={(v) => set('origin', v)} />
          <ChoiceSelect label={t({ id: 'mastodon.admin.email_subscriptions.accounts.status', defaultMessage: 'Status' })} value={status} items={STATUSES} onChange={(v) => set('status', v)} />
          <ChoiceSelect label={t({ id: 'mastodon.admin.accounts.role', defaultMessage: 'Role' })} value={role} items={ROLES} onChange={(v) => set('permissions', v)} />
        </div>
        <SearchForm onSearch={search} className="grid gap-2 sm:grid-cols-3">
          {TEXT_FILTERS.filter((f) => !f.remoteOnly || origin === 'remote').map((f) => (
            <Input
              key={f.key}
              enterKeyHint="search"
              aria-label={f.label}
              placeholder={f.label}
              value={draft[f.key] ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
            />
          ))}
          <div className="flex gap-2">
            <Button type="submit">{t({ id: 'navigation_bar.search', defaultMessage: 'Search' })}</Button>
            {key && (
              <Button
                type="button"
                variant="ghost"
                render={<Link to="/admin/accounts" />}
                onClick={() => setDraft({})}
              >
                {t({ id: 'mastodon.admin.accounts.reset', defaultMessage: 'Reset' })}
              </Button>
            )}
          </div>
        </SearchForm>
      </div>
      <AdminError error={feed.error} />
      {feed.items === null && !feed.error && (
        <TableSkeleton rows={10} columns={4} />
      )}
      {!!feed.items?.length && (
        <AdminTable
          actions={false}
          columns={[
            { label: t({ id: 'mastodon.admin.email_subscriptions.accounts.account', defaultMessage: 'Account' }) },
            { label: t({ id: 'mastodon.admin.email_subscriptions.accounts.status', defaultMessage: 'Status' }), className: 'hidden @2xl:table-cell' },
            ...(contact ? [
              { label: t({ id: 'email_subscriptions.email', defaultMessage: 'Email' }), className: 'hidden @2xl:table-cell' },
              { label: t({ id: 'mastodon.admin.accounts.ip', defaultMessage: 'IP' }), className: 'hidden @2xl:table-cell' },
            ] : []),
            { label: t({ id: 'mastodon.admin.accounts.joined', defaultMessage: 'Joined' }), className: 'hidden @2xl:table-cell' },
          ]}
        >
          {feed.items.map((a) => <AccountTableRow key={a.id} account={a} contact={contact} />)}
        </AdminTable>
      )}
      {feed.items?.length === 0 && (
        <p className="text-muted-foreground text-sm">{t({ id: 'eunha.admin.accounts.no_accounts_match', defaultMessage: 'No accounts match.' })}</p>
      )}
      <InfiniteScroll
        onLoadMore={feed.loadMore}
        loading={feed.loadingMore}
        done={feed.done}
        hasItems={!!feed.items?.length}
      />
    </AdminLayout>
  )
}
