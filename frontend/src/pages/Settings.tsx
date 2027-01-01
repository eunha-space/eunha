import { NotificationPolicy } from '@/components/notification-policy.tsx'
import { afterOverlay } from '@/hooks/use-back-dismiss.ts'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Ban, Filter, KeyRound } from 'lucide-react'
import { toast } from 'sonner'

import {
  ApiError,
  deleteAccount,
  getOwnEmailSubscriptions,
  setOwnEmailSubscriptions,
  type OwnEmailSubscriptions,
} from '../eunha-api.ts'
import { BrowserPushSettings } from '@/components/browser-push-settings.tsx'
import { logout } from '../auth.ts'
import { isAdvancedLayout, setAdvancedLayout } from '../lib/panes.ts'
import { clearMe, getMeAccount } from '../me.ts'
import { SettingsLayout } from '@/components/settings-layout.tsx'
import { EmailSettings } from '@/components/email-settings.tsx'
import { MailPreferences } from '@/components/mail-preferences.tsx'
import { useSectionData } from '@/hooks/use-section-data.ts'
import { PrivacyPage } from '@/components/privacy-settings.tsx'
import { StatusesCleanupSettings } from '@/components/statuses-cleanup-settings.tsx'
import { SessionsSettings } from '@/components/sessions-settings.tsx'
import { AppearanceSettings } from '@/components/appearance-settings.tsx'
import { TimelinePreferences } from '@/components/timeline-preferences.tsx'
import { TwoFactorSettings } from '@/components/two-factor-settings.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { Label } from '@/components/ui/label.tsx'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog.tsx'
import { signUpThroughProviderOnly } from '@/lib/server-meta.ts'
import { t } from '@/i18n.tsx'
import { FormattedMessage, defineMessage } from 'react-intl'
import type { MessageDescriptor } from 'react-intl'

// Mastodon's `deletes.warning.*`, shown before the challenge.
const WARNINGS: MessageDescriptor[] = [
  defineMessage({ id: 'mastodon.deletes.warning.irreversible', defaultMessage: 'You will not be able to restore or reactivate your account' }),
  defineMessage({ id: 'mastodon.deletes.warning.username_unavailable', defaultMessage: 'Your username will remain unavailable' }),
  defineMessage({ id: 'mastodon.deletes.warning.data_removal', defaultMessage: 'Your posts and other data will be permanently removed' }),
]

