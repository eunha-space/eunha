import { Laptop, Moon, Sun } from 'lucide-react'
import { defineMessages, useIntl } from 'react-intl'

import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group.tsx'
import { useTheme } from '@/components/theme-provider.tsx'

const messages = defineMessages({
  theme: { id: 'eunha.theme.label', defaultMessage: 'Theme' },
  light: { id: 'mastodon.color_scheme.light', defaultMessage: 'Light' },
  dark: { id: 'mastodon.color_scheme.dark', defaultMessage: 'Dark' },
  system: { id: 'eunha.theme.system', defaultMessage: 'System' },
})

const themes = [
  { value: 'light', label: messages.light, icon: Sun },
  { value: 'dark', label: messages.dark, icon: Moon },
  { value: 'system', label: messages.system, icon: Laptop },
] as const

type Theme = (typeof themes)[number]['value']

const isTheme = (value: unknown): value is Theme =>
  themes.some((theme) => theme.value === value)

// Light, Dark and System as one pill, the chosen one filled, cornered like
// the account menu rather than rounded off. It is as tall as an ordinary
// button (h-8), so it lines up with the language button beside it at the
// foot of the rail and the drawer.
export function ModeToggle() {
  const { theme, setTheme } = useTheme()
  const intl = useIntl()

  return (
    <ToggleGroup
      aria-label={intl.formatMessage(messages.theme)}
      size="sm"
      spacing={0}
      value={[theme]}
      onValueChange={(value) => {
        // Pressing the chosen segment again would empty the group; keep it.
        const next = value.find((v) => v !== theme) ?? value[0]
        if (isTheme(next)) setTheme(next)
      }}
      className="h-8 rounded-lg! border p-[3px]"
    >
      {themes.map(({ value, label, icon: Icon }) => (
        <ToggleGroupItem
          key={value}
          value={value}
          aria-label={intl.formatMessage(label)}
          title={intl.formatMessage(label)}
          className="text-muted-foreground aria-pressed:text-foreground aria-pressed:bg-muted h-full w-8 min-w-0 rounded-[calc(var(--radius-lg)-3px)]! px-0"
        >
          <Icon />
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
