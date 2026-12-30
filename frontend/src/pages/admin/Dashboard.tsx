import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { FormattedMessage } from 'react-intl'
import { Link } from 'react-router-dom'

import {
  can,
  getDimensions,
  getMeasures,
  getRetention,
  listActionLogs,
  type ActionLog,
  type Cohort,
  type Dimension,
  type Measure,
  type Permission,
} from '../../admin-api.ts'
import { getDashboard } from '../../admin-server-api.ts'
import { getToken } from '../../auth.ts'
import { AdminError, AdminLayout, useHosted, useRolePermissions } from '@/components/admin/admin-layout.tsx'
import { ActionLogEntry } from '@/components/admin/action-log-entry.tsx'
import { Card, CardContent } from '@/components/ui/card.tsx'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group.tsx'
import { Skeleton } from '@/components/ui/skeleton.tsx'
import { ActionLogSkeleton } from '@/components/skeletons.tsx'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table.tsx'
import { calendarDay } from '@/lib/date.ts'
import { useKeptState } from '@/lib/kept-state.ts'
import { currentLocale, t } from '@/i18n.tsx'
import { cn, errorMessage } from '@/lib/utils.ts'

// Mastodon's dashboard, in its order: the five counters, then the dimensions.
const MEASURES: { key: string; label: string; href?: string }[] = [
  { key: 'new_users', get label() { return t({ id: 'admin.dashboard.retention.cohort_size', defaultMessage: 'New users' }) } },
  { key: 'active_users', get label() { return t({ id: 'server_banner.active_users_title', defaultMessage: 'Active users' }) } },
  { key: 'interactions', get label() { return t({ id: 'eunha.admin.dashboard.interactions', defaultMessage: 'Interactions' }) } },
  { key: 'opened_reports', get label() { return t({ id: 'eunha.admin.dashboard.reports_opened', defaultMessage: 'Reports opened' }) }, href: '/admin/reports' },
  { key: 'resolved_reports', get label() { return t({ id: 'eunha.admin.dashboard.reports_resolved', defaultMessage: 'Reports resolved' }) }, href: '/admin/reports?resolved=true' },
]

/** `server` marks what a hosted instance's administrators are not shown. */
const DIMENSIONS: { key: string; label: string; server?: true }[] = [
  { key: 'sources', get label() { return t({ id: 'mastodon.admin.dashboard.sources', defaultMessage: 'Sign-up sources' }) } },
  { key: 'languages', get label() { return t({ id: 'mastodon.admin.dashboard.top_languages', defaultMessage: 'Top active languages' }) } },
  { key: 'servers', get label() { return t({ id: 'mastodon.admin.dashboard.top_servers', defaultMessage: 'Top active servers' }) } },
  { key: 'software_versions', get label() { return t({ id: 'mastodon.admin.dashboard.software', defaultMessage: 'Software' }) }, server: true },
  { key: 'space_usage', get label() { return t({ id: 'mastodon.admin.dashboard.space', defaultMessage: 'Space usage' }) }, server: true },
]

const DAY = 24 * 60 * 60 * 1000

/** The periods the dashboard counts over, in days. */
const PERIODS = [7, 30, 90] as const
type Period = (typeof PERIODS)[number]

type Waiting = Awaited<ReturnType<typeof getDashboard>>

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10)
}

/**
 * A single series across the period: no axes, no legend — the tile's title
 * names it — and a hover target per day that says the date and the value.
 */
function Sparkline({ data, label }: { data: Measure['data']; label: string }) {
  if (data.length < 2) return null
  const values = data.map((d) => Number(d.value) || 0)
  const max = Math.max(1, ...values)
  const w = 100
  const h = 28
  const step = w / (values.length - 1)
  const points = values.map((v, i) => `${(i * step).toFixed(2)},${(h - 2 - (v / max) * (h - 4)).toFixed(2)}`)
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className="text-primary h-8 w-full"
      role="img"
      aria-label={t({ id: 'eunha.admin.dashboard.per_day', defaultMessage: '{label} per day' }, { label })}
    >
      <polyline
        points={points.join(' ')}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      {data.map((d, i) => (
        <rect
          key={d.date}
          x={Math.max(0, i * step - step / 2)}
          y={0}
          width={step}
          height={h}
          fill="transparent"
        >
          <title>
            {calendarDay(d.date)}: {d.value}
          </title>
        </rect>
      ))}
    </svg>
  )
}

