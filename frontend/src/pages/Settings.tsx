import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Ban, Filter, KeyRound, Layers } from 'lucide-react'
import { toast } from 'sonner'

import {
  ApiError,
  deleteAccount,
  getOwnEmailSubscriptions,
  setOwnEmailSubscriptions,
  type OwnEmailSubscriptions,
} from '../eunha-api.ts'
import {
  getCurrentAccount,
  setDefaultPostLanguage,
  setDefaultAudience,
  setDefaultQuotePolicy,
  type QuotePolicy,
} from '../api.ts'
import { BrowserPushSettings } from '@/components/browser-push-settings.tsx'
import { PostLanguagePicker } from '@/components/post-language-picker.tsx'
import { logout } from '../auth.ts'
import { isAdvancedLayout, setAdvancedLayout } from '../lib/panes.ts'
import { clearMe, getMeAccount, isProtected, loadMe } from '../me.ts'
import { SettingsLayout } from '@/components/settings-layout.tsx'
import { EmailSettings } from '@/components/email-settings.tsx'
import { MailPreferences } from '@/components/mail-preferences.tsx'
import { PrivacyPage, ShowApplicationSettings } from '@/components/privacy-settings.tsx'
import { StatusesCleanupSettings } from '@/components/statuses-cleanup-settings.tsx'
import { SessionsSettings } from '@/components/sessions-settings.tsx'
import { AppearanceSettings } from '@/components/appearance-settings.tsx'
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select.tsx'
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
import { SectionSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'
import { FormattedMessage, defineMessage } from 'react-intl'
import type { MessageDescriptor } from 'react-intl'

// Mastodon's `deletes.warning.*`, shown before the challenge.
const WARNINGS: MessageDescriptor[] = [
  defineMessage({ id: 'mastodon.deletes.warning.irreversible', defaultMessage: 'You will not be able to restore or reactivate your account' }),
  defineMessage({ id: 'mastodon.deletes.warning.username_unavailable', defaultMessage: 'Your username will remain unavailable' }),
  defineMessage({ id: 'mastodon.deletes.warning.data_removal', defaultMessage: 'Your posts and other data will be permanently removed' }),
  defineMessage({ id: 'mastodon.deletes.warning.caches', defaultMessage: 'Content that has been cached by other servers may persist' }),
]

function DeleteAccount({ token }: { token: string }) {
  // A local account's acct is its username, which the challenge asks for.
  const username = getMeAccount()?.acct ?? ''
  const [typedUsername, setTypedUsername] = useState('')
  const [password, setPassword] = useState('')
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
      window.location.assign('/')
    } catch (e) {
      setConfirming(false)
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
        <Button
          type="submit"
          variant="destructive"
          disabled={!typedUsername.trim() || !password}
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
  const [own, setOwn] = useState<OwnEmailSubscriptions | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    getOwnEmailSubscriptions(token)
      .then(setOwn)
      .catch(() => {})
  }, [token])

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
          {own.enabled ? t({ id: 'mastodon.email_subscriptions.active', defaultMessage: 'Active' }) : t({ id: 'mastodon.email_subscriptions.inactive', defaultMessage: 'Inactive' })} · {own.subscribers}{' '}
          {own.subscribers === 1 ? 'subscriber' : 'subscribers'}
        </p>
      )}
      <Label className="text-sm font-normal">
        <Switch checked={own.enabled} disabled={saving} onCheckedChange={toggle} />
        {t({ id: 'eunha.settings.offer_email_subscriptions_on_my_profile', defaultMessage: 'Offer email subscriptions on my profile' })}
      </Label>
    </section>
  )
}

function PostingLanguageSettings({ token }: { token: string }) {
  const [language, setLanguage] = useState<string>()
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    getCurrentAccount(token).then((account) => {
      if (active) setLanguage(account.source.language ?? '')
    }).catch(() => setFailed(true))
    return () => { active = false }
  }, [token])

  if (language === undefined) return failed ? null : <SectionSkeleton rows={1} />

  return (
    <section className="space-y-2 rounded-lg border p-4">
      <h2 className="font-semibold">{t({ id: 'eunha.settings.default_post_language', defaultMessage: 'Default post language' })}</h2>
      <PostLanguagePicker label={t({ id: 'eunha.settings.default_post_language', defaultMessage: 'Default post language' })} allowDefault value={language} disabled={saving}
        onChange={async (value) => {
          setSaving(true)
          try {
            const account = await setDefaultPostLanguage(token, value)
            setLanguage(account.source.language ?? '')
          } catch {
            toast.error(t({ id: 'eunha.settings.could_not_save_the_default_post', defaultMessage: 'Could not save the default post language' }))
          } finally {
            setSaving(false)
          }
        }} />
    </section>
  )
}

