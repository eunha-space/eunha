import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { MessageDescriptor } from 'react-intl'
import { defineMessage } from 'react-intl'

import { getCurrentAccount, setDefaultAudience } from '../api.ts'
import { restClient } from '../masto.ts'
import { loadMe } from '../me.ts'
import {
  getPreferences,
  getRelayPreferences,
  updatePreferences,
  updateRelayPreferences,
  type OptInRelay,
  type Preferences,
} from '../security-api.ts'
import { EmojiHtml } from '@/components/emoji.tsx'
import { ProtectedSettings } from '@/components/protected-settings.tsx'
import { Label } from '@/components/ui/label.tsx'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { SectionSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

interface AccountPrivacy {
  discoverable: boolean
  locked: boolean
  indexable: boolean
  hideCollections: boolean
}

/**
 * "Who can see new posts" and `PrivacySettings`, under "Protect your posts",
 * which decides them: while it is on there is nothing left to choose.
 */
export function PrivacyPage({ token }: { token: string }) {
  const [protects, setProtects] = useState<boolean>()
  return (
    <>
      <ProtectedSettings token={token} onKnown={setProtects} />
      {protects === false && (
        <>
          <DefaultAudienceSettings token={token} />
          <PrivacySettings token={token} />
        </>
      )}
    </>
  )
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string
  hint?: string
  checked: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <div className="space-y-0.5">
      <Label className="text-sm font-normal">
        <Switch checked={checked} onCheckedChange={onChange} />
        {label}
      </Label>
      {hint && <p className="text-muted-foreground pl-10 text-xs">{hint}</p>}
    </div>
  )
}

/**
 * Mastodon's privacy settings page (`Settings::PrivacyController`): reach and
 * search on the account, through `update_credentials`, the two user settings
 * it has no API for, through eunha's preferences, and the relays that need
 * members to opt in (`Settings::RelayPreferencesController`), when there are
 * any.
 */