function DeleteAccount({ token }: { token: string }) {
  // A local account's acct is its username, which the challenge asks for.
  const username = getMeAccount()?.acct ?? ''
  const [typedUsername, setTypedUsername] = useState('')
  const [password, setPassword] = useState('')
  // Where the provider is the only way in hardly anyone has a password: it is
  // asked for once the server turns an answer without it down.
  const [asksPassword, setAsksPassword] = useState(!signUpThroughProviderOnly())
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const submit = async () => {
    setDeleting(true)
    try {
      await deleteAccount(token, { username: typedUsername, password })
      // The account is marked deleted the moment that returns, so this token
      // is already dead — drop the local session rather than let the next
      // request fail on its own.
      await logout()
      clearMe()
      setConfirming(false)
      toast.success(t({ id: 'mastodon.deletes.success_msg', defaultMessage: 'Your account was successfully deleted' }))
      // Once the question is off the history, or its step back calls this off.
      afterOverlay(() => window.location.assign('/'))
    } catch (e) {
      setConfirming(false)
      if (e instanceof ApiError && e.status === 401) setAsksPassword(true)
      toast.error(
        e instanceof ApiError && e.status === 401
          ? t({ id: 'mastodon.deletes.challenge_not_passed', defaultMessage: 'The information you entered was not correct' })
          : t({ id: 'eunha.settings.could_not_delete_your_account', defaultMessage: 'Could not delete your account' }),
      )
    } finally {
      setDeleting(false)
    }
  }

  return (
    <section className="border-destructive/40 space-y-3 rounded-lg border p-4">
      <div>
        <h2 className="text-destructive font-semibold">{t({ id: 'mastodon.auth.delete_account', defaultMessage: 'Delete account' })}</h2>
        <p className="text-muted-foreground text-sm">
          {t({ id: 'mastodon.deletes.warning.before', defaultMessage: 'Before proceeding, please read these notes carefully:' })}
        </p>
      </div>
      <ul className="text-muted-foreground list-disc space-y-1 pl-5 text-sm">
        {WARNINGS.map((warning) => (
          <li key={warning.id}>{t(warning)}</li>
        ))}
      </ul>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          setConfirming(true)
        }}
      >
        <div className="space-y-1">
          <Label htmlFor="delete-username">{t({ id: 'eunha.settings.confirm_username', defaultMessage: 'Confirm username' })}</Label>
          <Input
            id="delete-username"
            autoComplete="off"
            value={typedUsername}
            onChange={(e) => setTypedUsername(e.target.value)}
            required
          />
          <p className="text-muted-foreground text-xs">
            <FormattedMessage
              id='mastodon.deletes.confirm_username_hint_html'
              defaultMessage='Please type <code>{username}</code> to confirm the account you want to delete'
              values={{ username, code: (chunks) => <code>{chunks}</code> }}
            />
          </p>
        </div>
        {asksPassword && (
          <div className="space-y-1">
            <Label htmlFor="delete-password">{t({ id: 'mastodon.simple_form.labels.defaults.current_password', defaultMessage: 'Current password' })}</Label>
            <Input
              id="delete-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <p className="text-muted-foreground text-xs">
              {t({ id: 'eunha.settings.enter_your_current_password_to_verify', defaultMessage: 'Enter your current password to verify your identity.' })}
            </p>
          </div>
        )}
        <Button
          type="submit"
          variant="destructive"
          disabled={!typedUsername.trim() || (asksPassword && !password)}
        >
          {t({ id: 'mastodon.auth.delete_account', defaultMessage: 'Delete account' })}
        </Button>
      </form>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t({ id: 'eunha.settings.delete_your_account', defaultMessage: 'Delete your account?' })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t({ id: 'eunha.settings.this_cannot_be_undone_your_posts', defaultMessage: 'This cannot be undone. Your posts and other data are removed, and your username stays unavailable.' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={submit}
            >
              {deleting ? t({ id: 'eunha.common.deleting', defaultMessage: 'Deleting…' }) : t({ id: 'mastodon.auth.delete_account', defaultMessage: 'Delete account' })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

/**
 * Mastodon's "Send posts via email", on its privacy settings page: shown while
 * the feature is enabled to an account whose role may use it.
 */
function EmailSubscriptions({ token }: { token: string }) {
  const { value: own, setValue: setOwn } = useSectionData<OwnEmailSubscriptions>('email-subscriptions', () => getOwnEmailSubscriptions(token))
  const [saving, setSaving] = useState(false)

  if (!own?.available) return null

  const toggle = async (on: boolean) => {
    setSaving(true)
    try {
      setOwn(await setOwnEmailSubscriptions(token, on))
    } catch {
      toast.error(t({ id: 'eunha.settings.could_not_save_the_setting', defaultMessage: 'Could not save the setting' }))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="space-y-2 rounded-lg border p-4">
      <h2 className="font-semibold">{t({ id: 'mastodon.privacy.email_subscriptions', defaultMessage: 'Send posts via email' })}</h2>
      <p className="text-muted-foreground text-sm">
        {t({ id: 'eunha.settings.add_an_email_sign_up_form', defaultMessage: 'Add an email sign-up form to your profile that appears for logged-out users. When visitors enter their email address and opt in, they get email updates for your public posts.' })}
      </p>
      {(own.subscribers > 0 || own.enabled) && (
        <p className="text-sm">
          {own.enabled ? t({ id: 'mastodon.email_subscriptions.active', defaultMessage: 'Active' }) : t({ id: 'mastodon.email_subscriptions.inactive', defaultMessage: 'Inactive' })} ·{' '}
          {t({ id: 'eunha.settings.subscribers', defaultMessage: '{count, plural, one {# subscriber} other {# subscribers}}' }, { count: own.subscribers })}
        </p>
      )}
      <Label className="text-sm font-normal">
        <Switch checked={own.enabled} disabled={saving} onCheckedChange={toggle} />
        {t({ id: 'eunha.settings.offer_email_subscriptions_on_my_profile', defaultMessage: 'Offer email subscriptions on my profile' })}
      </Label>
    </section>
  )
}

function PasswordSettings() {
  // Password changes still live on the server-rendered account pages.
  return (
    <section className="space-y-2 rounded-lg border p-4">
      <h2 className="font-semibold">{t({ id: 'mastodon.activerecord.attributes.user.password', defaultMessage: 'Password' })}</h2>
      <p className="text-muted-foreground text-sm">
        {t({ id: 'eunha.settings.change_your_password_on_the_account', defaultMessage: 'Change your password on the account page.' })}
      </p>
      <Button variant="secondary" size="sm" render={<a href="/account/password" />}>
        <KeyRound /> {t({ id: 'mastodon.devise.mailer.reset_password_instructions.action', defaultMessage: 'Change password' })}
      </Button>
    </section>
  )
}

function LayoutSettings() {
  const [advanced, setAdvanced] = useState(() => isAdvancedLayout())
  return (
    <section className="space-y-2 rounded-lg border p-4">
      <h2 className="font-semibold">{t({ id: 'eunha.settings.layout', defaultMessage: 'Layout' })}</h2>
      <p className="text-muted-foreground text-sm">
        {t({ id: 'eunha.settings.show_several_timelines_side_by_side', defaultMessage: 'Show several timelines side by side instead of one column. Stored in this browser, and only used on a wide one — a narrow screen stays on the single column whatever this says.' })}
      </p>
      <Label className="text-sm font-normal">
        <Switch
          checked={advanced}
          onCheckedChange={(on) => {
            setAdvancedLayout(on)
            setAdvanced(on)
          }}
        />
        {t({ id: 'eunha.settings.advanced_layout', defaultMessage: 'Advanced layout' })}
      </Label>
    </section>
  )
}

/** A setting that is a page of its own elsewhere: what it is for, and the way there. */
function LinkSection({ title, description, to, icon, action }: {
  title: string
  description: string
  to: string
  icon: ReactNode
  action: string
}) {
  return (
    <section className="space-y-2 rounded-lg border p-4">
      <h2 className="font-semibold">{title}</h2>
      <p className="text-muted-foreground text-sm">{description}</p>
      <Button variant="secondary" size="sm" render={<Link to={to} />}>
        {icon} {action}
      </Button>
    </section>
  )
}

export type SettingsPage =
  | 'account'
  | 'privacy'
  | 'appearance'
  | 'notifications'
  | 'statuses_cleanup'

/**
 * One of the settings pages, grouped as Mastodon's settings navigation groups
 * them, each opened from the list at `/settings`; import and export is
 * `ImportExport`, in the same frame.
 */
const PATHS: Record<SettingsPage, string> = {
  account: '/settings/account',
  privacy: '/settings/privacy',
  appearance: '/settings/preferences/appearance',
  notifications: '/settings/preferences/notifications',
  statuses_cleanup: '/settings/statuses_cleanup',
}

export default function Settings({ page }: { page: SettingsPage }) {
  return (
    <SettingsLayout to={PATHS[page]}>
      {(token) => {
        switch (page) {
          case 'account':
            return (
              <>
                {/* The provider's to keep, where it is the only way in. */}
                {!signUpThroughProviderOnly() && (
                  <>
                    <EmailSettings token={token} />
                    <PasswordSettings />
                    <TwoFactorSettings token={token} />
                  </>
                )}
                <SessionsSettings token={token} />
                <DeleteAccount token={token} />
              </>
            )
          case 'privacy':
            return (
              <PrivacyPage token={token}>
                <LinkSection
                  title={t({ id: 'eunha.settings.blocked_and_muted', defaultMessage: 'Blocked and muted' })}
                  description={t({ id: 'eunha.settings.review_the_accounts_you_have_blocked', defaultMessage: 'Review the accounts you have blocked or muted, and undo either.' })}
                  to="/blocked"
                  icon={<Ban />}
                  action={t({ id: 'eunha.settings.blocked_and_muted', defaultMessage: 'Blocked and muted' })}
                />
                <LinkSection
                  title={t({ id: 'eunha.settings.content_filters', defaultMessage: 'Content filters' })}
                  description={t({ id: 'eunha.settings.hide_posts_that_match_words_you', defaultMessage: 'Hide or warn on posts that contain words or phrases you choose.' })}
                  to="/filters"
                  icon={<Filter />}
                  action={t({ id: 'eunha.settings.manage_filters', defaultMessage: 'Manage filters' })}
                />
                <EmailSubscriptions token={token} />
              </PrivacyPage>
            )
          case 'appearance':
            return (
              <>
                <AppearanceSettings token={token} />
                <LayoutSettings />
                <TimelinePreferences token={token} />
              </>
            )
          case 'notifications':
            return (
              <>
                <NotificationPolicy token={token} />
                <MailPreferences token={token} />
                <BrowserPushSettings token={token} />
              </>
            )
          case 'statuses_cleanup':
            return <StatusesCleanupSettings token={token} />
        }
      }}
    </SettingsLayout>
  )
}