type DefaultAudience = 'public' | 'unlisted' | 'private'

const DEFAULT_AUDIENCES: [DefaultAudience, MessageDescriptor][] = [
  ['public', defineMessage({ id: 'privacy.public.short', defaultMessage: 'Public' })],
  ['unlisted', defineMessage({ id: 'privacy.unlisted.short', defaultMessage: 'Quiet public' })],
  ['private', defineMessage({ id: 'account.followers', defaultMessage: 'Followers' })],
]

function defaultAudienceOf(me: { source: { privacy?: string | null } }): DefaultAudience {
  const { privacy } = me.source
  return privacy === 'private' || privacy === 'unlisted' ? privacy : 'public'
}

/**
 * Mastodon's posting privacy, on its posting defaults page. Quiet public is
 * offered only to an account that already posts so, as the composer does.
 */
function DefaultAudienceSettings({ token, onSaved }: { token: string; onSaved: () => void }) {
  const [audience, setAudience] = useState<DefaultAudience>()
  // Whether it was quiet public when the page opened, so that a change can be
  // taken back.
  const [offersQuiet, setOffersQuiet] = useState(false)
  const [held, setHeld] = useState(false)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    getCurrentAccount(token).then((me) => {
      if (!active) return
      setAudience(defaultAudienceOf(me))
      setOffersQuiet(defaultAudienceOf(me) === 'unlisted')
      setHeld(isProtected(me))
    }).catch(() => setFailed(true))
    return () => { active = false }
  }, [token])

  if (!audience) return failed ? null : <SectionSkeleton rows={1} />

  const choices = DEFAULT_AUDIENCES.filter(([value]) => value !== 'unlisted' || offersQuiet)
  const title = t({ id: 'eunha.settings.who_can_see_your_posts', defaultMessage: 'Who can see new posts' })
  return (
    <section className="space-y-2 rounded-lg border p-4">
      <h2 className="font-semibold">{title}</h2>
      <Select
        items={choices.map(([value, label]) => ({ value, label: t(label) }))}
        value={audience}
        disabled={saving || held}
        onValueChange={async (value) => {
          if (typeof value !== 'string') return
          setSaving(true)
          try {
            const me = await setDefaultAudience(token, value as DefaultAudience)
            setAudience(defaultAudienceOf(me))
            // The composer reads the default from the cached account.
            await loadMe(token, true)
            onSaved()
          } catch {
            toast.error(t({ id: 'eunha.settings.could_not_save_the_setting', defaultMessage: 'Could not save the setting' }))
          } finally {
            setSaving(false)
          }
        }}
      >
        <SelectTrigger className="w-full" aria-label={title}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {choices.map(([value, label]) => (
              <SelectItem key={value} value={value}>{t(label)}</SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      <p className="text-muted-foreground text-xs">
        {held
          ? t({ id: 'eunha.protected.only_followers', defaultMessage: 'Your posts are protected, so only your followers can see them.' })
          : t({ id: 'eunha.settings.default_audience_hint', defaultMessage: 'You can choose again for each post.' })}
      </p>
    </section>
  )
}

/** The two audience defaults: "Who can quote" depends on the first. */
function AudienceDefaults({ token }: { token: string }) {
  const [saves, setSaves] = useState(0)
  return (
    <>
      <DefaultAudienceSettings token={token} onSaved={() => setSaves((n) => n + 1)} />
      <QuotePolicySettings key={saves} token={token} />
    </>
  )
}

// `statuses.quote_policies.*`, in the order Mastodon's `UserSettings` lists
// `default_quote_policy`'s values.
const QUOTE_POLICIES: [QuotePolicy, MessageDescriptor][] = [
  ['public', defineMessage({ id: 'mastodon.statuses.quote_policies.public', defaultMessage: 'Anyone' })],
  ['followers', defineMessage({ id: 'mastodon.statuses.quote_policies.followers', defaultMessage: 'Followers only' })],
  ['nobody', defineMessage({ id: 'mastodon.statuses.quote_policies.nobody', defaultMessage: 'Just me' })],
]

/**
 * Mastodon's "Who can quote" on its posting defaults page. As there, it is
 * disabled while posts default to followers-only, which no one else may
 * quote, and a quiet public default carries its hint
 * (`simple_form.hints.defaults.setting_default_quote_policy_*`).
 */
function QuotePolicySettings({ token }: { token: string }) {
  const [account, setAccount] = useState<{ policy: QuotePolicy; privacy: string }>()
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    getCurrentAccount(token).then((me) => {
      if (active) setAccount({ policy: quotePolicyOf(me), privacy: me.source.privacy ?? 'public' })
    }).catch(() => setFailed(true))
    return () => { active = false }
  }, [token])

  if (!account) return failed ? null : <SectionSkeleton rows={1} />

  const hint = account.privacy === 'private'
    ? t({ id: 'mastodon.simple_form.hints.defaults.setting_default_quote_policy_private', defaultMessage: 'Followers-only posts authored on Mastodon can\'\'t be quoted by others.' })
    : account.privacy === 'unlisted'
      ? t({ id: 'mastodon.simple_form.hints.defaults.setting_default_quote_policy_unlisted', defaultMessage: 'When people quote you, their post will also be hidden from trending timelines.' })
      : null

  return (
    <section className="space-y-2 rounded-lg border p-4">
      <h2 className="font-semibold">{t({ id: 'compose.visibility.quote_policy', defaultMessage: 'Who can quote' })}</h2>
      <Select
        items={QUOTE_POLICIES.map(([value, label]) => ({ value, label: t(label) }))}
        value={account.policy}
        disabled={saving || account.privacy === 'private'}
        onValueChange={async (value) => {
          if (typeof value !== 'string') return
          setSaving(true)
          try {
            const me = await setDefaultQuotePolicy(token, value as QuotePolicy)
            setAccount({ policy: quotePolicyOf(me), privacy: me.source.privacy ?? 'public' })
            // The composer reads the default from the cached account.
            await loadMe(token, true)
          } catch {
            toast.error(t({ id: 'eunha.settings.could_not_save_who_can_quote', defaultMessage: 'Could not save who can quote' }))
          } finally {
            setSaving(false)
          }
        }}
      >
        <SelectTrigger className="w-full" aria-label={t({ id: 'compose.visibility.quote_policy', defaultMessage: 'Who can quote' })}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {QUOTE_POLICIES.map(([value, label]) => (
              <SelectItem key={value} value={value}>{t(label)}</SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
    </section>
  )
}

function quotePolicyOf(me: { source: object }): QuotePolicy {
  const policy = (me.source as { quotePolicy?: unknown }).quotePolicy
  return policy === 'followers' || policy === 'nobody' ? policy : 'public'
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
  | 'posting_defaults'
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
  posting_defaults: '/settings/preferences/posting_defaults',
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
                <EmailSettings token={token} />
                <PasswordSettings />
                <TwoFactorSettings token={token} />
                <SessionsSettings token={token} />
                <DeleteAccount token={token} />
              </>
            )
          case 'privacy':
            return (
              <>
                <PrivacyPage token={token} />
                <EmailSubscriptions token={token} />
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
              </>
            )
          case 'appearance':
            return (
              <>
                <AppearanceSettings token={token} />
                <LayoutSettings />
                <TimelinePreferences token={token} />
              </>
            )
          case 'posting_defaults':
            return (
              <>
                <PostingLanguageSettings token={token} />
                <AudienceDefaults token={token} />
                <ShowApplicationSettings token={token} />
                <LinkSection
                  title={t({ id: 'navigation_bar.collections', defaultMessage: 'Collections' })}
                  description={t({ id: 'eunha.settings.feature_accounts_you_recommend_on_your', defaultMessage: 'Feature groups of accounts you recommend on your profile.' })}
                  to="/collections"
                  icon={<Layers />}
                  action={t({ id: 'eunha.settings.manage_collections', defaultMessage: 'Manage collections' })}
                />
              </>
            )
          case 'notifications':
            return (
              <>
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
