import { useState } from 'react'
import { toast } from 'sonner'
import { defineMessage, type MessageDescriptor } from 'react-intl'

import {
  CORNERS,
  TEXT_SIZES,
  getAppearance,
  setAppearance,
  type Corners,
  type TextSize,
} from '../appearance.ts'
import { updatePreferences } from '../security-api.ts'
import { applyPreferences } from '../reading-preferences.ts'
import { LanguageToggle } from '@/components/language-menu.tsx'
import { ModeToggle } from '@/components/mode-toggle.tsx'
import { PALETTES, siteHasCustomPalette, useTheme, type DrawnPalette } from '@/components/theme-provider.tsx'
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
import { t } from '@/i18n.tsx'

const TEXT_SIZE_LABELS: Record<TextSize, MessageDescriptor> = {
  small: defineMessage({ id: 'eunha.appearance.text_size_small', defaultMessage: 'Small' }),
  medium: defineMessage({ id: 'eunha.appearance.text_size_medium', defaultMessage: 'Medium' }),
  large: defineMessage({ id: 'eunha.appearance.text_size_large', defaultMessage: 'Large' }),
  larger: defineMessage({ id: 'eunha.appearance.text_size_larger', defaultMessage: 'Larger' }),
}

const CORNER_LABELS: Record<Corners, MessageDescriptor> = {
  square: defineMessage({ id: 'eunha.appearance.corners_square', defaultMessage: 'Square' }),
  rounded: defineMessage({ id: 'eunha.appearance.corners_rounded', defaultMessage: 'Rounded' }),
  round: defineMessage({ id: 'eunha.appearance.corners_round', defaultMessage: 'Round' }),
}

/** A labelled select over a fixed list of choices. */
function Choice<T extends string>({ id, label, value, choices, onChange }: {
  id: string
  label: string
  value: T
  choices: [T, string][]
  onChange: (value: T) => void
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-sm font-normal">{label}</Label>
      <Select
        items={Object.fromEntries(choices)}
        value={value}
        onValueChange={(v) => {
          if (typeof v === 'string' && choices.some(([c]) => c === v)) onChange(v as T)
        }}
      >
        <SelectTrigger id={id} className="w-full" aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {choices.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  )
}

/**
 * The theme, text size and corner roundness this browser draws with, and the
 * account's palette, reduced motion and contrast (`web.theme_color`,
 * `web.reduce_motion`, `web.contrast`), which follow it to every browser.
 */
export function AppearanceSettings({ token }: { token: string }) {
  const { palette, setPalette } = useTheme()
  const [appearance, setLocal] = useState(getAppearance)

  const change = (changes: Parameters<typeof setAppearance>[0]) => setLocal(setAppearance(changes))

  const saveToAccount = async (
    changes: { reduce_motion?: boolean; contrast?: 'auto' | 'high' },
    drawn: Parameters<typeof setAppearance>[0],
  ) => {
    const before = getAppearance()
    change(drawn)
    try {
      applyPreferences(await updatePreferences(token, changes))
      setLocal(getAppearance())
    } catch {
      change({ reduceMotion: before.reduceMotion, highContrast: before.highContrast })
      toast.error(t({ id: 'eunha.timeline_preferences.could_not_save_the_setting', defaultMessage: 'Could not save the setting' }))
    }
  }

  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h2 className="font-semibold">{t({ id: 'eunha.appearance.title', defaultMessage: 'Look and feel' })}</h2>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm">{t({ id: 'eunha.theme.label', defaultMessage: 'Theme' })}</span>
        <ModeToggle />
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm">{t({ id: 'mastodon.admin.statuses.language', defaultMessage: 'Language' })}</span>
        <LanguageToggle />
      </div>
      <Choice
        id="appearance-palette"
        label={t({ id: 'eunha.settings.color_palette', defaultMessage: 'Color palette' })}
        value={palette}
        choices={[
          // The administrator's own colour, while the site has one; choosing
          // it clears the account's choice, so it follows the site's.
          ...(siteHasCustomPalette()
            ? [['custom', t({ id: 'eunha.settings.palette_site', defaultMessage: 'This server’s colour' })] as [DrawnPalette, string]]
            : []),
          ...(Object.entries(PALETTES) as [DrawnPalette, string][]),
        ]}
        onChange={(chosen) => {
          setPalette(chosen)
          // The palette follows the account (`web.theme_color`).
          updatePreferences(token, { theme_color: chosen === 'custom' ? '' : chosen }).catch(() =>
            toast.error(t({ id: 'eunha.timeline_preferences.could_not_save_the_setting', defaultMessage: 'Could not save the setting' })),
          )
        }}
      />
      <Choice
        id="appearance-text-size"
        label={t({ id: 'eunha.appearance.text_size', defaultMessage: 'Text size' })}
        value={appearance.textSize}
        choices={TEXT_SIZES.map((s) => [s, t(TEXT_SIZE_LABELS[s])])}
        onChange={(textSize) => change({ textSize })}
      />
      <Choice
        id="appearance-corners"
        label={t({ id: 'eunha.appearance.corners', defaultMessage: 'Corners' })}
        value={appearance.corners}
        choices={CORNERS.map((c) => [c, t(CORNER_LABELS[c])])}
        onChange={(corners) => change({ corners })}
      />
      <p className="text-muted-foreground text-xs">
        {t({ id: 'eunha.appearance.stored_in_this_browser', defaultMessage: 'The theme, text size and corners are kept in this browser. The palette and the settings below follow your account.' })}
      </p>
      <Label className="text-sm font-normal">
        <Switch
          checked={appearance.reduceMotion}
          onCheckedChange={(on) => void saveToAccount({ reduce_motion: on }, { reduceMotion: on })}
        />
        {t({ id: 'mastodon.simple_form.labels.defaults.setting_reduce_motion', defaultMessage: 'Reduce motion in animations' })}
      </Label>
      <Label className="text-sm font-normal">
        <Switch
          checked={appearance.highContrast}
          onCheckedChange={(on) =>
            void saveToAccount({ contrast: on ? 'high' : 'auto' }, { highContrast: on })
          }
        />
        {t({ id: 'eunha.appearance.high_contrast', defaultMessage: 'Increase contrast' })}
      </Label>
    </section>
  )
}
