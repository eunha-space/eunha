import { useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { ExternalLink, Flag, MoreHorizontal, Pencil, Reply, Star, Trash2 } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { getStatusSource, setFavourite, updateStatus } from '../api.ts'
import { getMeId } from '../me.ts'
import { getActiveAccountId } from '../auth.ts'
import { useReadingPreferences } from '../reading-preferences.ts'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Textarea } from '@/components/ui/textarea.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx'
import { MediaAttachments } from '@/components/media-attachments.tsx'
import { Poll } from '@/components/poll.tsx'
import { PreviewCard } from '@/components/preview-card.tsx'
import { QuotedStatus } from '@/components/quoted-post.tsx'
import { DeletePostDialog } from '@/components/delete-post-dialog.tsx'
import { ReportDialog } from '@/components/report-dialog.tsx'
import { AnimateEmoji, EmojiText } from '@/components/emoji.tsx'
import { stripQuoteFallback } from '@/lib/content.ts'
import { useIsDeleted } from '@/lib/deleted-posts.ts'
import { koreanBreaks } from '@/lib/korean.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { PostContent } from '@/components/post-content.tsx'
import { currentLocale, t } from '@/i18n.tsx'

// The reader's account. `getMeId` is cached from the last `loadMe`; on a first
// visit it is not there yet, and the active account's id is the same id.
export const readerId = () => getMeId() ?? getActiveAccountId()

// A private mention opens with the handles of everyone it goes to, which in a
// chat bubble only repeats the header. The mentions at the very start of the
// first paragraph come off; one in the middle of a sentence is part of what
// was said, and stays. A message that is nothing but mentions comes back
// empty.
export function stripLeadingMentions(html: string): string {
  const root = document.createElement('div')
  root.innerHTML = html
  const first = root.firstElementChild
  if (!first || first.tagName !== 'P') return html
  const isMention = (node: ChildNode) =>
    node instanceof HTMLElement &&
    (node.classList.contains('h-card') || (node.tagName === 'A' && node.classList.contains('mention') && !node.classList.contains('hashtag')))
  let stripped = false
  while (first.firstChild) {
    const node = first.firstChild
    if (node.nodeType === Node.TEXT_NODE && !node.textContent?.trim()) {
      node.remove()
    } else if (isMention(node)) {
      node.remove()
      stripped = true
    } else {
      break
    }
  }
  if (!stripped) return html
  if (first.firstChild?.nodeType === Node.TEXT_NODE) {
    first.firstChild.textContent = first.firstChild.textContent!.replace(/^\s+/, '')
  }
  if (!first.textContent?.trim() && !first.querySelector('img')) first.remove()
  if (!root.textContent?.trim() && !root.querySelector('img')) return ''
  return root.innerHTML
}

// What a message says. The handles it opens with are how it is addressed, not
// words, so a picture sent alone says nothing. Only a message with nothing at
// all beside its handles shows them, rather than being an empty bubble.
function messageContent(status: mastodon.v1.Status): string {
  const html = status.quote ? stripQuoteFallback(status.content) : status.content
  const alone =
    status.mediaAttachments.length === 0 && !status.poll && !status.quote && !status.spoilerText
  return stripLeadingMentions(html) || (alone ? html : '')
}

/**
 * One message in a private-mention thread drawn as a chat bubble: yours on
 * the right in the primary colour, everyone else's on the left.
 *
 * A bubble carries what a status card's body does — content warning, media,
 * poll, link card, quote — but its actions sit beside it on hover (always, on
 * a touch screen) instead of in a bar under every message. Boosting is not
 * among them: a private mention cannot be boosted.
 */