function MeasureTile({
  measure,
  label,
  href,
  loading,
}: {
  measure?: Measure
  label: string
  href?: string
  loading: boolean
}) {
  const total = measure ? Number(measure.total) : null
  const previous = measure?.previous_total !== undefined ? Number(measure.previous_total) : null
  const change =
    total !== null && previous !== null && previous > 0
      ? Math.round(((total - previous) / previous) * 100)
      : null
  const inner = (
    <Card className="h-full py-3">
      <CardContent className="space-y-1 px-3">
        <div className="text-muted-foreground text-xs font-medium">{label}</div>
        <div className="flex items-baseline gap-2">
          {loading ? (
            <Skeleton className="h-8 w-16" />
          ) : (
            <span className="text-2xl font-semibold tabular-nums">
              {measure ? (measure.human_value ?? measure.total) : '—'}
            </span>
          )}
          {change !== null && (
            <span className="text-muted-foreground text-xs tabular-nums">
              {change > 0 ? '+' : ''}
              {change}%
            </span>
          )}
        </div>
        {loading ? <Skeleton className="h-8 w-full" /> : measure && <Sparkline data={measure.data} label={label} />}
      </CardContent>
    </Card>
  )
  return href ? (
    <Link to={href} className="no-underline">
      {inner}
    </Link>
  ) : (
    inner
  )
}

function RankSkeleton() {
  return (
    <div aria-hidden className="space-y-1.5">
      {['w-24', 'w-16', 'w-20', 'w-14'].map((width) => (
        <div key={width} className="space-y-0.5">
          <div className="flex h-4 items-center justify-between">
            <Skeleton className={`h-3 ${width}`} />
            <Skeleton className="h-3 w-6" />
          </div>
          <Skeleton className="h-1 w-full" />
        </div>
      ))}
    </div>
  )
}

