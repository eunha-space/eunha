// The offer to translate a post or a bio, and the way back.
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { getTranslationLanguages, type TranslationLanguages } from '../api.ts'
import { Button } from '@/components/ui/button.tsx'
import { currentLocale, t } from '@/i18n.tsx'
import { hasWords } from '@/lib/content.ts'
import { cn, errorMessage } from '@/lib/utils.ts'

// The language the reader reads, as Mastodon's web client compares it: the
// interface locale without its region.
export const readerLanguage = () => currentLocale().split(/[_-]/)[0]!

// What each interface language is written in.
const SCRIPTS: Record<string, RegExp> = { en: /\p{Script=Latin}/u, ko: /\p{Script=Hangul}/u }

function languageName(code: string): string {
  try {
    return new Intl.DisplayNames([currentLocale()], { type: 'language' }).of(code) ?? code
  } catch {
    return code
  }
}

/** What the server will translate between, asked once and shared by all. */
export function useTranslationLanguages(enabled: boolean): TranslationLanguages {
  const [languages, setLanguages] = useState<TranslationLanguages>({})
  useEffect(() => {
    if (!enabled) return
    let live = true
    getTranslationLanguages().then((l) => {
      if (live) setLanguages(l)
    })
    return () => {
      live = false
    }
  }, [enabled])
  return languages
}

/**
 * Whether to offer the reader a translation of `html`, which is in `language`,
 * `und` when that is unknown. Text in an unknown language that could be the
 * reader's own, going by its script, is taken to be.
 */
export function isForeign(languages: TranslationLanguages, language: string, html: string): boolean {
  const reader = readerLanguage()
  if (!(languages[language] ?? []).includes(reader)) return false
  return language !== 'und' || !SCRIPTS[reader]?.test(html.replace(/<[^>]*>|&\w+;/g, ''))
}

/** `isForeign`, of something with words to translate. */
export const isTranslatable = (languages: TranslationLanguages, language: string, html: string) =>
  isForeign(languages, language, html) && hasWords(html)

/**
 * A translation asked for with `request` when first shown, and kept until
 * `of`, what is translated, changes.
 */
export function useTranslation<T>(of: string, request: () => Promise<T>) {
  const [translation, setTranslation] = useState<{ of: string; result: T } | null>(null)
  const [wanted, setWanted] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setTranslation(null)
    setWanted(false)
  }, [of])

  const kept = translation?.of === of ? translation.result : null
  const toggle = async () => {
    if (wanted || kept) {
      setWanted(!wanted)
      return
    }
    setBusy(true)
    try {
      setTranslation({ of, result: await request() })
      setWanted(true)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return { shown: wanted ? kept : null, busy, toggle }
}

/**
 * As on X: a line of text under a text offers its translation, and once it is
 * there says what it is from, beside the way back.
 */
export function TranslationLine({
  shown,
  language,
  busy,
  onToggle,
  label,
  className,
}: {
  shown: { detected_source_language: string | null; provider: string | null } | null
  /** What the text is in, should the service not say. */
  language: string
  busy: boolean
  onToggle: () => void
  /** What offers the translation. */
  label: string
  className?: string
}) {
  const lang = languageName(shown?.detected_source_language || language)
  return (
    <div className={cn('text-muted-foreground flex flex-wrap items-center gap-x-2', className)}>
      {shown && (
        <span>
          {shown.provider
            ? t(
                { id: 'status.translated_from_with', defaultMessage: 'Translated from {lang} using {provider}' },
                { lang, provider: shown.provider },
              )
            : t({ id: 'eunha.status_card.translated_from', defaultMessage: 'Translated from {lang}' }, { lang })}
        </span>
      )}
      <Button
        variant="link"
        size="sm"
        className="h-auto p-0 text-[length:inherit] font-normal"
        disabled={busy}
        aria-busy={busy}
        onClick={onToggle}
      >
        {busy
          ? t({ id: 'eunha.status_card.translating', defaultMessage: 'Translating…' })
          : shown
            ? t({ id: 'status.show_original', defaultMessage: 'Show original' })
            : label}
      </Button>
    </div>
  )
}
