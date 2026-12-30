import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'

import { listRoles, type AdminRole } from '../../admin-server-api.ts'
import {
  deleteAd,
  listAdminAds,
  setAdPaused,
  updateAdSettings,
  type AdminAd,
  type AdSettings,
  type AdStatus,
} from '../../ads-api.ts'
import { getToken } from '../../auth.ts'
import { errorMessage } from '@/lib/utils.ts'
import { AdminError, AdminLayout } from '@/components/admin/admin-layout.tsx'
import { ConfirmButton, formatDate } from '@/components/admin/admin-common.tsx'
import { Badge } from '@/components/ui/badge.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Checkbox } from '@/components/ui/checkbox.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Label } from '@/components/ui/label.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table.tsx'
import { RowsSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

/** Reports past this many per 1,000 times shown mark an ad. */
const MANY_REPORTS = 2

const STATUS: Record<AdStatus, { label: () => string; variant: 'default' | 'secondary' | 'outline' }> = {
  running: { label: () => t({ id: 'eunha.admin.ads.status_running', defaultMessage: 'Running' }), variant: 'default' },
  paused: { label: () => t({ id: 'eunha.admin.ads.status_paused', defaultMessage: 'Paused' }), variant: 'secondary' },
  scheduled: { label: () => t({ id: 'eunha.admin.ads.status_scheduled', defaultMessage: 'Scheduled' }), variant: 'outline' },
  ended: { label: () => t({ id: 'eunha.admin.ads.status_ended', defaultMessage: 'Ended' }), variant: 'outline' },
  finished: { label: () => t({ id: 'eunha.admin.ads.status_finished', defaultMessage: 'Shown in full' }), variant: 'outline' },
}

/** `count` per 1,000 of `shown`, to one decimal, or a dash before any. */
function perThousand(count: number, shown: number): string {
  if (shown === 0) return '—'
  return ((count * 1000) / shown).toLocaleString(undefined, { maximumFractionDigits: 1, minimumFractionDigits: 1 })
}

function SettingsCard({ settings, onSaved }: { settings: AdSettings; onSaved: (s: AdSettings) => void }) {
  const token = getToken() ?? ''
  const [roles, setRoles] = useState<AdminRole[]>([])
  const [firstAfter, setFirstAfter] = useState(String(settings.timeline_first_after))
  const [every, setEvery] = useState(String(settings.timeline_every))
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    listRoles(token)
      .then((list) => setRoles(list.filter((r) => !r.everyone)))
      .catch(() => {})
  }, [token])

  const save = async (change: Partial<AdSettings>) => {
    setSaving(true)
    try {
      onSaved(await updateAdSettings(token, change))
      toast.success(t({ id: 'eunha.admin.ads.settings_saved', defaultMessage: 'Ad settings saved.' }))
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const toggleRole = (id: string, on: boolean) =>
    void save({
      exempt_role_ids: on
        ? [...settings.exempt_role_ids, id]
        : settings.exempt_role_ids.filter((r) => r !== id),
    })

  return (
    <section className="grid gap-5 rounded-xl border p-4 md:grid-cols-3">
      <div className="space-y-1.5">
        <Label className="font-semibold">
          <Switch
            checked={settings.timeline_enabled}
            disabled={saving}
            onCheckedChange={(timeline_enabled) => void save({ timeline_enabled })}
          />
          {t({ id: 'eunha.admin.ads.show_timeline_ads', defaultMessage: 'Show timeline ads' })}
        </Label>
        <p className="text-muted-foreground text-xs">
          {t({ id: 'eunha.admin.ads.show_timeline_ads_hint', defaultMessage: 'Between the posts of a timeline.' })}
        </p>
        <Label className="pt-1.5 font-semibold">
          <Switch
            checked={settings.sidebar_enabled}
            disabled={saving}
            onCheckedChange={(sidebar_enabled) => void save({ sidebar_enabled })}
          />
          {t({ id: 'eunha.admin.ads.show_sidebar_ads', defaultMessage: 'Show sidebar ads' })}
        </Label>
        <p className="text-muted-foreground text-xs">
          {t({
            id: 'eunha.admin.ads.show_sidebar_ads_hint',
            defaultMessage: 'In the right sidebar, one at a time, on windows wide enough to have one.',
          })}
        </p>
        <p className="text-muted-foreground text-xs">
          {t({
            id: 'eunha.admin.ads.show_ads_hint',
            defaultMessage: 'Both are off until you turn them on. Only this web client shows ads; apps and other servers never see them.',
          })}
        </p>
      </div>
      <div className="space-y-1.5">
        <p className="text-sm font-semibold">{t({ id: 'eunha.admin.ads.exempt_roles', defaultMessage: 'Roles that see no ads' })}</p>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {roles.map((role) => (
            <Label key={role.id} className="text-sm font-normal wrap-anywhere">
              <Checkbox
                checked={settings.exempt_role_ids.includes(role.id)}
                disabled={saving}
                onCheckedChange={(on) => toggleRole(role.id, on === true)}
              />
              {role.name}
            </Label>
          ))}
          {roles.length === 0 && (
            <span className="text-muted-foreground text-xs">
              {t({ id: 'eunha.admin.ads.no_roles', defaultMessage: 'This server has no roles yet.' })}
            </span>
          )}
        </div>
      </div>
      <form
        className="space-y-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          void save({ timeline_first_after: Number(firstAfter), timeline_every: Number(every) })
        }}
      >
        <p className="text-sm font-semibold">{t({ id: 'eunha.admin.ads.how_often_timeline', defaultMessage: 'How often in timelines' })}</p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label htmlFor="ads-first-after" className="text-xs font-normal">
              {t({ id: 'eunha.admin.ads.first_after', defaultMessage: 'First ad after' })}
            </Label>
            <Input id="ads-first-after" type="number" min={2} max={50} value={firstAfter} onChange={(e) => setFirstAfter(e.target.value)} className="w-20" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="ads-every" className="text-xs font-normal">
              {t({ id: 'eunha.admin.ads.every', defaultMessage: 'Then one every' })}
            </Label>
            <Input id="ads-every" type="number" min={5} max={100} value={every} onChange={(e) => setEvery(e.target.value)} className="w-20" />
          </div>
          <Button type="submit" size="sm" variant="outline" disabled={saving}>
            {t({ id: 'eunha.admin.ads.save', defaultMessage: 'Save' })}
          </Button>
        </div>
        <p className="text-muted-foreground text-xs">{t({ id: 'eunha.admin.ads.counted_in_posts', defaultMessage: 'Counted in posts.' })}</p>
      </form>
    </section>
  )
}

