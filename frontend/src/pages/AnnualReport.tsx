import { useCallback, useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { toast } from 'sonner'

import { getCachedInstance } from '../api.ts'
import { beginLogin, getToken } from '../auth.ts'
import { getMeAccount } from '../me.ts'
import {
  annualReport,
  annualReportState,
  generateAnnualReport,
  type AnnualReportState,
} from '@/lib/annual-report.ts'
import { errorMessage } from '@/lib/utils.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { PageHeader } from '@/components/page-header.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card.tsx'
import { DetailSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'
import { ReportContent, type SharedData } from './Wrapstodon.tsx'

type Loaded =
  | { kind: 'loading' }
  | { kind: 'state'; state: Exclude<AnnualReportState, 'available'>; retry: number | null }
  | { kind: 'report'; data: SharedData }
  | { kind: 'error'; message: string }

/**
 * A member's own Wrapstodon, which the account menu leads to while there is
 * one to have: Mastodon's annual report modal (`AnnualReportMenuItem`,
 * #42256). An eligible member builds it here, waits while it is generated,
 * and then reads it as its shared page draws it.
 */
export default function AnnualReport() {
  const { year: yearParam = '' } = useParams()
  const year = Number.parseInt(yearParam, 10)
  const token = getToken()
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' })
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    if (!token) return
    if (!Number.isFinite(year)) {
      setLoaded({ kind: 'state', state: 'ineligible', retry: null })
      return
    }
    try {
      const { state, retry } = await annualReportState(token, year)
      if (state !== 'available') {
        setLoaded({ kind: 'state', state, retry })
        return
      }
      const reports = await annualReport(token, year)
      setLoaded({
        kind: 'report',
        data: {
          ...(reports as SharedData),
          domain: getCachedInstance()?.domain ?? window.location.host,
          me: getMeAccount()?.id,
        },
      })
    } catch (e) {
      setLoaded({ kind: 'error', message: errorMessage(e) })
    }
  }, [token, year])

  useEffect(() => {
    void load()
  }, [load])

  // While it is generated, ask again as `Mastodon-Async-Refresh` says to.
  useEffect(() => {
    if (loaded.kind !== 'state' || loaded.state !== 'generating') return
    const timer = window.setTimeout(() => void load(), (loaded.retry ?? 2) * 1000)
    return () => window.clearTimeout(timer)
  }, [loaded, load])

  const build = async () => {
    if (!token || busy) return
    setBusy(true)
    try {
      await generateAnnualReport(token, year)
      await load()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const title = t({ id: 'eunha.wrapstodon.title', defaultMessage: 'Wrapstodon {year}' }, { year: yearParam })

  return (
    <div className="page-frame">
      <TopBar />
      {/* A report carries its own heading. */}
      {loaded.kind !== 'report' && <PageHeader title={title} />}
      {!token && (
        <Button onClick={() => void beginLogin()}>
          {t({ id: 'mastodon.user_mailer.welcome.sign_in_action', defaultMessage: 'Sign in' })}
        </Button>
      )}
      {token && loaded.kind === 'loading' && <DetailSkeleton />}
      {loaded.kind === 'error' && <p className="text-destructive text-sm">{loaded.message}</p>}
      {loaded.kind === 'report' && <ReportContent data={loaded.data} />}
      {loaded.kind === 'state' && loaded.state === 'ineligible' && (
        <p className="text-muted-foreground text-sm">
          {t({ id: 'eunha.annual_report.ineligible', defaultMessage: 'There is no Wrapstodon {year} for your account.' }, { year: yearParam })}
        </p>
      )}
      {loaded.kind === 'state' && loaded.state !== 'ineligible' && (
        <Card>
          <CardHeader>
            <CardTitle>
              {t({ id: 'annual_report.announcement.title', defaultMessage: 'Wrapstodon {year} has arrived' }, { year: yearParam })}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm">
              {t({ id: 'annual_report.announcement.description', defaultMessage: 'Discover more about your engagement on Mastodon over the past year.' })}
            </p>
            {loaded.state === 'generating' ? (
              <p className="text-muted-foreground text-sm" role="status">
                {t({ id: 'eunha.annual_report.generating', defaultMessage: 'Building your Wrapstodon…' })}
              </p>
            ) : (
              <Button disabled={busy} onClick={() => void build()}>
                {t({ id: 'annual_report.announcement.action_build', defaultMessage: 'Build my Wrapstodon' })}
              </Button>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  )
}
