import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { getActiveAccountId } from '../auth.ts'
import { useInstanceName } from '../hooks/use-instance-name.ts'
import {
  browserPushSupported, disableBrowserPush, dismissPushPrompt, enableBrowserPush, getBrowserPush,
  pushAlertLabels, setBrowserPushAlert, type BrowserPushState,
} from '@/lib/browser-push.ts'
import { fitParticles } from '@/lib/particles.ts'
import { Label } from '@/components/ui/label.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { Button } from '@/components/ui/button.tsx'
import { errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

export function BrowserPushSettings({ token }: { token: string }) {
  const id = getActiveAccountId()
  const name = useInstanceName()
  const [state, setState] = useState<BrowserPushState>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!id || !browserPushSupported()) return
    let active = true
    getBrowserPush(id, token).then((value) => {
      if (active) setState(value)
    }).catch(() => {})
    return () => { active = false }
  }, [id, token])

  if (!id || !name || !state?.available) return null

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    try {
      await action()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      try {
        setState(await getBrowserPush(id, token))
      } catch {
        toast.error(t({ id: 'eunha.browser_push_settings.could_not_check_browser_notifications', defaultMessage: 'Could not check browser notifications' }))
      }
      setBusy(false)
    }
  }

  return (
    <section className="space-y-2 rounded-lg border p-4">
      <h2 className="font-semibold">{t({ id: 'eunha.browser_push_settings.browser_notifications', defaultMessage: 'Browser notifications' })}</h2>
      <p className="text-muted-foreground text-sm">{fitParticles(t({ id: 'eunha.browser_push_settings.receive_alerts_for_this_account_when', defaultMessage: 'Receive alerts for this account when {name} is closed.' }, { name }))}</p>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void run(async () => {
        if (!state.enabled) return enableBrowserPush(id, token)
        // Whoever turns them off is not offered them again.
        dismissPushPrompt(id)
        await disableBrowserPush(id, token)
      })}>
        {state.enabled ? t({ id: 'eunha.browser_push_settings.disable_on_this_browser', defaultMessage: 'Disable on this browser' }) : t({ id: 'eunha.browser_push_settings.enable_on_this_browser', defaultMessage: 'Enable on this browser' })}
      </Button>
      {state.enabled && (Object.keys(pushAlertLabels) as (keyof typeof pushAlertLabels)[]).map((alert) => (
        <Label key={alert} className="text-sm font-normal">
          <Switch checked={state.alerts[alert] ?? false} disabled={busy}
            onCheckedChange={(on) => void run(() => setBrowserPushAlert(token, state, alert, on))} />
          {pushAlertLabels[alert]}
        </Label>
      ))}
    </section>
  )
}
