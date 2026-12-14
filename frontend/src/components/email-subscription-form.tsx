import { useId, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'

import { ConfirmCodeError, SubscribeError, confirmEmailSubscription, subscribeByEmail } from '../eunha-api.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Label } from '@/components/ui/label.tsx'
import { t } from '@/i18n.tsx'
import { FormattedMessage } from 'react-intl'

/**
 * The form Mastodon 4.7 puts on the profile of an account that offers email
 * subscriptions, for visitors who are not signed in
 * (`account_header/subscription_form`). An address already subscribed is
 * told the same as a new one, so the form says nothing about who subscribes.
 * Once the address is in, the form asks for the code mailed beside the
 * confirmation link, so confirming can happen here instead of in the mail.
 */
export function EmailSubscriptionForm({ accountId, name }: { accountId: string; name: string }) {
  const inputId = useId()
  const codeId = useId()
  const [email, setEmail] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [codeError, setCodeError] = useState<string | null>(null)

  const confirm = async (e: FormEvent) => {
    e.preventDefault()
    if (code.trim().length === 0) return
    setConfirming(true)
    try {
      await confirmEmailSubscription(accountId, email, code)
      setConfirmed(true)
    } catch (err) {
      setCodeError(
        err instanceof ConfirmCodeError && err.locked
          ? t({ id: 'eunha.email_subscriptions.code.locked', defaultMessage: 'Too many wrong codes. Follow the link in the email instead.' })
          : t({ id: 'eunha.email_subscriptions.code.wrong', defaultMessage: 'That code is wrong or has expired.' }),
      )
    } finally {
      setConfirming(false)
    }
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (email.length === 0) return
    setSubmitting(true)
    try {
      await subscribeByEmail(accountId, email)
      setSubmitted(true)
    } catch (err) {
      const first = err instanceof SubscribeError ? err.details?.email : undefined
      if (first?.some((k) => k.error === 'ERR_TAKEN')) {
        setSubmitted(true)
      } else if (first?.[0]?.error === 'ERR_BLOCKED') {
        setError(t({ id: 'email_subscriptions.validation.email.blocked', defaultMessage: 'Blocked email provider' }))
      } else {
        setError(t({ id: 'email_subscriptions.validation.email.invalid', defaultMessage: 'Invalid email address' }))
      }
    } finally {
      setSubmitting(false)
    }
  }

  if (confirmed) {
    return (
      <div className="mb-4 rounded-lg border p-4 text-center">
        <h2 className="font-semibold">{t({ id: 'eunha.email_subscriptions.confirmed.title', defaultMessage: "You're signed up" })}</h2>
        <p className="text-muted-foreground text-sm">
          {t({ id: 'eunha.email_subscriptions.confirmed.lead', defaultMessage: "You'll now get an email when {name} publishes new posts." }, { name })}
        </p>
      </div>
    )
  }

  if (submitted) {
    return (
      <form onSubmit={confirm} noValidate className="mb-4 space-y-2 rounded-lg border p-4">
        <h2 className="font-semibold">{t({ id: 'email_subscriptions.submitted.title', defaultMessage: 'One more step' })}</h2>
        <p className="text-muted-foreground text-sm">
          {t({ id: 'email_subscriptions.submitted.lead', defaultMessage: 'Check your inbox for an email to finish signing up for email updates.' })}{' '}
          {t({ id: 'eunha.email_subscriptions.code.lead', defaultMessage: 'Enter the six-digit code from it here, or follow its link.' })}
        </p>
        <div className="flex gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <Label htmlFor={codeId} className="sr-only">
              {t({ id: 'eunha.email_subscriptions.code.label', defaultMessage: 'Code' })}
            </Label>
            <Input
              id={codeId}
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
          <Button type="submit" disabled={confirming}>
            {t({ id: 'eunha.email_subscriptions.code.action', defaultMessage: 'Confirm' })}
          </Button>
        </div>
      </form>
    )
  }

  return (
    <form onSubmit={submit} noValidate className="mb-4 space-y-2 rounded-lg border p-4">
      <h2 className="font-semibold">
        {t({ id: 'email_subscriptions.form.title', defaultMessage: 'Sign up for email updates from {name}' }, { name })}
      </h2>
      <div className="flex gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <Label htmlFor={inputId} className="sr-only">
            {t({ id: 'email_subscriptions.email', defaultMessage: 'Email' })}
          </Label>
          <Input
            id={inputId}
            type="email"
            placeholder={t({ id: 'email_subscriptions.email', defaultMessage: 'Email' })}
            value={email}
            aria-invalid={error ? true : undefined}
            onChange={(e) => {
              setEmail(e.target.value)
              setError(null)
            }}
          />
          {error && <p className="text-destructive text-xs">{error}</p>}
        </div>
        <Button type="submit" disabled={submitting}>
          {t({ id: 'email_subscriptions.form.action', defaultMessage: 'Subscribe' })}
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">
        <FormattedMessage
          id="email_subscriptions.form.bottom"
          defaultMessage="Get posts in your inbox without creating an account. Unsubscribe at any time. For more information, refer to the <a>Privacy Policy</a>."
          values={{ a: (chunks) => <Link to="/about">{chunks}</Link> }}
        />
      </p>
    </form>
  )
}
