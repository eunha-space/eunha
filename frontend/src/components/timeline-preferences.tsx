import { toast } from 'sonner'

import { getPreferences, updatePreferences, type Preferences } from '../security-api.ts'
import { applyPreferences } from '../reading-preferences.ts'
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
import { t } from '@/i18n.tsx'
import type { MessageDescriptor } from 'react-intl'
import { defineMessage } from 'react-intl'

// `simple_form.labels.defaults.setting_display_media_*`.
const DISPLAY_MEDIA: [Preferences['display_media'], MessageDescriptor][] = [
  ['default', defineMessage({ id: 'eunha.timeline_preferences.display_media_default', defaultMessage: 'Hide media marked as sensitive' })],
  ['show_all', defineMessage({ id: 'eunha.timeline_preferences.display_media_show_all', defaultMessage: 'Always show media' })],
  ['hide_all', defineMessage({ id: 'eunha.timeline_preferences.display_media_hide_all', defaultMessage: 'Always hide media' })],
]

/**
 * From Mastodon's appearance page, how media and GIFs are shown
 * (`web.display_media`, `web.auto_play`), which apps read from
 * `GET /api/v1/preferences`. The rest of its choices, and eunha's own, are
 * the API's alone (`few-timeline-preferences` in divergences.toml).
 */
export function TimelinePreferences({ token }: { token: string }) {
  const { value: prefs, setValue: setPrefs, waiting, missing } = useSectionData('preferences', async () => {
    const loaded = await getPreferences(token)
    applyPreferences(loaded)
    return loaded
  })
  if (missing) return null

  const save = async (changes: Parameters<typeof updatePreferences>[1]) => {
    try {
      const saved = await updatePreferences(token, changes)
      setPrefs(saved)
      // Posts shown from here on follow the saved setting.
      applyPreferences(saved)
    } catch {
      toast.error(t({ id: 'eunha.timeline_preferences.could_not_save_the_setting', defaultMessage: 'Could not save the setting' }))
    }
  }

  return (
    <Pending when={!prefs} held={waiting}>
      <section className="space-y-2 rounded-lg border p-4">
        <h2 className="font-semibold">{t({ id: 'eunha.timeline_preferences.title', defaultMessage: 'How posts are shown' })}</h2>
        <Label className="text-sm font-normal">
          <Switch checked={prefs?.auto_play ?? false} onCheckedChange={(on) => void save({ auto_play: on })} />
          {t({ id: 'mastodon.simple_form.labels.defaults.setting_auto_play_gif', defaultMessage: 'Auto-play animated GIFs' })}
        </Label>
        <div className="space-y-1">
          <Label htmlFor="display-media" className="text-sm font-normal">
            {t({ id: 'mastodon.simple_form.labels.defaults.setting_display_media', defaultMessage: 'Media display' })}
          </Label>
          <Select
            items={Object.fromEntries(DISPLAY_MEDIA.map(([value, label]) => [value, t(label)]))}
            value={prefs?.display_media ?? 'default'}
            onValueChange={(v) => {
              if (typeof v === 'string') {
                void save({ display_media: v as Preferences['display_media'] })
              }
            }}
          >
            <SelectTrigger id="display-media" className="w-full" aria-label={t({ id: 'mastodon.simple_form.labels.defaults.setting_display_media', defaultMessage: 'Media display' })}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {DISPLAY_MEDIA.map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {t(label)}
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
