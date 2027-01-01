import { useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { Copy, ExternalLink, Flag, Heart, MoreHorizontal, Pencil, Reply, Trash2, type LucideIcon } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { getStatusSource, setFavourite, updateStatus } from '../api.ts'
import { setReaction } from '../eunha-api.ts'
import { getMeId } from '../me.ts'
import { getActiveAccountId } from '../auth.ts'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { useLongPress } from '@/hooks/use-long-press.ts'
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
import { MessageReact } from '@/components/message-react.tsx'
import { MessageReactions } from '@/components/message-reactions.tsx'
import { MediaAttachments } from '@/components/media-attachments.tsx'
import { Poll } from '@/components/poll.tsx'
import { PreviewCard } from '@/components/preview-card.tsx'
import { QuotedStatus } from '@/components/quoted-post.tsx'
import { discardChanges, useConfirm } from '@/components/confirm.tsx'
import { DeletePostDialog } from '@/components/delete-post-dialog.tsx'
import { ReportDialog } from '@/components/report-dialog.tsx'
import { AnimateEmoji, EmojiText } from '@/components/emoji.tsx'
import { accountIdsOf } from '@/lib/open-chats.ts'
import { tapFeedback } from '@/lib/haptics.ts'
import { actedOn, currentPost } from '@/lib/acted.ts'
import { localizeLinks, stripQuoteFallback } from '@/lib/content.ts'
import { useIsDeleted } from '@/lib/deleted-posts.ts'
import { koreanBreaks } from '@/lib/korean.ts'
import { useOpenedWarning } from '@/lib/opened-warnings.ts'
import { LIKE, ownReaction } from '@/lib/own-reaction.ts'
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

// A message's words as plain text, its lines and paragraphs apart, to copy.
function plainText(html: string): string {
  const el = document.createElement('div')
  el.innerHTML = html
  for (const br of el.querySelectorAll('br')) br.replaceWith('\n')
  for (const p of el.querySelectorAll('p')) p.append('\n\n')
  return (el.textContent ?? '').trim()
}

/**
 * One message in a private-mention thread drawn as a chat bubble: yours on
 * the right in the primary colour, everyone else's on the left.
 *
 * A bubble carries what a status card's body does — content warning, media,
 * poll, link card, quote — but its actions sit beside it on hover instead of in
 * a bar under every message. Boosting is not among them: a private mention
 * cannot be boosted. A finger held on a message has them all, the emoji to react
 * with first, so its text is not selected by touch and is copied from there.
 */
export function MessageBubble({
  status: initial,
  token,
  focused,
  onReply,
  onDeleted,
}: {
  status: mastodon.v1.Status
  token: string
  // The post the thread's URL names, when it is not simply the newest.
  focused?: boolean
  onReply: (status: mastodon.v1.Status) => void
  /** The reader deleted the message from here. */
  onDeleted?: (id: string) => void
}) {
  const [status, setStatus] = useState(() => currentPost(initial))
  const changed = (next: mastodon.v1.Status) => {
    actedOn(next)
    setStatus(next)
  }
  const deleted = useIsDeleted(status.id)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reporting, setReporting] = useState(false)
  const [expanded, setExpanded] = useOpenedWarning(status)
  const [editing, setEditing] = useState(false)
  const [editText, setEditText] = useState('')
  const [editSpoiler, setEditSpoiler] = useState('')
  // What the edit started from.
  const [editFrom, setEditFrom] = useState({ text: '', spoiler: '' })
  const confirm = useConfirm()
  const [saving, setSaving] = useState(false)
  const [reacting, setReacting] = useState(false)
  // Where the finger that opened the reactions is; null when the button did.
  const [reactAt, setReactAt] = useState<{ getBoundingClientRect: () => DOMRect } | null>(null)
  const longPress = useLongPress(
    token
      ? ({ x, y }) => {
          setReactAt({ getBoundingClientRect: () => new DOMRect(x, y, 0, 0) })
          setReacting(true)
        }
      : undefined,
  )
  const [statusBefore, setStatusBefore] = useState(initial)
  if (statusBefore !== initial) {
    setStatusBefore(initial)
    setStatus(currentPost(initial))
  }

  if (deleted) return null

  const mine = !!token && status.account.id === readerId()
  const remoteUrl = status.account.acct.includes('@') ? status.url : null
  const threadPath = `/@${status.account.acct}/${status.id}`
  const content = messageContent(status)
  const hasText = !!content.replace(/<[^>]*>/g, '').trim()

  const act = async (change: () => Promise<mastodon.v1.Status>) => {
    if (busy || !token) return
    setBusy(true)
    try {
      changed(await change())
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  // One reaction a message: another emoji takes its place, and the same one
  // again takes it back.
  const own = ownReaction(status, readerId())
  const react = (emoji: string) =>
    act(() => {
      if (emoji === own) return setFavourite(token, status.id, false)
      tapFeedback()
      return setReaction(token, status.id, emoji, true)
    })
  // The heart is a plain like, unless it takes another emoji's place.
  const favourite = () =>
    own && own !== LIKE ? react(LIKE) : act(() => {
      if (!own) tapFeedback()
      return setFavourite(token, status.id, !own)
    })

  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(plainText(content))
      toast.success(t({ id: 'copypaste.copied', defaultMessage: 'Copied' }))
    } catch (e) {
      toast.error(errorMessage(e))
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
      setEditFrom({ text: src.text, spoiler: src.spoilerText })
      setEditing(true)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  // Cancelling an edit asks first when there is one to lose.
  const cancelEdit = async () => {
    const changed = editText !== editFrom.text || editSpoiler !== editFrom.spoiler
    if (changed && !(await confirm(discardChanges()))) return
    setEditing(false)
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
          sensitive: status.sensitive,
          keepPoll: true,
          onlyMention: status.mentions.map((m) => m.id),
        },
        token,
      )
      changed(updated)
      setEditing(false)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  // What the menu beside the message has, and a finger held on it under the
  // emoji.
  const menu: { label: string; icon: LucideIcon; destructive?: boolean; href?: string; act?: () => void }[] = [
    ...(hasText ? [{ label: t({ id: 'mastodon.generic.copy', defaultMessage: 'Copy' }), icon: Copy, act: () => void copyText() }] : []),
    ...(remoteUrl ? [{ label: t({ id: 'account.open_original_page', defaultMessage: 'Open original page' }), icon: ExternalLink, href: remoteUrl }] : []),
    ...(mine
      ? [
          { label: t({ id: 'status.edit', defaultMessage: 'Edit' }), icon: Pencil, act: () => void startEdit() },
          { label: t({ id: 'confirmations.delete.confirm', defaultMessage: 'Delete' }), icon: Trash2, destructive: true, act: () => setConfirmingDelete(true) },
        ]
      : [{ label: t({ id: 'eunha.status_card.report_post', defaultMessage: 'Report post' }), icon: Flag, destructive: true, act: () => setReporting(true) }]),
  ]
  const replyLabel = t({ id: 'status.reply', defaultMessage: 'Reply' })
  const held = [{ label: replyLabel, icon: Reply, act: () => onReply(status) }, ...menu]

  const actions = token && (
    <div
      className={cn(
        'relative flex shrink-0 items-center self-center opacity-0 transition-opacity',
        'group-focus-within:opacity-100 group-hover:opacity-100',
        // On a touch screen a finger held on the message has them, and the
        // bubble the room; a screen reader and a keyboard still find them here.
        'pointer-coarse:not-has-focus-visible:sr-only',
        mine && 'flex-row-reverse',
      )}
    >
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={replyLabel}
        onClick={() => onReply(status)}
      >
        <Reply />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t({ id: 'eunha.status_card.favourite', defaultMessage: 'Like' })}
        aria-pressed={own === LIKE}
        disabled={busy}
        onClick={() => void favourite()}
        className={cn(own === LIKE && 'text-red-500')}
      >
        <Heart className={cn(own === LIKE && 'fill-current')} />
      </Button>
      <MessageReact
        own={own}
        open={reacting}
        onOpenChange={(open) => {
          if (open) setReactAt(null)
          setReacting(open)
        }}
        anchor={reactAt ?? undefined}
        disabled={busy}
        onReact={(emoji) => void react(emoji)}
      >
        {held.map(({ label, icon: Icon, destructive, href, act }) => (
          <Button
            key={label}
            variant="ghost"
            className={cn('h-10 justify-start rounded-xl px-3 font-normal no-underline', destructive && 'text-destructive')}
            nativeButton={!href}
            render={href ? <a href={href} target="_blank" rel="noopener noreferrer" /> : undefined}
            onClick={() => {
              setReacting(false)
              act?.()
            }}
          >
            <Icon /> {label}
          </Button>
        ))}
      </MessageReact>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon-sm" aria-label={t({ id: 'eunha.navigation_bar.more', defaultMessage: 'More' })} />}
        >
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align={mine ? 'end' : 'start'}>
          {menu.map(({ label, icon: Icon, destructive, href, act }) => (
            <DropdownMenuItem
              key={label}
              variant={destructive ? 'destructive' : 'default'}
              onClick={act}
              render={href ? <a href={href} target="_blank" rel="noopener noreferrer" /> : undefined}
            >
              <Icon /> {label}
            </DropdownMenuItem>
          ))}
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
          <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => void cancelEdit()}>
            {t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}
          </Button>
          <Button type="submit" size="sm" disabled={saving || (!editText.trim() && status.mediaAttachments.length === 0)}>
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
        {...longPress}
        className={cn(
          'flex min-w-0 max-w-[80%] flex-col gap-1',
          token && 'pointer-coarse:select-none',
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
                onClick={() => setExpanded(!expanded)}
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
                id={status.id}
                buttonClassName="text-inherit"
                className="status-content rich-text post-text break-words [&_a]:font-medium"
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
        <MessageReactions status={status} me={readerId()} />
      </div>
      {actions}
      {confirmingDelete && (
        <DeletePostDialog
          message
          id={status.id}
          token={token}
          onClose={() => setConfirmingDelete(false)}
          onDeleted={() => onDeleted?.(status.id)}
        />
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
export const audienceKey = (status: mastodon.v1.Status): string => chatKey(accountIdsOf(status))

/** The `audienceKey` of the messages in the chat with `accountIds`. */
export function chatKey(accountIds: string[]): string {
  const me = readerId()
  return [...new Set(accountIds)].filter((id) => id !== me).sort().join(',')
}

function SenderAvatar({ account }: { account: mastodon.v1.Account }) {
  const avatar = useAnimatedImage(account.avatar, account.avatarStatic)
  const name = account.displayName || account.username
  return (
    <Link to={`/@${account.acct}`} className="shrink-0" {...avatar.hover} aria-label={name}>
      <Avatar className="size-7">
        <AvatarImage src={avatar.src} alt="" />
        <AvatarFallback acct={account.acct} />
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

// Messages from one person a few minutes apart sit together as one run, with
// one name above and one avatar and time below, as chat windows draw them.
const RUN_GAP_MS = 5 * 60_000

// What a message without words is: "Photo", "3 videos". Not its captions, which
// describe a picture to someone who cannot see it and are not what was said.
function mediaLabel(media: mastodon.v1.MediaAttachment[]): string {
  const values = { count: media.length }
  const type = media[0].type
  switch (media.every((m) => m.type === type) ? type : 'mixed') {
    case 'image':
      return t({ id: 'eunha.messages.photos', defaultMessage: '{count, plural, one {Photo} other {# photos}}' }, values)
    case 'gifv':
      return t({ id: 'eunha.messages.gifs', defaultMessage: '{count, plural, one {GIF} other {# GIFs}}' }, values)
    case 'video':
      return t({ id: 'eunha.messages.videos', defaultMessage: '{count, plural, one {Video} other {# videos}}' }, values)
    case 'audio':
      return t({ id: 'eunha.messages.audio', defaultMessage: '{count, plural, one {Audio} other {# audio files}}' }, values)
    default:
      return t(
        { id: 'eunha.scheduled.attachments', defaultMessage: '{count, plural, one {# attachment} other {# attachments}}' },
        values,
      )
  }
}

/** A message in one line of plain text; one that is only media, by what it is. */
export function excerpt(status: mastodon.v1.Status): string {
  const el = document.createElement('div')
  el.innerHTML = localizeLinks(messageContent(status), status.mentions)
  const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
  if (text || status.spoilerText) return text || status.spoilerText
  return status.mediaAttachments.length > 0 ? mediaLabel(status.mediaAttachments) : ''
}

/**
 * A private-mention thread as a chat: oldest at the top, runs of bubbles by
 * sender, a line where the day changes. Every message must be between the same
 * people (`audienceKey`), because bubbles claim that everyone saw them all.
 */
export function MessageList({
  messages,
  token,
  focusedId,
  onReply,
  onDeleted,
}: {
  messages: mastodon.v1.Status[]
  token: string
  focusedId?: string
  onReply: (status: mastodon.v1.Status) => void
  /** The reader deleted the message from here. */
  onDeleted?: (id: string) => void
}) {
  const me = readerId()
  // Names above runs only help when more than one other person talks.
  const group = audienceKey(messages[0]!).includes(',')
  const byId = new Map(messages.map((m) => [m.id, m]))

  return (
    // Held, a message whose own text cannot be selected had an iPhone select the
    // nearest that could, the time under it, and end the hold: so none can be.
    <div className={cn('space-y-0.5', token && 'pointer-coarse:select-none')}>
      {messages.map((m, i) => {
        const prev = messages[i - 1]
        const next = messages[i + 1]
        const newDay = !prev || dayKey(prev.createdAt) !== dayKey(m.createdAt)
        const sameRun = (a?: mastodon.v1.Status, b?: mastodon.v1.Status) =>
          !!a && !!b &&
          a.account.id === b.account.id &&
          dayKey(a.createdAt) === dayKey(b.createdAt) &&
          Math.abs(Date.parse(b.createdAt) - Date.parse(a.createdAt)) < RUN_GAP_MS
        const runStart = newDay || !sameRun(prev, m)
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
                  onDeleted={onDeleted}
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
