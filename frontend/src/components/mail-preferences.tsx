import { toast } from 'sonner'

import { useInstanceName } from '../hooks/use-instance-name.ts'
import {
  getPreferences,
  getTimeZones,
  updatePreferences,
} from '../security-api.ts'
import { Label } from '@/components/ui/label.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select.tsx'
import { Pending } from '@/components/skeletons.tsx'
import { useSectionData } from '@/hooks/use-section-data.ts'
import { fitParticles } from '@/lib/particles.ts'
import { t } from '@/i18n.tsx'
import type { MessageDescriptor } from 'react-intl'
import { defineMessage } from 'react-intl'

// `simple_form.labels.notification_emails.*`, in the order Mastodon's
// notifications page lists them.
const NOTIFICATION_EMAILS: [string, MessageDescriptor][] = [
  ['follow', defineMessage({ id: 'mastodon.simple_form.labels.notification_emails.follow', defaultMessage: 'Someone followed you' })],
  [
    'follow_request',
    defineMessage({ id: 'mastodon.simple_form.labels.notification_emails.follow_request', defaultMessage: 'Someone requested to follow you' }),
  ],
  ['reblog', defineMessage({ id: 'mastodon.simple_form.labels.notification_emails.reblog', defaultMessage: 'Someone reposted your post' })],
  [
    'favourite',
    defineMessage({ id: 'mastodon.simple_form.labels.notification_emails.favourite', defaultMessage: 'Someone liked your post' }),
  ],
  ['mention', defineMessage({ id: 'mastodon.simple_form.labels.notification_emails.mention', defaultMessage: 'Someone mentioned you' })],
  ['quote', defineMessage({ id: 'mastodon.simple_form.labels.notification_emails.quote', defaultMessage: 'Someone quoted you' })],
]

/**
 * Mastodon's notification email preferences (`notification_emails.*` and
 * `always_send_emails`), and the time zone from its appearance page
 * (`users.time_zone`), which the times in those mails are written in.
 */
export function MailPreferences({ token }: { token: string }) {
  const name = useInstanceName()
  const { value, setValue: setPrefs, ...preferences } = useSectionData('preferences', () => getPreferences(token))
  const { value: zones, ...choices } = useSectionData('time-zones', () => getTimeZones(token))
  if (preferences.missing || choices.missing) return null
  const prefs = zones?.length ? value : null

  const save = async (changes: Parameters<typeof updatePreferences>[1]) => {
    try {
      setPrefs(await updatePreferences(token, changes))
    } catch {
      toast.error(t({ id: 'eunha.mail_preferences.could_not_save_the_setting', defaultMessage: 'Could not save the setting' }))
    }
  }

  // The form selects `current_user.time_zone || Time.zone.tzinfo.name`; a
  // zone stored by its Rails name rather than its IANA one is shown under the
  // entry carrying that name.
  const stored = prefs?.time_zone ?? 'Etc/UTC'
  const selected =
    zones?.find((z) => z.value === stored)?.value ??
    zones?.find((z) => z.label.endsWith(` ${stored}`))?.value ??
    'Etc/UTC'
  const items = Object.fromEntries((zones ?? []).map((z) => [z.value, z.label]))

  return (
    <Pending when={!prefs} held={preferences.waiting || choices.waiting}>
      <section className="space-y-3 rounded-lg border p-4">
        <h2 className="font-semibold">{t({ id: 'mastodon.settings.notifications', defaultMessage: 'Email notifications' })}</h2>
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">{t({ id: 'eunha.mail_preferences.email_me_when', defaultMessage: 'Email me when' })}</h3>
          {NOTIFICATION_EMAILS.map(([key, label]) => (
            <Label key={key} className="text-sm font-normal">
              <Switch
                checked={prefs?.notification_emails[key] === true}
                onCheckedChange={(on) => void save({ notification_emails: { [key]: on } })}
              />
              {t(label)}
            </Label>
          ))}
        </div>
        <div className="space-y-0.5">
          <Label className="text-sm font-normal">
            <Switch
              checked={prefs?.always_send_emails ?? false}
              onCheckedChange={(on) => void save({ always_send_emails: on })}
            />
            {t({ id: 'mastodon.simple_form.labels.defaults.setting_always_send_emails', defaultMessage: 'Always send e-mail notifications' })}
          </Label>
          <p className="text-muted-foreground pl-10 text-xs">
            {fitParticles(t({ id: 'eunha.mail_preferences.always_send_hint', defaultMessage: 'Normally, e-mail notifications are not sent while you are actively using {name}.' }, { name: name ?? location.hostname }))}
          </p>
        </div>
        <h3 className="text-sm font-semibold">{t({ id: 'mastodon.simple_form.labels.user.time_zone', defaultMessage: 'Time zone' })}</h3>
        <div className="space-y-1">
          <Label htmlFor="time-zone" className="text-sm font-normal">
            {t({ id: 'eunha.mail_preferences.times_in_the_emails_you_receive', defaultMessage: 'Times in the emails you receive are written in this zone.' })}
          </Label>
          <Select
            items={items}
            value={selected}
            onValueChange={(v) => {
              if (typeof v === 'string') void save({ time_zone: v })
            }}
          >
            <SelectTrigger id="time-zone" className="w-full" aria-label={t({ id: 'mastodon.simple_form.labels.user.time_zone', defaultMessage: 'Time zone' })}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {zones?.map((z) => (
                  <SelectItem key={z.label} value={z.value}>
                    {z.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      </section>
    </Pending>
  )
}