/**
 * Ads: what the web client shows between posts and in its right sidebar. eunha's own,
 * under `manage_settings` as the server's other settings are.
 */
export default function Ads() {
  const token = getToken() ?? ''
  const [data, setData] = useState<{ settings: AdSettings; ads: AdminAd[] } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = () => {
    if (!token) return
    listAdminAds(token)
      .then((d) => {
        setData(d)
        setError(null)
      })
      .catch((e) => setError(errorMessage(e)))
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [token])

  const pause = async (ad: AdminAd) => {
    try {
      await setAdPaused(token, ad.id, !ad.paused)
      load()
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const openReports = data?.ads.reduce((sum, ad) => sum + ad.totals.open_reports, 0) ?? 0

  return (
    <AdminLayout
      title={t({ id: 'eunha.admin.ads.title', defaultMessage: 'Ads' })}
      permission="manage_settings"
      actions={
        <>
          <Button render={<Link to="/admin/ads/reports" />} size="sm" variant="outline">
            {t({ id: 'mastodon.admin.reports.title', defaultMessage: 'Reports' })}
            {openReports > 0 && <Badge variant="destructive">{openReports.toLocaleString()}</Badge>}
          </Button>
          <Button render={<Link to="/admin/ads/new" />} size="sm">
            {t({ id: 'eunha.admin.ads.new', defaultMessage: 'New ad' })}
          </Button>
        </>
      }
    >
      <AdminError error={error} />
      {data === null && !error && <RowsSkeleton action />}
      {data && (
        <div className="space-y-6">
          <SettingsCard settings={data.settings} onSaved={(settings) => setData({ ...data, settings })} />
          <section className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-semibold">{t({ id: 'eunha.admin.ads.campaigns', defaultMessage: 'Ads' })}</h2>
              <span className="text-muted-foreground text-xs">
                {t({ id: 'eunha.admin.ads.last_30_days', defaultMessage: 'Totals for the last 30 days' })}
              </span>
            </div>
            {data.ads.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t({ id: 'eunha.admin.ads.empty', defaultMessage: 'No ads yet.' })}
              </p>
            ) : (
              <div className="overflow-x-auto rounded-xl border">
                <Table className="text-sm tabular-nums">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t({ id: 'eunha.admin.ads.ad', defaultMessage: 'Ad' })}</TableHead>
                      <TableHead>{t({ id: 'eunha.admin.ads.placement', defaultMessage: 'Placement' })}</TableHead>
                      <TableHead>{t({ id: 'eunha.admin.ads.status', defaultMessage: 'Status' })}</TableHead>
                      <TableHead>{t({ id: 'eunha.admin.ads.runs', defaultMessage: 'Runs' })}</TableHead>
                      <TableHead className="text-right">{t({ id: 'eunha.admin.ads.shown', defaultMessage: 'Shown' })}</TableHead>
                      <TableHead className="text-right">{t({ id: 'eunha.admin.ads.clicks', defaultMessage: 'Clicks' })}</TableHead>
                      <TableHead className="text-right">{t({ id: 'eunha.admin.ads.hidden_per_1000', defaultMessage: 'Hidden per 1,000' })}</TableHead>
                      <TableHead className="text-right">{t({ id: 'eunha.admin.ads.reports_per_1000', defaultMessage: 'Reports per 1,000' })}</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.ads.map((ad) => {
                      const status = STATUS[ad.status]
                      const many = ad.totals.shown > 0 && (ad.totals.reported * 1000) / ad.totals.shown > MANY_REPORTS
                      return (
                        <TableRow key={ad.id}>
                          <TableCell className="max-w-64">
                            <Link to={`/admin/ads/${ad.id}/edit`} className="font-semibold">
                              {ad.advertiser}
                            </Link>
                            <div className="text-muted-foreground truncate text-xs">{ad.link.title}</div>
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            {ad.placement === 'sidebar'
                              ? t({ id: 'eunha.admin.ads.placement_sidebar', defaultMessage: 'Sidebar' })
                              : t({ id: 'eunha.admin.ads.placement_timeline', defaultMessage: 'Timeline' })}
                          </TableCell>
                          <TableCell>
                            <Badge variant={status.variant}>{status.label()}</Badge>
                          </TableCell>
                          <TableCell className="text-xs whitespace-nowrap">
                            {ad.starts_at || ad.ends_at
                              ? `${ad.starts_at ? formatDate(ad.starts_at) : '…'} – ${ad.ends_at ? formatDate(ad.ends_at) : '…'}`
                              : t({ id: 'eunha.admin.ads.ongoing', defaultMessage: 'Ongoing' })}
                          </TableCell>
                          <TableCell className="text-right">{ad.totals.shown.toLocaleString()}</TableCell>
                          <TableCell className="text-right">{ad.totals.clicked.toLocaleString()}</TableCell>
                          <TableCell className="text-right">{perThousand(ad.totals.hidden, ad.totals.shown)}</TableCell>
                          <TableCell className="text-right">
                            {perThousand(ad.totals.reported, ad.totals.shown)}
                            {many && (
                              <Badge variant="destructive" className="ml-2">
                                {t({ id: 'eunha.admin.ads.many_reports', defaultMessage: 'Many reports' })}
                              </Badge>
                            )}
                            {ad.totals.open_reports > 0 && (
                              <Link to={`/admin/ads/reports?ad_id=${ad.id}`} className="text-primary block text-xs whitespace-nowrap hover:underline">
                                {t({ id: 'eunha.admin.ads.open_reports', defaultMessage: '{count, plural, one {# open report} other {# open reports}}' }, { count: ad.totals.open_reports })}
                              </Link>
                            )}
                          </TableCell>
                          <TableCell className="text-right whitespace-nowrap">
                            {(ad.status === 'running' || ad.status === 'paused' || ad.status === 'scheduled') && (
                              <Button size="xs" variant="outline" onClick={() => void pause(ad)}>
                                {ad.paused
                                  ? t({ id: 'eunha.admin.ads.resume', defaultMessage: 'Resume' })
                                  : t({ id: 'eunha.admin.ads.pause', defaultMessage: 'Pause' })}
                              </Button>
                            )}{' '}
                            <ConfirmButton
                              size="xs"
                              title={t({ id: 'eunha.admin.ads.delete_title', defaultMessage: 'Delete this ad?' })}
                              description={t({ id: 'eunha.admin.ads.delete_description', defaultMessage: 'It stops showing at once, and its totals and reports go with it.' })}
                              confirmLabel={t({ id: 'eunha.admin.ads.delete', defaultMessage: 'Delete' })}
                              onConfirm={async () => {
                                await deleteAd(token, ad.id)
                                toast.success(t({ id: 'eunha.admin.ads.deleted', defaultMessage: 'Ad deleted.' }))
                                load()
                              }}
                            >
                              {t({ id: 'eunha.admin.ads.delete', defaultMessage: 'Delete' })}
                            </ConfirmButton>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
            <p className="text-muted-foreground text-xs">
              {t(
                {
                  id: 'eunha.admin.ads.counting_note',
                  defaultMessage:
                    'Only daily totals are kept, never who saw or clicked an ad. An ad is marked when reports pass {count} per 1,000 times shown.',
                },
                { count: MANY_REPORTS },
              )}
            </p>
          </section>
        </div>
      )}
    </AdminLayout>
  )
}
