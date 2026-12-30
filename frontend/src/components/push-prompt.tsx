import { useCallback, useEffect, useState } from 'react'
import { Bell } from 'lucide-react'
import { toast } from 'sonner'
import { getActiveAccountId } from '../auth.ts'
import { useInstanceName } from '../hooks/use-instance-name.ts'
import {
  browserPushSupported, dismissPushPrompt, enableBrowserPush, getBrowserPush, getPushKey, pushPromptDismissed,
} from '@/lib/browser-push.ts'
import { installApp, useInstallKind } from '@/lib/install.ts'
import { fitParticles } from '@/lib/particles.ts'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { Button } from '@/components/ui/button.tsx'
import { XButton } from '@/components/ui/x-button.tsx'
import { kept } from '@/lib/kept.ts'
import { errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

// Whether it was last offered, to be there from the start on the next visit
// rather than push the list down a moment later.
const offers = kept<boolean>(5)

/**
 * Turn on notifications, a row pinned over the Notifications page's until this
 * browser gets the account's or the member puts it away. It asks the browser for nothing
 * until pressed. In a tab on an iPhone or iPad, where only the installed app
 * may have web push, it opens the steps to install it instead. A browser that
 * has refused is not asked: a page cannot make it ask again.
 */
export function PushPrompt({ token }: { token: string }) {
  const id = getActiveAccountId()
  const name = useInstanceName()
  const installKind = useInstallKind()
  const supported = browserPushSupported()
  const needsInstall = !supported && installKind === 'ios' && window.isSecureContext
  const [shown, setShownNow] = useState(() => !!id && offers.get(id) === true && !pushPromptDismissed(id))
  const setShown = useCallback((value: boolean) => {
    if (id) offers.set(id, value)
    setShownNow(value)
  }, [id])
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
  }, [id, token, supported, needsInstall, setShown])

  if (!id || !shown || !name) return null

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
    <TimelineStack className="border-b">
      <section
        aria-label={t({ id: 'eunha.push_prompt.turn_on', defaultMessage: 'Turn on notifications' })}
        className="flex items-start gap-3 px-3 py-3 sm:px-4"
      >
        {/* Where a notification about a post has its icon and its words. */}
        <span className="text-muted-foreground flex h-5 w-10 shrink-0 items-center justify-end">
          <Bell className="size-4" />
        </span>
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-muted-foreground text-sm">
            {fitParticles(needsInstall
              ? t({ id: 'eunha.push_prompt.install_first', defaultMessage: 'To get notifications here, add {name} to your Home Screen, then turn them on in the app.' }, { name })
              : t({ id: 'eunha.push_prompt.message', defaultMessage: 'Hear about mentions, follows and more, even when {name} is closed.' }, { name }))}
          </p>
          <Button size="sm" disabled={busy} onClick={() => void (needsInstall ? installApp() : enable())}>
            {needsInstall
              ? t({ id: 'eunha.push_prompt.show_steps', defaultMessage: 'Show me how' })
              : t({ id: 'eunha.push_prompt.turn_on', defaultMessage: 'Turn on notifications' })}
          </Button>
        </div>
        <XButton
          size="row"
          className="-mt-0.75"
          disabled={busy}
          aria-label={t({ id: 'dismissable_banner.dismiss', defaultMessage: 'Dismiss' })}
          onClick={() => {
            dismissPushPrompt(id)
            setShown(false)
          }}
        />
      </section>
    </TimelineStack>
  )
}
