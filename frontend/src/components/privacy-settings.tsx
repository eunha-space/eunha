import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'

import {
  getRelayPreferences,
  updateRelayPreferences,
  type OptInRelay,
} from '../security-api.ts'
import { EmojiHtml } from '@/components/emoji.tsx'
import { ProtectedSettings } from '@/components/protected-settings.tsx'
import { Label } from '@/components/ui/label.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { useSectionData } from '@/hooks/use-section-data.ts'
import { t } from '@/i18n.tsx'

/**
 * "Protect your posts", the one choice eunha offers of Mastodon's privacy
 * settings page (`Settings::PrivacyController`): an account is open, or it is
 * protected. `children` are the rest of the page, over the section only some
 * servers have, which comes in last and so moves nothing.
 */
export function PrivacyPage({ token, children }: { token: string; children: ReactNode }) {
  const [protects, setProtects] = useState<boolean>()
  return (
    <>
      <ProtectedSettings token={token} onKnown={setProtects} />
      {children}
      {protects === false && <RelaySettings token={token} />}
    </>
  )
}

/**
 * The relays that need members to opt in
 * (`Settings::RelayPreferencesController`), when the server has any. They send
 * posts on to others, so each is asked about and none starts on.
 */
function RelaySettings({ token }: { token: string }) {
  const { value, setValue: setRelays } = useSectionData<OptInRelay[]>('relays', () => getRelayPreferences(token))
  const relays = value ?? []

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

  if (relays.length === 0) return null

  return (
    <section className="space-y-2 rounded-lg border p-4">
      <h2 className="font-semibold">{t({ id: 'mastodon.relay_preferences.title', defaultMessage: 'Relay preferences' })}</h2>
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
    </section>
  )
}