export function MessageBubble({
  status: initial,
  token,
  focused,
  onReply,
}: {
  status: mastodon.v1.Status
  token: string
  // The post the thread's URL names, when it is not simply the newest.
  focused?: boolean
  onReply: (status: mastodon.v1.Status) => void
}) {
  const [status, setStatus] = useState(initial)
  const deleted = useIsDeleted(status.id)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reporting, setReporting] = useState(false)
  const { expandSpoilers } = useReadingPreferences()
  const [expanded, setExpanded] = useState(expandSpoilers || !initial.spoilerText)
  const [editing, setEditing] = useState(false)
  const [editText, setEditText] = useState('')
  const [editSpoiler, setEditSpoiler] = useState('')
  const [saving, setSaving] = useState(false)
  const [statusBefore, setStatusBefore] = useState(initial)
  if (statusBefore !== initial) {
    setStatusBefore(initial)
    setStatus(initial)
  }

  if (deleted) return null

  const mine = !!token && status.account.id === readerId()
  const remoteUrl = status.account.acct.includes('@') ? status.url : null
  const threadPath = `/@${status.account.acct}/${status.id}`
  const content = messageContent(status)
  const hasText = !!content.replace(/<[^>]*>/g, '').trim()

  const favourite = async () => {
    if (busy || !token) return
    setBusy(true)
    try {
      setStatus(await setFavourite(token, status.id, !status.favourited))
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  // Edits the source text, leading mentions included: they are who the
  // message goes to, and dropping one would drop that person. Naming anyone
  // else does not send it to them.
  const startEdit = async () => {
    try {
      const src = await getStatusSource(status.id, token)
      setEditText(src.text)
      setEditSpoiler(src.spoilerText)
      setEditing(true)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const saveEdit = async () => {
    if (saving) return
    setSaving(true)
    try {
      const updated = await updateStatus(
        status.id,
        {
          status: editText,
          spoilerText: editSpoiler,
          mediaIds: status.mediaAttachments.map((m) => m.id),
          onlyMention: status.mentions.map((m) => m.id),
        },
        token,
      )
      setStatus(updated)
      setExpanded(expandSpoilers || !updated.spoilerText)
      setEditing(false)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const actions = token && (
    <div
      className={cn(
        'flex shrink-0 items-center self-center opacity-0 transition-opacity',
        'group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100',
        mine && 'flex-row-reverse',
      )}
    >
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t({ id: 'status.reply', defaultMessage: 'Reply' })}
        onClick={() => onReply(status)}
      >
        <Reply />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t({ id: 'eunha.status_card.favourite', defaultMessage: 'Favourite' })}
        aria-pressed={status.favourited ?? false}
        disabled={busy}
        onClick={() => void favourite()}
        className={cn(status.favourited && 'text-yellow-500')}
      >
        <Star className={cn(status.favourited && 'fill-current')} />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon-sm" aria-label={t({ id: 'eunha.navigation_bar.more', defaultMessage: 'More' })} />}
        >
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align={mine ? 'end' : 'start'}>
          {remoteUrl && (
            <DropdownMenuItem render={<a href={remoteUrl} target="_blank" rel="noopener noreferrer" />}>
              <ExternalLink /> {t({ id: 'account.open_original_page', defaultMessage: 'Open original page' })}
            </DropdownMenuItem>
          )}
          {!mine && (
            <DropdownMenuItem variant="destructive" onClick={() => setReporting(true)}>
              <Flag /> {t({ id: 'eunha.status_card.report_post', defaultMessage: 'Report post' })}
            </DropdownMenuItem>
          )}
          {mine && (
            <DropdownMenuItem onClick={() => void startEdit()}>
              <Pencil /> {t({ id: 'status.edit', defaultMessage: 'Edit' })}
            </DropdownMenuItem>
          )}
          {mine && (
            <DropdownMenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
              <Trash2 /> {t({ id: 'confirmations.delete.confirm', defaultMessage: 'Delete' })}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )

  if (editing) {
    return (
      <form
        className="ml-auto w-full max-w-[80%] space-y-2"
        onSubmit={(e) => {
          e.preventDefault()
          void saveEdit()
        }}
      >
        <Input
          value={editSpoiler}
          onChange={(e) => setEditSpoiler(e.target.value)}
          placeholder={t({ id: 'eunha.status_card.content_warning_optional', defaultMessage: 'Content warning (optional)' })}
        />
        <Textarea
          value={editText}
          onChange={(e) => setEditText(e.target.value)}
          rows={3}
          className="resize-y"
          autoFocus
        />
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
            {t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}
          </Button>
          <Button type="submit" size="sm" disabled={saving || !editText.trim()}>
            {t({ id: 'lists.save', defaultMessage: 'Save' })}
          </Button>
        </div>
      </form>
    )
  }

  const hasMedia = expanded && status.mediaAttachments.length > 0
  const hasCard = status.mediaAttachments.length === 0 && !status.quote && !!status.card
  const hasBody = expanded && (hasText || !!status.poll || hasCard || !!status.quote)
  const bubbleClass = cn(
    'min-w-0 max-w-full space-y-2 rounded-2xl px-3 py-2 text-sm',
    mine
      ? 'bg-primary text-primary-foreground [&_a]:text-primary-foreground rounded-br-md [&_a]:underline'
      : 'bg-muted rounded-bl-md [&_a]:text-primary [&_a]:underline',
  )
  const edited = (inBubble: boolean) =>
    status.editedAt && (
      <Link
        to={`${threadPath}/history`}
        className={cn(
          'block text-xs no-underline hover:underline',
          mine && inBubble ? 'text-primary-foreground/70' : 'text-muted-foreground',
        )}
      >
        {t({ id: 'eunha.status_card.edited', defaultMessage: '(edited)' })}
      </Link>
    )

  return (
    <div className={cn('group flex items-end gap-1', mine && 'flex-row-reverse')}>
      {/* As in a chat, a picture stands on its own, outside any bubble, and
          the words go in a bubble under it. A content warning is a bubble of
          its own above both, since it covers both. */}
      <div
        data-message={status.id}
        className={cn(
          'flex min-w-0 max-w-[80%] flex-col gap-1',
          mine ? 'items-end' : 'items-start',
          focused && 'ring-ring rounded-2xl ring-2 ring-offset-2 ring-offset-background',
        )}
      >
        {status.spoilerText && (
          <div data-bubble className={bubbleClass}>
            <AnimateEmoji className={cn('text-xs', mine ? 'text-primary-foreground/80' : 'text-muted-foreground')}>
              <span className={koreanBreaks(status.spoilerText)}>
                <EmojiText text={status.spoilerText} emojis={status.emojis} />
              </span>
              <button
                type="button"
                onClick={() => setExpanded((e) => !e)}
                className="ml-2 font-medium underline"
              >
                {expanded ? t({ id: 'block_modal.show_less', defaultMessage: 'Show less' }) : t({ id: 'eunha.content_warning.show_more', defaultMessage: 'Show more' })}
              </button>
            </AnimateEmoji>
            {!hasMedia && !hasBody && edited(true)}
          </div>
        )}
        {hasMedia && (
          <div className="w-80 max-w-full [&>div]:mt-0">
            <MediaAttachments attachments={status.mediaAttachments} sensitive={status.sensitive} />
          </div>
        )}
        {hasBody && (
          <div data-bubble className={bubbleClass}>
            {hasText && (
              <PostContent
                key={status.id}
                buttonClassName="text-inherit"
                className="status-content rich-text break-words [&_a]:font-medium"
                html={content}
                emojis={status.emojis} mentions={status.mentions} tags={status.tags}
              />
            )}
            {status.poll && <Poll poll={status.poll} token={token} />}
            {hasCard && <PreviewCard card={status.card!} sensitive={status.sensitive} />}
            {status.quote && <QuotedStatus quote={status.quote} token={token} filterContext="thread" />}
            {edited(true)}
          </div>
        )}
        {hasMedia && !hasBody && edited(false)}
      </div>
      {actions}
      {confirmingDelete && (
        <DeletePostDialog id={status.id} token={token} onClose={() => setConfirmingDelete(false)} />
      )}
      {!mine && token && (
        <ReportDialog
          account={status.account}
          status={status}
          open={reporting}
          onOpenChange={setReporting}
          token={token}
        />
      )}
    </div>
  )
}

// Whom a message is between, apart from the reader: its author and everyone it
// mentions, as the server tells one conversation from another
// (`participant_account_ids`). Mastodon has no group to belong to: messages to
// different people are different conversations, though one answers the other.
export function audienceKey(status: mastodon.v1.Status): string {
  const me = readerId()
  return [...new Set([status.account.id, ...status.mentions.map((m) => m.id)])]
    .filter((id) => id !== me)
    .sort()
    .join(',')
}

/** Everyone a message is between but the reader. */
export function peopleOf(status: mastodon.v1.Status): { id: string; acct: string; name: string }[] {
  const { account } = status
  const people = new Map([[account.id, { id: account.id, acct: account.acct, name: account.displayName || account.username }]])
  for (const m of status.mentions) {
    if (!people.has(m.id)) people.set(m.id, { id: m.id, acct: m.acct, name: m.username })
  }
  people.delete(readerId() ?? '')
  return [...people.values()]
}

function SenderAvatar({ account }: { account: mastodon.v1.Account }) {
  const avatar = useAnimatedImage(account.avatar, account.avatarStatic)
  const name = account.displayName || account.username
  return (
    <Link to={`/@${account.acct}`} className="shrink-0" {...avatar.hover} aria-label={name}>
      <Avatar className="size-7">
        <AvatarImage src={avatar.src} alt="" />
        <AvatarFallback>{name.slice(0, 1).toUpperCase()}</AvatarFallback>
      </Avatar>
    </Link>
  )
}

const dayKey = (iso: string) => new Date(iso).toDateString()

function dayLabel(iso: string): string {
  const day = new Date(iso)
  const today = new Date()
  const days = Math.round(
    (new Date(today.toDateString()).getTime() - new Date(day.toDateString()).getTime()) / 86_400_000,
  )
  if (days >= 0 && days < 2) {
    return new Intl.RelativeTimeFormat(currentLocale(), { numeric: 'auto' }).format(-days, 'day')
  }
  return new Intl.DateTimeFormat(currentLocale(), {
    dateStyle: 'medium',
  }).format(day)
}

const timeLabel = (iso: string) =>
  new Intl.DateTimeFormat(currentLocale(), { timeStyle: 'short' }).format(new Date(iso))

// Who added whom to a group; `by` is null for the reader.
function addedLabel(by: string | null, added: string[]): string {
  const people = added.join(', ')
  return by === null
    ? t({ id: 'eunha.messages.you_added', defaultMessage: 'You added {people}' }, { people })
    : t({ id: 'eunha.messages.someone_added', defaultMessage: '{name} added {people}' }, { name: by, people })
}

// Messages from one person a few minutes apart sit together as one run, with
// one name above and one avatar and time below, as chat windows draw them.
const RUN_GAP_MS = 5 * 60_000

/** A message in one line of plain text; one that is only media, by its description. */
export function excerpt(status: mastodon.v1.Status): string {
  const el = document.createElement('div')
  el.innerHTML = messageContent(status)
  const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
  if (text || status.spoilerText) return text || status.spoilerText
  const media = status.mediaAttachments[0]
  if (!media) return ''
  return media.description || t({ id: 'eunha.media_attachments.attachment', defaultMessage: 'Attachment' })
}

/**
 * A private-mention thread as a chat: oldest at the top, runs of bubbles by
 * sender, a line where the day changes. A line also says where somebody was
 * added, as they did not see what is above it: apart from that every message
 * must be between the same people (`audienceKey`), because bubbles claim that
 * everyone saw them all.
 */
export function MessageList({
  messages,
  token,
  focusedId,
  onReply,
}: {
  messages: mastodon.v1.Status[]
  token: string
  focusedId?: string
  onReply: (status: mastodon.v1.Status) => void
}) {
  const me = readerId()
  // Names above runs only help when more than one other person talks.
  const group = audienceKey(messages[0]!).includes(',')
  const byId = new Map(messages.map((m) => [m.id, m]))
  // By display name, for those who have said something.
  const names = new Map(messages.map((m) => [m.account.id, m.account.displayName || m.account.username]))

  return (
    <div className="space-y-0.5">
      {messages.map((m, i) => {
        const prev = messages[i - 1]
        const next = messages[i + 1]
        const newDay = !prev || dayKey(prev.createdAt) !== dayKey(m.createdAt)
        const sameRun = (a?: mastodon.v1.Status, b?: mastodon.v1.Status) =>
          !!a && !!b &&
          a.account.id === b.account.id &&
          dayKey(a.createdAt) === dayKey(b.createdAt) &&
          Math.abs(Date.parse(b.createdAt) - Date.parse(a.createdAt)) < RUN_GAP_MS
        const before = prev && new Set(audienceKey(prev).split(','))
        const added = before ? peopleOf(m).filter((a) => !before.has(a.id)) : []
        const runStart = newDay || added.length > 0 || !sameRun(prev, m)
        const runEnd = !sameRun(m, next) || (!!next && dayKey(next.createdAt) !== dayKey(m.createdAt))
        const mine = m.account.id === me
        // A reply to something other than the message just above it says
        // what it answers, since the thread is drawn flat.
        const repliedTo = m.inReplyToId && m.inReplyToId !== prev?.id ? byId.get(m.inReplyToId) : undefined

        return (
          <div key={m.id}>
            {newDay && (
              <p className="text-muted-foreground py-3 text-center text-xs first-letter:uppercase">
                {dayLabel(m.createdAt)}
              </p>
            )}
            {added.length > 0 && (
              <p className="text-muted-foreground py-3 text-center text-xs">
                {addedLabel(mine ? null : names.get(m.account.id)!, added.map((a) => names.get(a.id) ?? a.name))}
              </p>
            )}
            {runStart && group && !mine && (
              <p className="text-muted-foreground mt-3 mb-0.5 ml-9 text-xs">
                <EmojiText text={m.account.displayName || m.account.username} emojis={m.account.emojis} />
              </p>
            )}
            {repliedTo && (
              <p
                className={cn(
                  'text-muted-foreground mt-2 mb-0.5 flex max-w-[80%] items-center gap-1 truncate text-xs',
                  mine ? 'ml-auto justify-end' : 'ml-9',
                )}
              >
                <Reply className="size-3 shrink-0" />
                <span className="truncate">
                  {(repliedTo.account.id === me
                    ? t({ id: 'eunha.messages.you', defaultMessage: 'You' })
                    : repliedTo.account.displayName || repliedTo.account.username) + ': ' + excerpt(repliedTo)}
                </span>
              </p>
            )}
            <div className={cn('flex items-end gap-2', runStart && !newDay && 'mt-2')}>
              {!mine && (runEnd ? <SenderAvatar account={m.account} /> : <span className="w-7 shrink-0" />)}
              <div className="min-w-0 flex-1">
                <MessageBubble
                  status={m}
                  token={token}
                  focused={m.id === focusedId && m.id !== messages.at(-1)?.id}
                  onReply={onReply}
                />
              </div>
            </div>
            {runEnd && (
              <p className={cn('text-muted-foreground mt-0.5 text-xs', mine ? 'text-right' : 'ml-9')}>
                {timeLabel(m.createdAt)}
              </p>
            )}
          </div>
        )
      })}
    </div>
  )
}
