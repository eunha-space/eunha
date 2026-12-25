import { Globe, Lock, LockOpen, TriangleAlert } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { getMeId } from '../me.ts'
import { t } from '@/i18n.tsx'
import { FormattedMessage } from 'react-intl'

/**
 * Advice, never a blocker.
 *
 * Mastodon 5.0 puts these between the text and the footer: things worth
 * knowing before you post that are not errors and must not stop you posting.
 * Each one names a consequence rather than a rule.
 *
 * Two weights: something the writer can act on (alt text) is a tinted box
 * with a warning sign; who will see the post is a line of muted text, since
 * it follows from the account's setting and is not changed here. It is left
 * out where it says nothing new: a public account's post is public.
 */
export function ComposeHints({
  replyTo,
  visibility,
  attachments,
  parentAuthorFollows,
}: {
  replyTo?: mastodon.v1.Status | null
  visibility: mastodon.v1.StatusVisibility
  attachments: mastodon.v1.MediaAttachment[]
  /** Whether the author of the post answered follows the reader; undefined
   *  until that is known. */
  parentAuthorFollows?: boolean
}) {
  const hints: { key: string; body: React.ReactNode }[] = []
  const reach: string[] = []
  const answersFollowersOnly = replyTo?.visibility === 'private'

  if (visibility === 'private') {
    reach.push(t({ id: 'eunha.compose_hints.only_followers', defaultMessage: 'Only your followers can see this.' }))
    // A followers-only post reaches nobody it only names
    // (`followers-only-posts-followers-alone`), the account answered included.
    if (replyTo && replyTo.account.id !== getMeId() && parentAuthorFollows === false) {
      reach.push(
        t(
          { id: 'eunha.compose_hints.parent_author_does_not_follow', defaultMessage: '{name} does not follow you, so they will not see your reply.' },
          { name: replyTo.account.displayName || replyTo.account.username },
        ),
      )
    }
  } else if (visibility === 'unlisted') {
    reach.push(t({ id: 'eunha.compose_hints.quiet_public', defaultMessage: 'Anyone can see it, but it stays out of public feeds and search.' }))
  } else if (visibility === 'public' && answersFollowersOnly) {
    reach.push(t({ id: 'eunha.compose_hints.reply_is_public', defaultMessage: 'Anyone can see your reply.' }))
  }
  const ReachIcon = visibility === 'private' ? Lock : visibility === 'unlisted' ? LockOpen : Globe

  // As Mastodon's `selectIsFollowersReply`, not for a reply to one's own
  // post, whose readers are one's own followers already. Nor for a reply
  // sent as a direct message: it reaches only whom it mentions, the author
  // among them, so nobody is left reading it without its parent.
  const followersReply =
    replyTo && answersFollowersOnly && replyTo.account.id !== getMeId() && visibility !== 'direct' ? (
      <FormattedMessage
        id="eunha.compose_hints.followers_reply"
        defaultMessage="Only people following <b>@{acct}</b> can see the post you're replying to."
        values={{
          acct: replyTo.account.acct,
          b: (chunks) => <b className="font-medium wrap-anywhere">{chunks}</b>,
        }}
      />
    ) : null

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

  if (hints.length === 0 && reach.length === 0 && !followersReply) return null

  return (
    <div className="flex flex-col gap-1.5">
      {(reach.length > 0 || followersReply) && (
        <p data-testid="compose-reach" className="text-muted-foreground flex items-start gap-1.5 px-1 text-xs">
          <ReachIcon className="mt-px size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 wrap-anywhere">
            {reach.join(' ')}
            {reach.length > 0 && followersReply && ' '}
            {followersReply}
          </span>
        </p>
      )}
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
