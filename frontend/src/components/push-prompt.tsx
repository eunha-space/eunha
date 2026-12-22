import { useEffect, useState } from 'react'
import { Bell, X } from 'lucide-react'
import { toast } from 'sonner'
import { getActiveAccountId } from '../auth.ts'
import {
  browserPushSupported, dismissPushPrompt, enableBrowserPush, getBrowserPush, getPushKey, pushPromptDismissed,
} from '@/lib/browser-push.ts'
import { installApp, useInstallKind } from '@/lib/install.ts'
import { Button } from '@/components/ui/button.tsx'
import { errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

/**
 * Turn on notifications, over the Notifications page until this browser gets
 * the account's or the member puts it away. It asks the browser for nothing
 * until pressed. In a tab on an iPhone or iPad, where only the installed app
 * may have web push, it opens the steps to install it instead. A browser that
 * has refused is not asked: a page cannot make it ask again.
 */
export function PushPrompt({ token }: { token: string }) {
  const id = getActiveAccountId()
  const installKind = useInstallKind()
  const supported = browserPushSupported()
  const needsInstall = !supported && installKind === 'ios' && window.isSecureContext
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!id || pushPromptDismissed(id)) return
    if (supported ? Notification.permission === 'denied' : !needsInstall) return
    let active = true
    const offered = supported
      ? getBrowserPush(id, token).then((state) => state.available && !state.enabled)
      : getPushKey(token).then((key) => !!key)
    offered.then((value) => {
      if (active) setShown(value)
    }).catch(() => {})
    return () => { active = false }
  }, [id, token, supported, needsInstall])

  if (!id || !shown) return null

  const enable = async () => {
    setBusy(true)
    try {
      await enableBrowserPush(id, token)
      setShown(false)
      toast.success(t({ id: 'eunha.push_prompt.turned_on', defaultMessage: 'Notifications are on' }))
    } catch (error) {
      toast.error(errorMessage(error))
      if (Notification.permission === 'denied') setShown(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      aria-label={t({ id: 'eunha.push_prompt.turn_on', defaultMessage: 'Turn on notifications' })}
      className="bg-card flex items-start gap-3 rounded-lg border p-3 sm:px-4"
    >
      <Bell className="text-muted-foreground mt-0.5 size-5 shrink-0" />
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-sm">
          {needsInstall
            ? t({ id: 'eunha.push_prompt.install_first', defaultMessage: 'To get notifications here, add eunha to your Home Screen, then turn them on in the app.' })
            : t({ id: 'eunha.push_prompt.message', defaultMessage: 'Hear about mentions, follows and more, even when eunha is closed.' })}
        </p>
        <Button size="sm" disabled={busy} onClick={() => void (needsInstall ? installApp() : enable())}>
          {needsInstall
            ? t({ id: 'eunha.push_prompt.show_steps', defaultMessage: 'Show me how' })
            : t({ id: 'eunha.push_prompt.turn_on', defaultMessage: 'Turn on notifications' })}
        </Button>
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={busy}
        aria-label={t({ id: 'dismissable_banner.dismiss', defaultMessage: 'Dismiss' })}
        onClick={() => {
          dismissPushPrompt(id)
          setShown(false)
        }}
      >
        <X />
      </Button>
    </section>
  )
}
