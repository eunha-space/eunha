import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'

import { listAdReports, setAdReportResolved, type AdReport } from '../../ads-api.ts'
import { getToken } from '../../auth.ts'
import { useInfinitePaginator } from '../../hooks/use-infinite-paginator.ts'
import { AdminError, AdminLayout } from '@/components/admin/admin-layout.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { RelativeTime } from '@/components/relative-time.tsx'
import { RowsSkeleton } from '@/components/skeletons.tsx'
import { Badge } from '@/components/ui/badge.tsx'
import { Button } from '@/components/ui/button.tsx'
import { t } from '@/i18n.tsx'
import { AD_REPORT_REASONS } from '@/lib/ad-report-reasons.ts'
import { cn, errorMessage } from '@/lib/utils.ts'

function ReportRow({ report, token, onDone }: { report: AdReport; token: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  const resolved = report.action_taken_at !== null
  const act = async () => {
    setBusy(true)
    try {
      await setAdReportResolved(token, report.id, !resolved)
      onDone()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className="flex flex-wrap items-start gap-3 p-4">
      <div className="min-w-0 flex-1 basis-64 space-y-1.5 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Link to={`/admin/ads/${report.ad.id}/edit`} className="font-semibold wrap-anywhere">
            {report.ad.advertiser}
          </Link>
          <Badge variant="secondary">{AD_REPORT_REASONS[report.category] ?? report.category}</Badge>
        </div>
        {report.comment && <p className="wrap-anywhere whitespace-pre-line">{report.comment}</p>}
        <p className="text-muted-foreground text-xs">
          {t({ id: 'mastodon.admin.reports.reported_by', defaultMessage: 'Reported by' })}{' '}
          <Link to={`/@${report.account.acct}`} className="hover:underline">@{report.account.acct}</Link>
          {' · '}
          <RelativeTime value={report.created_at} />
          {report.action_taken_by && (
            <>
              {' · '}
              {t({ id: 'eunha.admin.ad_reports.resolved_by', defaultMessage: 'Resolved by @{acct}' }, { acct: report.action_taken_by.acct })}
            </>
          )}
        </p>
      </div>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void act()}>
        {resolved
          ? t({ id: 'eunha.admin.ad_reports.reopen', defaultMessage: 'Reopen' })
          : t({ id: 'eunha.admin.ad_reports.resolve', defaultMessage: 'Mark as resolved' })}
      </Button>
    </li>
  )
}

const pill =
  'rounded-full px-3 py-1 text-sm text-muted-foreground no-underline hover:bg-muted/60 hover:text-foreground'

/** Members' reports of ads: the open ones first, or of one ad, which is how
 *  the Ads page links here. */
export default function AdReports() {
  const token = getToken() ?? ''
  const [params] = useSearchParams()
  const resolved = params.get('resolved') === 'true'
  const adId = params.get('ad_id') ?? undefined
  const feed = useInfinitePaginator<AdReport>(() => listAdReports(token, { resolved, adId }), [token, resolved, adId])
  // What each report was worked to here: it goes from the list it was in,
  // without a jump back to the list's first page.
  const [worked, setWorked] = useState<Readonly<Record<string, boolean>>>({})
  const reports = feed.items?.filter((r) => (worked[r.id] ?? resolved) === resolved)

  const at = (next: { resolved?: boolean; adId?: string }) => {
    const search = new URLSearchParams()
    if (next.resolved) search.set('resolved', 'true')
    if (next.adId) search.set('ad_id', next.adId)
    return `/admin/ads/reports${search.size ? `?${search}` : ''}`
  }

  return (
    <AdminLayout title={t({ id: 'eunha.admin.ad_reports.title', defaultMessage: 'Ad reports' })} permission="manage_settings">
      <div className="mb-3 flex flex-wrap items-center gap-1">
        <Link to={at({ adId })} className={cn(pill, !resolved && 'bg-muted text-foreground font-medium')}>
          {t({ id: 'mastodon.admin.reports.unresolved', defaultMessage: 'Unresolved' })}
        </Link>
        <Link to={at({ adId, resolved: true })} className={cn(pill, resolved && 'bg-muted text-foreground font-medium')}>
          {t({ id: 'mastodon.admin.reports.resolved', defaultMessage: 'Resolved' })}
        </Link>
        {adId && (
          <Link to={at({ resolved })} className={cn(pill, 'ml-auto')}>
            {t({ id: 'eunha.admin.ad_reports.about_one_ad', defaultMessage: 'About one ad' })} · {t({ id: 'emoji_button.clear', defaultMessage: 'Clear' })}
          </Link>
        )}
      </div>
      <AdminError error={feed.error} />
      {feed.items === null && !feed.error && <RowsSkeleton action />}
      {!!reports?.length && (
        <ul className="divide-y rounded-xl border">
          {reports.map((r) => (
            <ReportRow key={r.id} report={r} token={token} onDone={() => setWorked((all) => ({ ...all, [r.id]: !resolved }))} />
          ))}
        </ul>
      )}
      {reports?.length === 0 && feed.done && (
        <p className="text-muted-foreground text-sm">
          {resolved
            ? t({ id: 'eunha.admin.reports.no_resolved_reports', defaultMessage: 'No resolved reports.' })
            : t({ id: 'eunha.admin.reports.nothing_to_review_all_reports_are', defaultMessage: 'Nothing to review. All reports are resolved.' })}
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