function PrivacySettings({ token }: { token: string }) {
  const [account, setAccount] = useState<AccountPrivacy | null>(null)
  const [prefs, setPrefs] = useState<Preferences | null>(null)
  const [relays, setRelays] = useState<OptInRelay[]>([])
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    getCurrentAccount(token)
      .then((me) => {
        // masto types `indexable` and `hide_collections` only on `source`.
        const extra = me as unknown as { indexable?: boolean; hideCollections?: boolean | null }
        setAccount({
          discoverable: me.discoverable ?? false,
          locked: me.locked,
          indexable: extra.indexable ?? false,
          hideCollections: extra.hideCollections ?? false,
        })
      })
      .catch(() => setFailed(true))
    getPreferences(token)
      .then(setPrefs)
      .catch(() => setFailed(true))
    getRelayPreferences(token)
      .then(setRelays)
      .catch(() => {})
  }, [token])

  if (!account || !prefs) return failed ? null : <SectionSkeleton rows={4} />

  const saveAccount = async (changes: Partial<AccountPrivacy>) => {
    const previous = account
    setAccount({ ...account, ...changes })
    try {
      await restClient(token).v1.accounts.updateCredentials(changes)
      void loadMe(token, true)
    } catch {
      setAccount(previous)
      toast.error(t({ id: 'eunha.privacy_settings.could_not_save_the_setting', defaultMessage: 'Could not save the setting' }))
    }
  }

  const savePrefs = async (changes: Parameters<typeof updatePreferences>[1]) => {
    try {
      setPrefs(await updatePreferences(token, changes))
    } catch {
      toast.error(t({ id: 'eunha.privacy_settings.could_not_save_the_setting', defaultMessage: 'Could not save the setting' }))
    }
  }

  const saveRelay = async (relay: OptInRelay, on: boolean) => {
    const ids = relays
      .filter((r) => (r.id === relay.id ? on : r.enabled))
      .map((r) => r.id)
    try {
      setRelays(await updateRelayPreferences(token, ids))
    } catch {
      toast.error(t({ id: 'eunha.privacy_settings.could_not_save_the_setting', defaultMessage: 'Could not save the setting' }))
    }
  }

  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h2 className="font-semibold">{t({ id: 'eunha.navigation_bar.privacy_and_reach', defaultMessage: 'Privacy and reach' })}</h2>
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">{t({ id: 'mastodon.privacy.reach', defaultMessage: 'Reach' })}</h3>
        <Toggle
          label={t({ id: 'eunha.privacy_settings.feature_profile_and_posts_in_discovery', defaultMessage: 'Feature profile and posts in discovery algorithms' })}
          checked={account.discoverable}
          onChange={(on) => void saveAccount({ discoverable: on })}
        />
        <Toggle
          label={t({ id: 'mastodon.simple_form.labels.account.unlocked', defaultMessage: 'Automatically accept new followers' })}
          checked={!account.locked}
          onChange={(on) => void saveAccount({ locked: !on })}
        />
        <Toggle
          label={t({ id: 'eunha.privacy_settings.show_who_you_follow_and_who', defaultMessage: 'Show who you follow and who follows you on your profile' })}
          checked={!account.hideCollections}
          onChange={(on) => void saveAccount({ hideCollections: !on })}
        />
      </div>
      {relays.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">{t({ id: 'mastodon.relay_preferences.title', defaultMessage: 'Relay preferences' })}</h3>
          <p className="text-muted-foreground text-xs">
            {t({ id: 'eunha.privacy_settings.relays_hint', defaultMessage: 'Relays you opt in to are sent your public posts, which they share further to a wider audience. Other kinds of posts are never sent to relays.' })}
          </p>
          {relays.map((relay) => (
            <div key={relay.id} className="space-y-0.5">
              <Label className="text-sm font-normal">
                <Switch checked={relay.enabled} onCheckedChange={(on) => void saveRelay(relay, on)} />
                <bdi className="font-medium">{relay.display_name || relay.uri}</bdi>
              </Label>
              {relay.note && (
                <EmojiHtml html={relay.note} emojis={[]} className="text-muted-foreground pl-10 text-xs" />
              )}
            </div>
          ))}
        </div>
      )}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">{t({ id: 'navigation_bar.search', defaultMessage: 'Search' })}</h3>
        <Toggle
          label={t({ id: 'mastodon.simple_form.labels.account.indexable', defaultMessage: 'Include public posts in search results' })}
          checked={account.indexable}
          onChange={(on) => void saveAccount({ indexable: on })}
        />
        <Toggle
          label={t({ id: 'mastodon.simple_form.labels.settings.indexable', defaultMessage: 'Include profile page in search engines' })}
          hint={t({ id: 'eunha.privacy_settings.when_off_search_engines_such_as', defaultMessage: 'When off, search engines such as Google are asked not to index your profile.' })}
          checked={!prefs.noindex}
          onChange={(on) => void savePrefs({ noindex: !on })}
        />
      </div>
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">{t({ id: 'footer.privacy_policy_short', defaultMessage: 'Privacy' })}</h3>
        <Toggle
          label={t({ id: 'mastodon.simple_form.labels.settings.show_application', defaultMessage: 'Display from which app you sent a post' })}
          checked={prefs.show_application}
          onChange={(on) => void savePrefs({ show_application: on })}
        />
      </div>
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
 * Mastodon's posting privacy, which is on its posting defaults page. Quiet
 * public is offered only to an account that already posts so, as the composer
 * does.
 */
function DefaultAudienceSettings({ token }: { token: string }) {
  const [audience, setAudience] = useState<DefaultAudience>()
  // Whether it was quiet public when the page opened, so that a change can be
  // taken back.
  const [offersQuiet, setOffersQuiet] = useState(false)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    getCurrentAccount(token).then((me) => {
      if (!active) return
      setAudience(defaultAudienceOf(me))
      setOffersQuiet(defaultAudienceOf(me) === 'unlisted')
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
        disabled={saving}
        onValueChange={async (value) => {
          if (typeof value !== 'string') return
          setSaving(true)
          try {
            const me = await setDefaultAudience(token, value as DefaultAudience)
            setAudience(defaultAudienceOf(me))
            // The composer reads the default from the cached account.
            await loadMe(token, true)
          } catch {
            toast.error(t({ id: 'eunha.privacy_settings.could_not_save_the_setting', defaultMessage: 'Could not save the setting' }))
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
        {t({ id: 'eunha.settings.default_audience_hint', defaultMessage: 'You can choose again for each post.' })}
      </p>
    </section>
  )
}
