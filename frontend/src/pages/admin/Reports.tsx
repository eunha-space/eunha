import { Link, useSearchParams } from 'react-router-dom'
import { Forward, MessageSquare } from 'lucide-react'

import { listReports, publicAccount, type AdminReport } from '../../admin-api.ts'
import { getToken } from '../../auth.ts'
import { useInfinitePaginator } from '../../hooks/use-infinite-paginator.ts'
import { AdminError, AdminLayout } from '@/components/admin/admin-layout.tsx'
import { AdminAvatar } from '@/components/admin/admin-common.tsx'
import { AdminCell, AdminTable } from '@/components/admin/admin-table.tsx'
import { Handle } from '@/components/handle.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { RelativeTime } from '@/components/relative-time.tsx'
import { Badge } from '@/components/ui/badge.tsx'
import { cn } from '@/lib/utils.ts'
import { TableRow } from '@/components/ui/table.tsx'
import { TableSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

export const CATEGORY_LABELS: Record<AdminReport['category'], string> = {
  get spam() { return t({ id: 'report.categories.spam', defaultMessage: 'Spam' }) },
  get legal() { return t({ id: 'report.categories.legal', defaultMessage: 'Legal' }) },
  get violation() { return t({ id: 'report_notification.categories.violation', defaultMessage: 'Rule violation' }) },
  get other() { return t({ id: 'report.categories.other', defaultMessage: 'Other' }) },
}

function CategoryBadges({ report }: { report: AdminReport }) {
  const forwarded = t({ id: 'mastodon.admin.reports.forwarded', defaultMessage: 'Forwarded' })
  return (
    <>
      <Badge variant={report.category === 'other' ? 'outline' : 'secondary'}>
        {CATEGORY_LABELS[report.category] ?? report.category}
      </Badge>
      {report.statuses.length > 0 && (
        <Badge variant="outline">
          <MessageSquare /> {report.statuses.length}
        </Badge>
      )}
      {report.forwarded && (
        <Badge variant="outline" title={forwarded}>
          <Forward /> <span className="sr-only">{forwarded}</span>
        </Badge>
      )}
    </>
  )
}

/**
 * A report in a line, all of it a link to the report but for the account it
 * is about, which links to that account.
 */
function ReportTableRow({ report }: { report: AdminReport }) {
  const target = publicAccount(report.target_account)
  const reporter = publicAccount(report.account)
  const assigned = report.assigned_account &&
    t({ id: 'eunha.admin.reports.assigned_to', defaultMessage: 'assigned to @{acct}' }, { acct: publicAccount(report.assigned_account).acct })
  const comment = report.comment && (
    <p className="line-clamp-2 text-xs wrap-anywhere" title={report.comment}>{report.comment}</p>
  )
  return (
    <TableRow className="relative">
      <AdminCell className="whitespace-normal">
        <div className="flex items-center gap-2">
          <Link
            to={`/admin/accounts/${target.id}`}
            className="relative z-10 inline-flex min-w-0 items-center gap-2 no-underline hover:underline @2xl:w-max @2xl:max-w-44 @3xl:max-w-52"
          >
            <AdminAvatar account={target} className="size-6" />
            <Handle acct={target.acct} className="font-medium" />
          </Link>
          <Link
            to={`/admin/reports/${report.id}`}
            className="text-muted-foreground text-xs whitespace-nowrap no-underline after:absolute after:inset-0"
          >
            #{report.id}
            <span className="sr-only"> {t({ id: 'eunha.admin.reports.open_report_on', defaultMessage: 'Open report on @{acct}' }, { acct: target.acct })}</span>
          </Link>
        </div>
        <div className="space-y-1 pl-8 @2xl:hidden">
          {comment}
          <div className="text-muted-foreground flex flex-wrap items-center gap-1 text-xs wrap-anywhere">
            <CategoryBadges report={report} />
            <span>
              {t({ id: 'eunha.admin.reports.by_reporter', defaultMessage: 'by @{acct}' }, { acct: reporter.acct })}
              {assigned && ` · ${assigned}`}
              {' · '}
              <RelativeTime value={report.created_at} />
            </span>
          </div>
        </div>
      </AdminCell>
      <AdminCell className="hidden @2xl:table-cell">
        <span className="flex w-max max-w-32 flex-wrap gap-1 @3xl:max-w-none">
          <CategoryBadges report={report} />
        </span>
      </AdminCell>
      <AdminCell className="hidden w-full min-w-32 whitespace-normal @2xl:table-cell">{comment}</AdminCell>
      <AdminCell className="text-muted-foreground hidden text-xs whitespace-normal @2xl:table-cell">
        <div className="w-max max-w-32 wrap-anywhere @3xl:max-w-40">
          <Handle acct={reporter.acct} />
          {assigned && <span className="block">{assigned}</span>}
        </div>
      </AdminCell>
      <AdminCell className="text-muted-foreground hidden text-xs @2xl:table-cell">
        <RelativeTime value={report.created_at} />
      </AdminCell>
    </TableRow>
  )
}

const pill =
  'rounded-full px-3 py-1 text-sm text-muted-foreground no-underline hover:bg-muted/60 hover:text-foreground'

/**
 * Mastodon's report queue: unresolved first, newest first, filterable down to
 * one reporter or one reported account — which is how an account's page links
 * here.
 */
export default function Reports() {
  const token = getToken()
  const [params] = useSearchParams()
  const resolved = params.get('resolved') === 'true'
  const accountId = params.get('account_id') ?? undefined
  const targetAccountId = params.get('target_account_id') ?? undefined

  const feed = useInfinitePaginator<AdminReport>(
    () =>
      listReports(token ?? '', {
        resolved: resolved || undefined,
        account_id: accountId,
        target_account_id: targetAccountId,
      }),
    [token, resolved, accountId, targetAccountId],
  )

  const withFilter = (next: Record<string, string | undefined>) => {
    const search = new URLSearchParams(params)
    for (const [k, v] of Object.entries(next)) {
      if (v === undefined) search.delete(k)
      else search.set(k, v)
    }
    const s = search.toString()
    return s ? `/admin/reports?${s}` : '/admin/reports'
  }

  return (
    <AdminLayout title={t({ id: 'mastodon.admin.reports.title', defaultMessage: 'Reports' })} permission="manage_reports">
      <div className="mb-3 flex flex-wrap items-center gap-1">
        <Link
          to={withFilter({ resolved: undefined })}
          className={cn(pill, !resolved && 'bg-muted text-foreground font-medium')}
        >
          {t({ id: 'mastodon.admin.reports.unresolved', defaultMessage: 'Unresolved' })}
        </Link>
        <Link
          to={withFilter({ resolved: 'true' })}
          className={cn(pill, resolved && 'bg-muted text-foreground font-medium')}
        >
          {t({ id: 'mastodon.admin.reports.resolved', defaultMessage: 'Resolved' })}
        </Link>
        {(accountId || targetAccountId) && (
          <Link
            to={withFilter({ account_id: undefined, target_account_id: undefined })}
            className={cn(pill, 'ml-auto')}
          >
            {targetAccountId ? t({ id: 'eunha.admin.reports.about_one_account', defaultMessage: 'About one account' }) : t({ id: 'eunha.admin.reports.by_one_account', defaultMessage: 'By one account' })} · {t({ id: 'emoji_button.clear', defaultMessage: 'Clear' })}
          </Link>
        )}
      </div>
      <AdminError error={feed.error} />
      {feed.items === null && !feed.error && (
        <TableSkeleton rows={8} columns={5} />
      )}
      {!!feed.items?.length && (
        <AdminTable
          actions={false}
          columns={[
            { label: t({ id: 'mastodon.admin.email_subscriptions.accounts.account', defaultMessage: 'Account' }) },
            { label: t({ id: 'mastodon.admin.reports.category', defaultMessage: 'Category' }), className: 'hidden @2xl:table-cell' },
            { label: t({ id: 'mastodon.simple_form.labels.ip_block.comment', defaultMessage: 'Comment' }), className: 'hidden @2xl:table-cell' },
            { label: t({ id: 'mastodon.admin.reports.reported_by', defaultMessage: 'Reported by' }), className: 'hidden @2xl:table-cell' },
            { label: t({ id: 'mastodon.sessions.date', defaultMessage: 'Date' }), className: 'hidden @2xl:table-cell' },
          ]}
        >
          {feed.items.map((r) => <ReportTableRow key={r.id} report={r} />)}
        </AdminTable>
      )}
      {feed.items?.length === 0 && (
        <p className="text-muted-foreground text-sm">
          {resolved ? t({ id: 'eunha.admin.reports.no_resolved_reports', defaultMessage: 'No resolved reports.' }) : t({ id: 'eunha.admin.reports.nothing_to_review_all_reports_are', defaultMessage: 'Nothing to review. All reports are resolved.' })}
        </p>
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
