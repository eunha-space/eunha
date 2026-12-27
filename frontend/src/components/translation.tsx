// The offer to translate a post or a bio, and the way back.
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import type { mastodon } from '../masto.ts'
import { getTranslationLanguages, translateProfile, TranslationRestricted, type TranslationLanguages } from '../api.ts'
import { profileLanguageOf } from '../eunha-api.ts'
import { Button } from '@/components/ui/button.tsx'
import { currentLocale, t } from '@/i18n.tsx'
import { hasWords } from '@/lib/content.ts'
import { useKeptState } from '@/lib/kept-state.ts'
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

const LANGUAGES_KEY = 'eunha:translation-languages'

function readKnownLanguages(): TranslationLanguages | undefined {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(LANGUAGES_KEY) ?? 'null')
    return kept && typeof kept === 'object' ? (kept as TranslationLanguages) : undefined
  } catch {
    return undefined
  }
}

/** What the server will translate between, asked once a page load and shared by
 *  all. Kept for the next load, which draws posts with the line that offers a
 *  translation: put in once the server answers, it moves what is under it. */
let knownLanguages = readKnownLanguages()

function keepLanguages(languages: TranslationLanguages) {
  // Only what a reader here can be offered: the whole list is long.
  const kept = Object.fromEntries(
    Object.entries(languages)
      .map(([from, to]) => [from, to.filter((code) => code in SCRIPTS)] as const)
      .filter(([, to]) => to.length > 0),
  )
  knownLanguages = kept
  try {
    localStorage.setItem(LANGUAGES_KEY, JSON.stringify(kept))
  } catch {
    // The next load asks before it offers.
  }
  return kept
}

let asking: Promise<TranslationLanguages> | undefined
const askLanguages = () =>
  (asking ??= getTranslationLanguages().then((l) => (l ? keepLanguages(l) : (knownLanguages ?? NONE))))

const NONE: TranslationLanguages = {}

export function useTranslationLanguages(enabled: boolean): TranslationLanguages {
  const [languages, setLanguages] = useState(knownLanguages)
  useEffect(() => {
    if (!enabled) return
    let live = true
    void askLanguages().then((l) => {
      if (live) setLanguages(l)
    })
    return () => {
      live = false
    }
  }, [enabled])
  return (enabled && languages) || NONE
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

/**
 * A translation asked for with `request` when first shown, and kept for `of`,
 * what is translated, as is whether it is shown.
 */
export function useTranslation<T>(of: string, request: () => Promise<T>) {
  const [translation, setTranslation] = useKeptState<{ result: T; shown: boolean } | null>(
    `translation:${readerLanguage()}:${of}`,
    null,
  )
  const [busy, setBusy] = useState(false)

  const toggle = async () => {
    if (translation) {
      setTranslation({ ...translation, shown: !translation.shown })
      return
    }
    setBusy(true)
    try {
      setTranslation({ result: await request(), shown: true })
    } catch (e) {
      const url = e instanceof TranslationRestricted ? e.url : null
      if (e instanceof TranslationRestricted) {
        toast(e.message, {
          action: url
            ? {
                label: t({ id: 'eunha.translation.learn_more', defaultMessage: 'Learn more' }),
                onClick: () => window.open(url, '_blank', 'noopener'),
              }
            : undefined,
        })
      } else toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return { shown: translation?.shown ? translation.result : null, busy, toggle }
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
  shown: { detected_source_language: string | null } | null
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
          {t({ id: 'eunha.status_card.translated_from', defaultMessage: 'Translated from {lang}' }, { lang })}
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

/**
 * The translation of an account's bio and fields, `null` while they are shown
 * as written, and the line that offers it, `null` when there is none to offer.
 */
export function useProfileTranslation(account: mastodon.v1.Account | null, token: string | null) {
  const languages = useTranslationLanguages(!!token)
  const { shown, busy, toggle } = useTranslation(
    JSON.stringify([account?.id, account?.note, account?.fields]),
    () => translateProfile(account!.id, token!, readerLanguage()),
  )
  const language = account ? profileLanguageOf(account) : 'und'
  // Fields alone are often a word or two, such as "GitHub", so they are
  // offered only in a language that is known.
  const offered =
    !!token &&
    !!account &&
    isForeign(languages, language, account.note) &&
    (hasWords(account.note) || language !== 'und')
  const line = (className: string) =>
    offered ? (
      <TranslationLine
        className={className}
        shown={shown}
        language={language}
        busy={busy}
        onToggle={toggle}
        label={t({ id: 'eunha.profile.translate_profile', defaultMessage: 'Translate profile' })}
      />
    ) : null
  return { shown, line }
}
