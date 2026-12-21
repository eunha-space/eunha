import { Languages } from 'lucide-react'
import { defineMessages, useIntl } from 'react-intl'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button.tsx'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx'
import { LOCALES, useLocale, type Locale } from '@/i18n.tsx'

const messages = defineMessages({
  language: { id: 'mastodon.admin.statuses.language', defaultMessage: 'Language' },
  saveFailed: {
    id: 'eunha.language.save_failed',
    defaultMessage: 'Could not save the language to your account',
  },
})

// Each language is named in itself, so it can be found from any other.
function LanguageItems() {
  const intl = useIntl()
  const { locale, setLocale } = useLocale()
  const choose = (code: Locale) =>
    setLocale(code).catch(() => toast.error(intl.formatMessage(messages.saveFailed)))
  return (
    <DropdownMenuRadioGroup
      value={locale}
      onValueChange={(code) => {
        if (LOCALES.some((l) => l.code === code)) void choose(code as Locale)
      }}
    >
      {LOCALES.map(({ code, name }) => (
        <DropdownMenuRadioItem key={code} value={code} lang={code} closeOnClick>
          {name}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  )
}

// In the account menu, beside the theme pill: the interface language, which
// is the account's own and so follows it to other browsers, and its mail.
export function LanguageSubmenu() {
  const intl = useIntl()
  const { locale } = useLocale()
  const current = LOCALES.find((l) => l.code === locale)?.name
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Languages />
        <span className="flex-1">
          {intl.formatMessage(messages.language)}
        </span>
        <span className="text-muted-foreground text-xs">{current}</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <LanguageItems />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

// Signed out, beside the theme pill and as tall: the same choice, kept in
// this browser.
export function LanguageButton() {
  const intl = useIntl()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="outline"
            size="icon"
            className="rounded-lg"
            aria-label={intl.formatMessage(messages.language)}
            title={intl.formatMessage(messages.language)}
          />
        }
      >
        <Languages />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-auto">
        <LanguageItems />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// In the phone drawer's account panel, beside the theme switch and shaped
// like it: each language a segment, named in itself, so choosing one opens
// no menu over the drawer. While there are two languages they fit side by
// side; more would want a list instead.
export function LanguageToggle() {
  const intl = useIntl()
  const { locale, setLocale } = useLocale()
  return (
    <ToggleGroup
      aria-label={intl.formatMessage(messages.language)}
      size="sm"
      spacing={0}
      value={[locale]}
      onValueChange={(value) => {
        const next = value.find((v) => v !== locale) ?? value[0]
        if (LOCALES.some((l) => l.code === next) && next !== locale) {
          setLocale(next as Locale).catch(() => toast.error(intl.formatMessage(messages.saveFailed)))
        }
      }}
      className="h-8 rounded-lg! border p-[3px]"
    >
      {LOCALES.map(({ code, name }) => (
        <ToggleGroupItem
          key={code}
          value={code}
          lang={code}
          className="text-muted-foreground aria-pressed:text-foreground aria-pressed:bg-muted h-full min-w-0 rounded-[calc(var(--radius-lg)-3px)]! px-2 text-xs"
        >
          {name}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
