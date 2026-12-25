import type { ReactNode } from 'react'

import type { mastodon } from '../masto.ts'
import { t } from '@/i18n.tsx'

// Handles as they are written in a post. Mastodon's own pattern, minus the
// lookahead cases that only matter inside rendered HTML.
const MENTION = /@([a-z0-9_]+(?:[.-]+[a-z0-9_]+)*(?:@[\w.-]+\w)?)/gi

/**
 * Whom a message goes to, in the order they are named: the account answered,
 * though its handle may have been deleted from the text, then those the text
 * names.
 */
export function audience(
  text: string,
  replyTo: mastodon.v1.Status | null | undefined,
  meAcct: string | null,
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const add = (acct: string) => {
    const key = acct.toLowerCase()
    if (!acct || key === meAcct?.toLowerCase() || seen.has(key)) return
    seen.add(key)
    out.push(acct)
  }
  if (replyTo) add(replyTo.account.acct)
  for (const m of text.matchAll(MENTION)) add(m[1])
  return out
}

/**
 * Whom a message is to. Only a message says so here: what a post reaches
 * follows from the account's own setting, and is told by `ComposeHints` where
 * it is not simply everyone. Nothing here changes who sees it.
 */
export function ComposeAudience({
  text,
  replyTo,
  meAcct,
  recipients,
}: {
  text: string
  replyTo?: mastodon.v1.Status | null
  meAcct: string | null
  // The field that chooses whom a new message goes to. An answer to one goes
  // to those it names.
  recipients?: ReactNode
}) {
  const people = audience(text, replyTo, meAcct)
  // The account replied to goes by its name, because it is in hand; a handle
  // typed into the box is only ever a handle.
  const lead =
    replyTo && people[0] === replyTo.account.acct
      ? replyTo.account.displayName || replyTo.account.username
      : people[0] && `@${people[0]}`
  const others = people.length - 1

  return (
    <>
      <span className="text-muted-foreground text-xs">
        {t({ id: 'eunha.compose_audience.to', defaultMessage: 'To:' })}
      </span>
      {recipients || (
        <span className="min-w-0 truncate text-xs font-medium">
          {lead || t({ id: 'eunha.compose_audience.nobody_yet', defaultMessage: 'Nobody yet' })}
          {others > 0
            ? t({ id: 'eunha.compose_audience.and_others', defaultMessage: '{count, plural, one { + # other} other { + # others}}' }, { count: others })
            : ''}
        </span>
      )}
    </>
  )
}
