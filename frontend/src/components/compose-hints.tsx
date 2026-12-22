import { TriangleAlert } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { getMeId } from '../me.ts'
import { t } from '@/i18n.tsx'
import { FormattedMessage } from 'react-intl'
import { fullAcct } from '@/lib/handle.ts'

/**
 * Advice, never a blocker.
 *
 * Mastodon 5.0 puts these between the text and the footer: things worth
 * knowing before you post that are not errors and must not stop you posting.
 * Each one names a consequence rather than a rule.
 *
 * Two weights: something the writer can act on (alt text) is a tinted box
 * with a warning sign; a fact about where the post lands (a followers-only
 * parent) is a line of muted text, since there is nothing to fix.
 */
export function ComposeHints({
  replyTo,
  visibility,
  unreached = [],
  attachments,
}: {
  replyTo?: mastodon.v1.Status | null
  visibility: mastodon.v1.StatusVisibility
  // Whom the post names on other servers, when it stays on this one.
  unreached?: string[]
  attachments: mastodon.v1.MediaAttachment[]
}) {
  const hints: { key: string; body: React.ReactNode }[] = []
  const notes: { key: string; body: React.ReactNode }[] = []

  // As Mastodon's `selectIsFollowersReply`, not for a reply to one's own
  // post, whose readers are one's own followers already. Nor for a reply
  // sent as a direct message: it reaches only whom it mentions, the author
  // among them, so nobody is left reading it without its parent.
  if (replyTo?.visibility === 'private' && replyTo.account.id !== getMeId() && visibility !== 'direct') {
    notes.push({
      key: 'followers-reply',
      body: (
        <FormattedMessage
          id="eunha.compose_hints.followers_reply"
          defaultMessage="Only people following <b>@{acct}</b> can see the post you're replying to."
          values={{
            acct: fullAcct(replyTo.account.acct),
            b: (chunks) => <b className="font-medium">{chunks}</b>,
          }}
        />
      ),
    })
  }

  if (unreached.length > 0) {
    notes.push({
      key: 'unreached',
      body: t(
        {
          id: 'eunha.compose_hints.unreached',
          defaultMessage: 'This post stays on this server, so {accounts} will not see it.',
        },
        { accounts: unreached.map((acct) => `@${acct}`).join(', ') },
      ),
    })
  }

  const missingAlt = attachments.filter((a) => !a.description).length
  if (missingAlt > 0) {
    hints.push({
      key: 'missing-alt',
      body:
        missingAlt === 1 && attachments.length === 1
          ? t({ id: 'compose.hints.missing-alt', defaultMessage: 'Your attachment is missing alt text.' })
          : t({ id: 'compose.hints.missing-alt-many', defaultMessage: 'One or more of your attachments are missing alt text.' }),
    })
  }

  if (hints.length === 0 && notes.length === 0) return null

  return (
    <div className="flex flex-col gap-1.5">
      {notes.map((note) => (
        <p key={note.key} className="text-muted-foreground px-1 text-xs">
          {note.body}
        </p>
      ))}
      {hints.map((hint) => (
        <p
          key={hint.key}
          className="text-muted-foreground bg-muted flex items-start gap-2 rounded-md px-2.5 py-2 text-xs"
        >
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span>{hint.body}</span>
        </p>
      ))}
    </div>
  )
}
