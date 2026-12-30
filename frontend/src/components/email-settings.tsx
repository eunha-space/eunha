import { useState } from 'react'
import { toast } from 'sonner'

import {
  changeAccountEmail,
  confirmAccountEmail,
  getAccountEmail,
  SecurityError,
} from '../security-api.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Label } from '@/components/ui/label.tsx'
import { Pending } from '@/components/skeletons.tsx'
import { useSectionData } from '@/hooks/use-section-data.ts'
import { t } from '@/i18n.tsx'

/**
 * The email half of Mastodon's account settings form: a new address, with the
 * current password, waits for the link mailed to it before it takes effect, or
 * for the code mailed beside the link, typed in here.
 */
export function EmailSettings({ token }: { token: string }) {
  const { value: current, setValue: setCurrent, waiting, missing } = useSectionData('email', () => getAccountEmail(token))
  const [email, setEmail] = useState(current?.email ?? '')
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)

  // The field starts from it. Nothing has been typed there by then.
  const [filled, setFilled] = useState(false)
  if (!waiting && current && !filled) {
    setFilled(true)
    setEmail(current.email)
  }

  if (missing) return null

  const save = async () => {
    setSaving(true)
    try {
      const updated = await changeAccountEmail(token, email, password)
      setCurrent(updated)
      setPassword('')
      setCode('')
      setCodeError(null)
      if (updated.unconfirmed_email) {
        // Devise's `update_needs_confirmation`, with the code beside the link.
        toast.success(
          t({ id: 'eunha.email_settings.we_need_to_verify_your_new_code', defaultMessage: 'We need to verify your new email address. Please check your email and enter the code from it here, or follow its link.' }),
        )
      }
    } catch (e) {
      toast.error(e instanceof SecurityError ? e.message : t({ id: 'eunha.email_settings.could_not_change_your_email_address', defaultMessage: 'Could not change your email address' }))
    } finally {
      setSaving(false)
    }
  }

  const confirm = async () => {
    setConfirming(true)
    try {
      const updated = await confirmAccountEmail(token, code)
      setCurrent(updated)
      setEmail(updated.email)
      setCode('')
      setCodeError(null)
      toast.success(t({ id: 'eunha.email_settings.confirmed', defaultMessage: 'Your email address has been confirmed.' }))
    } catch (e) {
      setCodeError(e instanceof SecurityError ? e.message : t({ id: 'eunha.email_settings.could_not_confirm', defaultMessage: 'Could not confirm your email address' }))
    } finally {
      setConfirming(false)
    }
  }

  return (
    <Pending when={!current} held={waiting}>
      <section className="space-y-3 rounded-lg border p-4">
        <h2 className="font-semibold">{t({ id: 'mastodon.admin.email_subscriptions.accounts.show.email', defaultMessage: 'Email address' })}</h2>
        {current?.unconfirmed_email && (
          <p className="text-muted-foreground text-sm">
            {t(
              {
                id: 'eunha.email_settings.waiting_for_confirmation',
                defaultMessage: 'Waiting for you to confirm {unconfirmed}. Until then, mail goes to {email}.',
              },
              { unconfirmed: current.unconfirmed_email, email: current.email },
            )}
          </p>
        )}
        {current?.unconfirmed_email && (
          <form
            noValidate
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              void confirm()
            }}
          >
            <div className="min-w-0 flex-1 space-y-1">
              <Label htmlFor="account-email-code" className="sr-only">
                {t({ id: 'eunha.email_subscriptions.code.label', defaultMessage: 'Code' })}
              </Label>
              <Input
                id="account-email-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={9}
                placeholder={t({ id: 'eunha.email_subscriptions.code.label', defaultMessage: 'Code' })}
                value={code}
                aria-invalid={codeError ? true : undefined}
                onChange={(e) => {
                  setCode(e.target.value)
                  setCodeError(null)
                }}
              />
              {codeError && <p className="text-destructive text-xs">{codeError}</p>}
            </div>
            <Button type="submit" size="sm" disabled={confirming || code.trim() === ''}>
              {t({ id: 'eunha.email_subscriptions.code.action', defaultMessage: 'Confirm' })}
            </Button>
          </form>
        )}
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="account-email">{t({ id: 'mastodon.admin.email_subscriptions.accounts.show.email', defaultMessage: 'Email address' })}</Label>
            <Input
              id="account-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="account-email-password">{t({ id: 'mastodon.simple_form.labels.defaults.current_password', defaultMessage: 'Current password' })}</Label>
            <Input
              id="account-email-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          <Button type="submit" size="sm" disabled={saving}>
            {t({ id: 'subscribed_languages.save', defaultMessage: 'Save changes' })}
          </Button>
        </form>
      </section>
    </Pending>
  )
}