/** A dimension as a ranked list, each row's bar its share of the largest. */
function DimensionCard({
  dimension,
  label,
  loading,
}: {
  dimension?: Dimension
  label: string
  loading: boolean
}) {
  const rows = dimension?.data ?? []
  const max = Math.max(1, ...rows.map((r) => Number(r.value) || 0))
  return (
    <Card className="py-3">
      <CardContent className="space-y-2 px-3">
        <h2 className="text-sm font-semibold">{label}</h2>
        {loading && <RankSkeleton />}
        {!loading && rows.length === 0 && <p className="text-muted-foreground text-xs">{t({ id: 'eunha.admin.dashboard.no_data', defaultMessage: 'No data' })}</p>}
        {rows.length > 0 && (
          <ul className="space-y-1.5">
            {rows.map((r) => (
              <li key={r.key} className="space-y-0.5" title={`${r.human_key}: ${r.human_value ?? r.value}`}>
                <div className="flex justify-between gap-2 text-xs">
                  <span className="truncate">{r.human_key}</span>
                  <span className="text-muted-foreground shrink-0 tabular-nums">
                    {r.human_value ?? r.value}
                  </span>
                </div>
                <div className="bg-muted h-1 rounded-full">
                  <div
                    className="bg-primary h-1 rounded-full"
                    style={{ width: `${((Number(r.value) || 0) / max) * 100}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

/** Monthly cohorts: how many who signed up in a month were still active later. */
function RetentionTable({ cohorts }: { cohorts: Cohort[] }) {
  if (cohorts.length === 0) return null
  const width = Math.max(...cohorts.map((c) => c.data.length))
  return (
    <Card className="py-3">
      <CardContent className="space-y-2 px-3">
        <h2 className="text-sm font-semibold">{t({ id: 'eunha.admin.dashboard.user_retention', defaultMessage: 'User retention' })}</h2>
        <Table className="text-xs tabular-nums">
          <TableHeader>
            <TableRow>
              <TableHead>{t({ id: 'admin.dashboard.retention.cohort', defaultMessage: 'Sign-up month' })}</TableHead>
              <TableHead className="text-right">{t({ id: 'eunha.admin.dashboard.users', defaultMessage: 'Users' })}</TableHead>
              {Array.from({ length: width }, (_, i) => (
                <TableHead key={i} className="text-right">
                  {i}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {cohorts.map((c) => (
              <TableRow key={c.period}>
                <TableCell>
                  {new Date(c.period).toLocaleDateString(currentLocale(), {
                    year: 'numeric',
                    month: 'short',
                  })}
                </TableCell>
                <TableCell className="text-right">{c.data[0]?.value ?? 0}</TableCell>
                {Array.from({ length: width }, (_, i) => {
                  const d = c.data[i]
                  return (
                    <TableCell
                      key={i}
                      className="text-right"
                      title={d ? `${d.value} users (${Math.round(d.rate * 100)}%)` : undefined}
                      style={
                        d
                          ? {
                              backgroundColor: `color-mix(in oklab, var(--primary) ${Math.round(d.rate * 60)}%, transparent)`,
                            }
                          : undefined
                      }
                    >
                      {d ? `${Math.round(d.rate * 100)}%` : ''}
                    </TableCell>
                  )
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  )
}

/**
 * Mastodon's admin dashboard on `POST /api/v1/admin/measures`, `/dimensions`
 * and `/retention`, over the last 30 days, with what is waiting for a
 * moderator above it.
 */
export default function Dashboard() {
  const token = getToken()
  const permissions = useRolePermissions() ?? 0
  const hosted = useHosted()
  const [measures, setMeasures] = useState<Measure[]>([])
  const [dimensions, setDimensions] = useState<Dimension[]>([])
  const [cohorts, setCohorts] = useState<Cohort[]>([])
  // As last known, or nothing until the server says.
  const [waiting, setWaiting] = useKeptState<Waiting | null>('dashboard', null)
  const [waitingFailed, setWaitingFailed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadingMeasures, setLoadingMeasures] = useState(true)
  const [loadingDimensions, setLoadingDimensions] = useState(true)
  const [period, setPeriod] = useState<Period>(30)
  const [logs, setLogs] = useState<ActionLog[] | null>(null)
  const auditLog = can(permissions, 'view_audit_log')

  useEffect(() => {
    if (!token) return
    let cancelled = false
    const end = new Date()
    const start = new Date(end.getTime() - (period - 1) * DAY)
    setLoadingMeasures(true)
    setLoadingDimensions(true)
    getMeasures(token, MEASURES.map((m) => m.key), isoDate(start), isoDate(end))
      .then((m) => { if (!cancelled) setMeasures(m) })
      .catch((e) => { if (!cancelled) setError(errorMessage(e)) })
      .finally(() => { if (!cancelled) setLoadingMeasures(false) })
    getDimensions(token, DIMENSIONS.map((d) => d.key), isoDate(start), isoDate(end))
      .then((d) => { if (!cancelled) setDimensions(d) })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoadingDimensions(false) })
    return () => {
      cancelled = true
    }
  }, [token, period])

  // The audit log's latest few, for the side.
  useEffect(() => {
    if (!token || !auditLog) return
    let cancelled = false
    ;(async () => {
      for await (const page of listActionLogs(token, {})) {
        if (!cancelled) setLogs(page.slice(0, 5))
        break
      }
    })().catch(() => { if (!cancelled) setLogs([]) })
    return () => {
      cancelled = true
    }
  }, [token, auditLog])

  useEffect(() => {
    if (!token) return
    const end = new Date()
    const retentionStart = new Date(end.getFullYear(), end.getMonth() - 5, 1)
    getRetention(token, isoDate(retentionStart), isoDate(end), 'month')
      .then(setCohorts)
      .catch(() => {})
  }, [token])

  // `Admin::DashboardController#index`: what waits for a moderator, each
  // shown to a role that may act on it, and the server health checks that
  // want attention.
  useEffect(() => {
    if (!token) return
    getDashboard(token)
      .then(setWaiting)
      .catch(() => setWaitingFailed(true))
  }, [token, setWaiting])

  const pending = ([
    {
      label: t({ id: 'eunha.admin.dashboard.pending_reports', defaultMessage: 'Pending reports' }),
      count: waiting?.pending_reports_count,
      href: '/admin/reports',
      permission: 'manage_reports',
    },
    {
      label: t({ id: 'eunha.admin.dashboard.pending_users', defaultMessage: 'Pending users' }),
      count: waiting?.pending_users_count,
      href: '/admin/accounts?status=pending',
      permission: 'manage_users',
    },
    {
      label: t({ id: 'eunha.admin.dashboard.pending_hashtags', defaultMessage: 'Pending hashtags' }),
      count: waiting?.pending_tags_count,
      href: '/admin/trends/tags',
      permission: 'manage_taxonomies',
    },
    {
      label: t({ id: 'eunha.admin.dashboard.pending_appeals', defaultMessage: 'Pending appeals' }),
      count: waiting?.pending_appeals_count,
      href: '/admin/disputes/appeals',
      permission: 'manage_appeals',
    },
  ] satisfies { label: string; count: number | undefined; href: string; permission: Permission }[]).filter((r) =>
    can(permissions, r.permission),
  )
  const pendingChecks = waiting?.pending_server_checks ?? 0
  // What is under something of unknown height is not seen before it is known:
  // the health card over the latest actions and, on a narrower window, those
  // over the figures.
  const checked = !!waiting || waitingFailed
  const settled = checked && (!auditLog || logs !== null)

  const byKey = <T extends { key: string }>(list: T[], key: string) =>
    list.find((x) => x.key === key)

  const health = pendingChecks > 0 && (
    <p className="text-sm">
      {hosted ? (
        // A hosted instance has no server health page; the one check it
        // runs is that there are rules.
        <FormattedMessage
          id="eunha.admin.dashboard.no_rules"
          defaultMessage="You haven't defined any server rules. <link>Manage server rules</link>"
          values={{ link: (chunks) => <Link to="/admin/rules">{chunks}</Link> }}
        />
      ) : (
        <FormattedMessage
          id="eunha.admin.dashboard.pending_server_checks"
          defaultMessage="{count, plural, one {There is <strong>#</strong> pending issue with the server.} other {There are <strong>#</strong> pending issues with the server.}} Go to the <link>Server health page</link> to see more details."
          values={{
            count: pendingChecks,
            strong: (chunks) => <strong>{chunks}</strong>,
            link: (chunks) => <Link to="/admin/server_checks">{chunks}</Link>,
          }}
        />
      )}
    </p>
  )

  const periodPicker = (
    <ToggleGroup
      variant="outline"
      size="sm"
      value={[String(period)]}
      onValueChange={(v: string[]) => { if (v[0]) setPeriod(Number(v[0]) as Period) }}
      aria-label={t({ id: 'eunha.admin.dashboard.period', defaultMessage: 'Period' })}
    >
      {PERIODS.map((p) => (
        <ToggleGroupItem key={p} value={String(p)}>
          {t({ id: 'eunha.admin.dashboard.days', defaultMessage: '{days} days' }, { days: p })}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )

  return (
    <AdminLayout title={t({ id: 'mastodon.admin.dashboard.title', defaultMessage: 'Dashboard' })} permission="view_dashboard" actions={periodPicker}>
      <AdminError error={error} />
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
        <div className={cn('min-w-0 space-y-4', !settled && 'max-xl:invisible')}>
          <p className="text-muted-foreground text-xs">
            {t({ id: 'eunha.admin.dashboard.last_days', defaultMessage: 'Last {days} days, against the {days} before.' }, { days: period })}
          </p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {MEASURES.map((m) => (
              <MeasureTile
                key={m.key}
                measure={byKey(measures, m.key)}
                label={m.label}
                href={m.href}
                loading={loadingMeasures}
              />
            ))}
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {DIMENSIONS.filter((d) => !(d.server && hosted)).map((d) => (
              <DimensionCard
                key={d.key}
                dimension={byKey(dimensions, d.key)}
                label={d.label}
                loading={loadingDimensions}
              />
            ))}
          </div>
          <RetentionTable cohorts={cohorts} />
        </div>

        {/* What wants a moderator, beside the figures; above them on a
            narrower window, as what to do comes before how things stand. */}
        <aside aria-label={t({ id: 'eunha.admin.dashboard.waiting', defaultMessage: 'Waiting for review' })} className="order-first space-y-4 xl:order-none">
          {pending.length > 0 && (waiting || !waitingFailed) && (
            <Card className="gap-1 py-3">
              <CardContent className="px-3">
                <h2 className="mb-1 text-sm font-semibold">
                  {t({ id: 'eunha.admin.dashboard.waiting', defaultMessage: 'Waiting for review' })}
                </h2>
                <ul>
                  {pending.map((p) => (
                    <li key={p.label}>
                      <Link
                        to={p.href}
                        className="hover:bg-muted/60 -mx-2 flex min-h-9 items-center gap-2 rounded-md px-2 text-sm no-underline"
                      >
                        <span className="flex-1">{p.label}</span>
                        {p.count === undefined ? (
                          <Skeleton aria-hidden className="h-3 w-4" />
                        ) : (
                          <span className={p.count === 0 ? 'text-muted-foreground tabular-nums' : 'text-primary font-semibold tabular-nums'}>
                            {p.count}
                          </span>
                        )}
                      </Link>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
          {health && (
            <Card className="border-amber-500/50 py-3">
              <CardContent className="px-3">{health}</CardContent>
            </Card>
          )}
          {auditLog && (
            <Card className={cn('gap-1 py-3', !checked && 'invisible')}>
              <CardContent className="px-3">
                <h2 className="mb-1 text-sm font-semibold">
                  {t({ id: 'eunha.admin.dashboard.recent_actions', defaultMessage: 'Recent actions' })}
                </h2>
                {logs === null && <div className="-mx-2.5"><ActionLogSkeleton /></div>}
                {logs?.length === 0 && (
                  <p className="text-muted-foreground text-xs">{t({ id: 'eunha.admin.dashboard.no_data', defaultMessage: 'No data' })}</p>
                )}
                <div className="-mx-2.5">
                  {logs?.map((log) => <ActionLogEntry key={log.id} log={log} />)}
                </div>
                <Link to="/admin/action_logs" className="text-primary mt-1 inline-flex items-center gap-0.5 text-sm no-underline hover:underline">
                  {t({ id: 'mastodon.admin.action_logs.title', defaultMessage: 'Audit log' })}
                  <ChevronRight className="size-3.5" aria-hidden />
                </Link>
              </CardContent>
            </Card>
          )}
        </aside>
      </div>
    </AdminLayout>
  )
}
