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
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx'
import { LOCALES, useLocale, type Locale } from '@/i18n.tsx'
import { cn } from '@/lib/utils.ts'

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

// Beside the theme pill at the foot of the rail and the drawer, and as tall:
// the language it is in, named in itself, so it can be found from any other.
// Signed out the choice is kept in this browser; signed in it is the
// account's, and follows it to other browsers and its mail.
export function LanguageButton({ className }: { className?: string }) {
  const intl = useIntl()
  const { locale } = useLocale()
  const current = LOCALES.find((l) => l.code === locale)?.name
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="outline"
            size="sm"
            className={cn(
              // Drawn as the theme pill beside it is: its border, and no fill
              // of its own, so the two read as one pair over any ground.
              'h-8 justify-start gap-1.5 rounded-lg bg-transparent px-2.5 text-xs font-normal dark:border-border dark:bg-transparent',
              className,
            )}
            aria-label={intl.formatMessage(messages.language)}
            title={intl.formatMessage(messages.language)}
          />
        }
      >
        <Languages className="size-4" />
        <span className="truncate" lang={locale}>{current}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-auto">
        <LanguageItems />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// In Settings, beside the theme switch and shaped like it: each language a
// segment, named in itself. While there are two languages they fit side by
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
