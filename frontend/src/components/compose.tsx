import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type Ref,
  type SyntheticEvent,
} from 'react'
import { ChartBar, Clock, LockOpen, Paperclip, TriangleAlert, X } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'

import type { mastodon } from '../masto.ts'
import { findChatWith, getCachedInstance, getInstance, getPostingPreferences, getRelationship, markChatRead, postStatus, scheduleStatus, updateMediaDescription, uploadMedia } from '../api.ts'
import { Checkbox } from '@/components/ui/checkbox.tsx'
import { Label } from '@/components/ui/label.tsx'
import { Toggle } from '@/components/ui/toggle.tsx'
import { getMeAccount, getMeId, loadMe } from '../me.ts'
import { useMentionAutocomplete } from '../hooks/use-mention-autocomplete.ts'
import { useEmojiAutocomplete } from '../hooks/use-emoji-autocomplete.ts'
import { insertShortcode, insertUnicodeEmoji } from '../hooks/use-custom-emojis.ts'
import { useAnimatedImage } from '../hooks/use-animated-image.ts'
import { useIsMobile } from '../hooks/use-mobile.ts'
import { useReadingPreferences } from '../reading-preferences.ts'
import { EmojiPicker, type PickedEmoji } from '@/components/emoji-picker.tsx'
import type { AnyEmoji } from '@/lib/emoji-search.ts'
import { Button } from '@/components/ui/button.tsx'
import { Card, CardContent } from '@/components/ui/card.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Textarea } from '@/components/ui/textarea.tsx'
import { PostingAs } from '@/components/posting-as.tsx'
import { QuotedPost } from '@/components/quoted-post.tsx'
import { PreviewCard } from '@/components/preview-card.tsx'
import { useLinkCard } from '@/hooks/use-link-card.ts'
import { ComposeAudience } from '@/components/compose-audience.tsx'
import { RecipientsField } from '@/components/recipients-field.tsx'
import { ComposeHints } from '@/components/compose-hints.tsx'
import { cn, errorMessage } from '@/lib/utils.ts'

import { ComposeSchedule, scheduledTime, scheduleProblem, toLocalInput } from '@/components/compose-schedule.tsx'
import { ComposePoll, type PollDraft } from '@/components/compose-poll.tsx'
import { countGraphemes, countPostCharacters } from '@/lib/post-length.ts'
import { t } from '@/i18n.tsx'
import { clearDraft, readDraft, saveDraft, type Draft } from '@/lib/drafts.ts'
import { deleteDraft, putDraft, type SavedDraft } from '../eunha-api.ts'
import { addOwnPost } from '@/lib/own-posts.ts'
import { NameAndHandle } from '@/components/handle.tsx'

const MAX_ATTACHMENTS = 4


// A suggested account's avatar: still until hovered, unless GIFs auto-play.
function SuggestionAvatar({ account }: { account: mastodon.v1.Account }) {
  const avatar = useAnimatedImage(account.avatar, account.avatarStatic)
  return <img src={avatar.src} alt="" className="size-6 shrink-0 rounded" {...avatar.hover} />
}

// A suggested emoji, drawn as Mastodon's `AutosuggestEmoji`: the image, then
// its shortcode.
// Mastodon's `AutosuggestEmoji`: the emoji, then its name in colons — a
// Unicode emoji's being its label in snake case.
function SuggestionEmoji({ emoji }: { emoji: AnyEmoji }) {
  const { autoPlayGif } = useReadingPreferences()
  if (emoji.type === 'unicode') {
    return (
      <>
        <span className="flex size-6 shrink-0 items-center justify-center text-lg leading-none">
          {emoji.emoji.native}
        </span>
        <span className="truncate">:{emoji.emoji.id}:</span>
      </>
    )
  }
  return (
    <>
      <img
        src={autoPlayGif ? emoji.emoji.url : emoji.emoji.staticUrl}
        alt=""
        className="size-6 shrink-0 object-contain"
      />
      <span className="truncate">:{emoji.emoji.shortcode}:</span>
    </>
  )
}

// Seed a reply's text with the handles of everyone in the conversation, the way
// Mastodon's web client does (reducers/compose.js `statusToTextMentions`): the
// replied-to author first, then the status's other mentions, excluding oneself
// and de-duplicated. Without these handles in the body the server — which
// derives mentions by parsing @handles from the text — creates no mention row
// for the author, so they never get a reply/mention notification.
export function statusToTextMentions(
  status: mastodon.v1.Status,
  meId: string | null,
): string {
  const handles: string[] = []
  const seen = new Set<string>()
  const add = (acct: string) => {
    if (seen.has(acct)) return
    seen.add(acct)
    handles.push(`@${acct}`)
  }
  if (status.account.id !== meId) add(status.account.acct)
  for (const mention of status.mentions) {
    if (mention.id !== meId) add(mention.acct)
  }
  return handles.length > 0 ? `${handles.join(' ')} ` : ''
}

// From the widest audience to the narrowest. What a post reaches is never
// chosen in the composer: it is the account's default, which protecting posts
// makes followers-only (`audience-follows-the-account`), or whatever is
// narrower of what the post belongs to.
const PRIVACY_ORDER: mastodon.v1.StatusVisibility[] = [
  'public',
  'unlisted',
  'private',
  'direct',
]

function morePrivate(
  a: mastodon.v1.StatusVisibility | undefined,
  b: mastodon.v1.StatusVisibility,
): mastodon.v1.StatusVisibility {
  if (!a) return b
  return PRIVACY_ORDER.indexOf(a) > PRIVACY_ORDER.indexOf(b) ? a : b
}

// What answering a post narrows the reply to. An answer to a quiet public post
// stays quiet, and one to a message stays a message. An answer to a
// followers-only post is not narrowed, as on X: it would reach the followers of
// whoever answers and not the author, who may not be one of them.
function replyFloor(
  parent: mastodon.v1.Status | null | undefined,
): mastodon.v1.StatusVisibility | undefined {
  return parent?.visibility === 'private' ? undefined : parent?.visibility
}

export interface DraftInfo {
  direct: boolean
  poll: boolean
}

export interface ComposeHandle {
  /** Saves what is written to the account's drafts, over the one it was
   *  opened from. */
  saveToDrafts: () => Promise<void>
}

// A draft from the account's drafts, as this browser keeps its own.
function fromSaved(saved: SavedDraft): Draft {
  return {
    text: saved.text,
    warning: saved.spoilerText ?? undefined,
    visibility: saved.visibility ?? undefined,
    poll: saved.poll ?? undefined,
    scheduledAt: saved.scheduledAt ? toLocalInput(new Date(saved.scheduledAt)) : undefined,
  }
}

export function Compose({
  token,
  replyTo,
  quoteOf,
  messageTo,
  initialText = '',
  draftKey,
  saved,
  handle,
  onCancelReply,
  onCancelQuote,
  onPosted,
  onScheduled,
  opensPosted = false,
  onTypeChange,
  onDraftChange,
  onDraftInfo,
  framed = true,
}: {
  token: string
  replyTo: mastodon.v1.Status | null
  quoteOf?: mastodon.v1.Status | null
  // Opens the composer as a message: direct visibility, with these people
  // already in the To field, or nobody yet. `undefined` means "not a message".
  messageTo?: mastodon.v1.Account[]
  // What the composer opens with, for a link that shares something here.
  initialText?: string
  // What this browser keeps the draft under until it is sent, so that a page
  // reloaded in the middle of it goes on with it.
  draftKey?: string
  // The draft it was opened from, of those kept with the account. It goes once
  // the post is made.
  saved?: SavedDraft | null
  handle?: Ref<ComposeHandle>
  // For a composer with no close button of its own: the window has one.
  onCancelReply?: () => void
  onCancelQuote?: () => void
  onPosted: (status: mastodon.v1.Status) => void
  // A post scheduled rather than published: there is no status yet.
  onScheduled?: (scheduled: mastodon.v1.ScheduledStatus) => void
  // `onPosted` goes to the post itself, so its toast has no way there to give.
  opensPosted?: boolean
  // The frame draws the title and the tint, but the mode is decided in here.
  onTypeChange?: (type: 'post' | 'reply' | 'message') => void
  onDraftChange?: (dirty: boolean) => void
  // What the draft holds that a quote cannot join, as Mastodon's
  // `quoteComposeByStatus` asks before adding one.
  onDraftInfo?: (info: DraftInfo) => void
  framed?: boolean
}) {
  const [opened] = useState(() => (saved ? fromSaved(saved) : null))
  // Changes to a saved draft that this browser still has, not saved over it,
  // are newer than the draft.
  const [restored] = useState(() => (draftKey ? readDraft(draftKey) : null) ?? opened)
  const [openedQuote] = useState(quoteOf?.id)
  const startText = restored?.text ?? initialText
  const [text, setText] = useState(startText)
  const [caret, setCaret] = useState(startText.length)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  // Puts the caret in the field at `at`. The focus is given at once, while
  // the tap that opened the composer is still being handled, as a phone
  // raises its keyboard only for a focus given then; the caret is placed a
  // frame later, once the field holds the text it was seeded with.
  const focusAt = (at: number) => {
    const el = textareaRef.current
    if (!el) return
    el.focus({ preventScroll: true })
    requestAnimationFrame(() => {
      const field = textareaRef.current
      if (field && field === document.activeElement) field.setSelectionRange(at, at)
    })
  }
  // Mastodon's `quoteCompose`: quoting a followers-only post (only ever your
  // own) keeps the quote among the same followers.
  const quoteFloor = quoteOf?.visibility === 'private' ? 'private' : undefined
  // Undefined until the account is known, which it is at once in a browser
  // that has shown it before.
  const [defaultVisibility, setDefaultVisibility] = useState(() => getMeAccount()?.defaultVisibility)
  // A draft never goes wider than it was written for, nor wider than the
  // account goes now.
  const visibility: mastodon.v1.StatusVisibility = messageTo !== undefined
    ? 'direct'
    : morePrivate(
        restored?.visibility,
        morePrivate(quoteFloor, morePrivate(replyFloor(replyTo), defaultVisibility ?? 'public')),
      )
  // A reply stays a reply, though it answers a message.
  const isMessage = !replyTo && visibility === 'direct'
  // Whom a message goes to, chosen in its To field, and what is typed there
  // and not yet chosen. The server reads whom to send to from the text, so
  // their handles go in front of it, as in a chat; anyone named in the text
  // itself is only written about.
  const [recipients, setRecipients] = useState<mastodon.v1.Account[]>(restored?.recipients ?? messageTo ?? [])
  const [recipientQuery, setRecipientQuery] = useState('')
  const recipientsRef = useRef<HTMLInputElement>(null)
  const address = isMessage ? recipients.map((a) => `@${a.acct} `).join('') : ''
  const [attachments, setAttachments] = useState<mastodon.v1.MediaAttachment[]>(saved?.mediaAttachments ?? [])
  const [busy, setBusy] = useState(false)
  // When to publish, as a `datetime-local` value; `''` publishes now.
  const [scheduledAt, setScheduledAt] = useState(restored?.scheduledAt ?? '')
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [warningOpen, setWarningOpen] = useState(restored?.warning !== undefined)
  const [warning, setWarning] = useState(restored?.warning ?? '')
  const [sensitive, setSensitive] = useState<boolean | undefined>(saved?.sensitive ?? undefined)
  const [defaultSensitive, setDefaultSensitive] = useState(getMeAccount()?.defaultSensitive ?? false)
  // The card the post will get, shown as it is written. A post with media or
  // a quote gets none (`FetchLinkCardService`), and one with a content
  // warning is sensitive, which hides the card's image as it will be hidden
  // once posted.
  const linkCard = useLinkCard(token, text, attachments.length === 0 && !uploading && !quoteOf)
  const warned = warningOpen && !!warning.trim()

  // The account's default: the composer has no choice of language
  // (`no-posting-defaults-page`).
  const [language, setLanguage] = useState('')
  const [ownPostsAtHome, setOwnPostsAtHome] = useState(true)
  const [poll, setPoll] = useState<PollDraft | undefined>(restored?.poll)
  const limits = getCachedInstance()?.configuration?.statuses
  const postLength = countPostCharacters(address + text, warningOpen ? warning.trim() : '', limits?.charactersReservedPerUrl)
  const maxPostLength = limits?.maxCharacters ?? 500

  useEffect(() => {
    let active = true
    getPostingPreferences(token).then((preferences) => {
      if (!active) return
      setLanguage(preferences.language ?? '')
      setOwnPostsAtHome(preferences.ownPostsAtHome)
    }).catch(() => {})
    return () => { active = false }
  }, [token])

  const fileRef = useRef<HTMLInputElement>(null)
  const warningRef = useRef<HTMLInputElement>(null)

  // The account as it is now, which may have been protected in another browser
  // since this one last asked.
  useEffect(() => {
    let cancelled = false
    loadMe(token)
      .then((me) => {
        if (!cancelled && me) {
          setDefaultSensitive(me.defaultSensitive ?? false)
          setDefaultVisibility(me.defaultVisibility)
        }
      })
      .catch(() => {})

    return () => {
      cancelled = true
    }
  }, [token])

  // Whether whoever is answered will see a reply only followers can, for the
  // hint. Unknown says nothing.
  const [parentAuthor, setParentAuthor] = useState<{ id: string; follows?: boolean }>()
  const parentAuthorId =
    visibility === 'private' && replyTo?.account.id !== getMeId() ? replyTo?.account.id : undefined
  useEffect(() => {
    if (!parentAuthorId) return
    let cancelled = false
    getRelationship(parentAuthorId, token)
      .then((relationship) => {
        if (!cancelled) setParentAuthor({ id: parentAuthorId, follows: relationship?.followedBy })
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [parentAuthorId, token])

  // When a reply is opened, prefill the composer with the conversation's
  // handles (like Mastodon's COMPOSE_REPLY) and park the caret after them so
  // the user types their message after the mentions.
  useLayoutEffect(() => {
    if (!replyTo) return
    const seed = restored?.text ?? statusToTextMentions(replyTo, getMeId())
    setText(seed)
    setCaret(seed.length)
    focusAt(seed.length)
    // Reseed only when the reply target changes, never on each keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replyTo?.id])

  // A draft that starts with text, such as a mention from a profile, is
  // written after it. An empty one takes the caret too, so a post opened
  // with N (`KeyboardShortcuts`) or the New post button can be typed at
  // once, as Mastodon's composer is. On a touch screen so does the window,
  // which fills the screen anyway; an empty composer on a page (Share's)
  // does not, as the keyboard would come up over the page.
  useLayoutEffect(() => {
    if (replyTo) return
    // A message starts with whom it is to.
    if (messageTo !== undefined) {
      recipientsRef.current?.focus({ preventScroll: true })
      return
    }
    if (!startText && framed && window.matchMedia?.('(pointer: coarse)').matches) return
    focusAt(startText.length)
    // Once, when the composer opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Mastodon's `quoteCompose` carries the quoted post's content warning over
  // to the quote, unless the draft has one of its own.
  useEffect(() => {
    const quotedWarning = quoteOf?.spoilerText
    if (!quotedWarning) return
    setWarningOpen(true)
    setWarning((current) => current || quotedWarning)
    // Once per quoted post, not on each of its re-renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteOf?.id])

  useEffect(() => {
    onDraftInfo?.({ direct: visibility === 'direct', poll: !!poll })
  }, [onDraftInfo, visibility, poll])

  const label = scheduledAt ? t({ id: 'eunha.compose.schedule', defaultMessage: 'Schedule' }) : replyTo ? t({ id: 'status.reply', defaultMessage: 'Reply' }) : isMessage ? t({ id: 'compose.message.publish', defaultMessage: 'Send' }) : quoteOf ? t({ id: 'status.quote', defaultMessage: 'Quote' }) : t({ id: 'compose.publish', defaultMessage: 'Post' })

  useEffect(() => {
    onTypeChange?.(replyTo ? 'reply' : isMessage ? 'message' : 'post')
  }, [replyTo, isMessage, onTypeChange])

  // Whether a draft opened from the account's drafts is no longer as saved.
  const edited = !!saved && !!opened && (
    text !== opened.text ||
    (warningOpen ? warning : undefined) !== opened.warning ||
    JSON.stringify(poll) !== JSON.stringify(opened.poll) ||
    (scheduledAt || undefined) !== opened.scheduledAt ||
    quoteOf?.id !== openedQuote ||
    sensitive !== (saved.sensitive ?? undefined) ||
    attachments.map((a) => a.id).join() !== saved.mediaAttachments.map((a) => a.id).join()
  )

  // Before anything else can happen: Escape right after a letter has to find
  // the letter written.
  useLayoutEffect(() => {
    if (saved) {
      onDraftChange?.(edited || uploading || busy)
      return
    }
    const seed = replyTo
      ? statusToTextMentions(replyTo, getMeId())
      : initialText
    // A warning carried over from the quoted post is the seed, not a change.
    const seedWarning = quoteOf?.spoilerText ?? ''
    const addressed = isMessage && (!!recipientQuery.trim() || recipients.map((a) => a.id).join() !== (messageTo ?? []).map((a) => a.id).join())
    onDraftChange?.(addressed || text !== seed || warning !== seedWarning || !!poll || attachments.length > 0 || uploading || busy)
  }, [onDraftChange, saved, edited, text, warning, poll, attachments.length, uploading, busy, replyTo, messageTo, isMessage, recipients, recipientQuery, initialText, quoteOf?.spoilerText])

  // The draft as this browser keeps it. Only what was typed: an empty draft
  // with a warning turned on, or somebody in its To field, is quicker to make
  // again than to come upon.
  const sent = useRef(false)
  useEffect(() => {
    if (!draftKey || sent.current) return
    const seed = replyTo ? statusToTextMentions(replyTo, getMeId()) : initialText
    const written = saved
      ? edited
      : (!!text.trim() && text !== seed) ||
        (warned && warning !== (quoteOf?.spoilerText ?? '')) ||
        !!poll?.options.some((option) => option.trim())
    if (!written) {
      clearDraft(draftKey)
      return
    }
    saveDraft(draftKey, {
      text,
      warning: warningOpen ? warning : undefined,
      visibility,
      recipients: isMessage ? recipients : undefined,
      poll,
      scheduledAt: scheduledAt || undefined,
    })
  }, [draftKey, saved, edited, text, warningOpen, warned, warning, visibility, isMessage, recipients, poll, scheduledAt, replyTo, initialText, quoteOf?.spoilerText])

  // The quoted post's warning goes with the quote, unless it was changed.
  const cancelQuote = () => {
    if (quoteOf?.spoilerText && warning === quoteOf.spoilerText) {
      setWarning('')
      setWarningOpen(false)
    }
    onCancelQuote?.()
  }

  const onFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (files.length === 0 || poll) return
    setUploading(true)
    setError(null)
    try {
      const selected = files.slice(0, MAX_ATTACHMENTS - attachments.length)
      const instance = getCachedInstance() ?? await getInstance().catch(() => null)
      const limits = instance?.configuration?.mediaAttachments
      for (const file of selected) {
        const limit = file.type.startsWith('image/') ? limits?.imageSizeLimit : limits?.videoSizeLimit
        if (limit !== undefined && file.size > limit) {
          throw new Error(
            t(
              { id: 'eunha.compose.file_too_large', defaultMessage: '{name} exceeds the {size} MiB upload limit.' },
              { name: file.name, size: limit / 1024 ** 2 },
            ),
          )
        }
      }
      for (const file of selected) {
        const media = await uploadMedia(file, token)
        setAttachments((prev) =>
          prev.length < MAX_ATTACHMENTS ? [...prev, media] : prev,
        )
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setUploading(false)
    }
  }

  const removeAttachment = (id: string) =>
    setAttachments((prev) => prev.filter((a) => a.id !== id))

  const setAlt = (id: string, description: string) =>
    setAttachments((prev) =>
      prev.map((a) => (a.id === id ? { ...a, description } : a)),
    )

  // Each file's caption as last sent, and the request that sent it. It is sent
  // on leaving its field, and the post waits for it, sending one its field
  // still holds: a caption can no longer be given once the post has the file.
  const captions = useRef(new Map<string, { text: string | null; saved: Promise<unknown> }>())
  const saveCaption = (a: mastodon.v1.MediaAttachment) => {
    const text = a.description ?? ''
    const last = captions.current.get(a.id)
    if (last ? last.text === text : !text) return last?.saved
    const saved = Promise.resolve(last?.saved.catch(() => {}))
      .then(() => updateMediaDescription(a.id, text, token))
    captions.current.set(a.id, { text, saved })
    // One that did not get there is sent again.
    saved.catch(() => {
      if (captions.current.get(a.id)?.saved === saved) {
        captions.current.set(a.id, { text: null, saved: Promise.resolve() })
      }
    })
    return saved
  }

  useImperativeHandle(handle, () => ({
    saveToDrafts: async () => {
      if (uploading) {
        throw new Error(t({ id: 'eunha.drafts.still_uploading', defaultMessage: 'A file is still uploading. Try again once it is done.' }))
      }
      // Emptied, there is nothing left to keep.
      if (saved && !text.trim() && !(warningOpen && warning.trim()) && !poll && attachments.length === 0) {
        await deleteDraft(token, saved.id)
      } else {
        await Promise.all(attachments.map(saveCaption))
        const at = scheduledAt ? new Date(scheduledAt) : null
        await putDraft(token, {
          text,
          spoilerText: warningOpen ? warning : undefined,
          visibility,
          sensitive,
          poll,
          scheduledAt: at && !Number.isNaN(at.getTime()) ? at.toISOString() : undefined,
          inReplyToId: replyTo?.id,
          quotedStatusId: quoteOf?.id,
          mediaIds: attachments.map((a) => a.id),
        }, saved?.id)
      }
      // Kept with the account now, and no longer here.
      sent.current = true
      if (draftKey) clearDraft(draftKey)
    },
  }))

  // Mastodon's `submitCompose`: a post needs text — its content warning
  // counts — or media. A quote alone is a blank post, as upstream has it.
  const canPost =
    ((warningOpen ? warning : '') + text).trim().length > 0 || attachments.length > 0
  const submittable = canPost && !uploading && (!isMessage || recipients.length > 0)

  // Turned on, the warning is what is typed next.
  const toggleWarning = (open: boolean) => {
    setWarningOpen(open)
    if (open) requestAnimationFrame(() => warningRef.current?.focus())
  }

  // The toast of the last try that failed, taken away by the next try.
  const failure = useRef<string | number>(undefined)
  // Says that nothing went out, and why. The reason is also under the text,
  // which stays as it was, for as long as it takes to read. On a phone the
  // toast is at the top: the keyboard is still up, over the usual place.
  const failed = (reason: string) => {
    setError(reason)
    failure.current = toast.error(
      scheduledAt
        ? t({ id: 'eunha.compose.could_not_schedule', defaultMessage: 'Could not schedule the post.' })
        : isMessage
          ? t({ id: 'eunha.compose.could_not_send', defaultMessage: 'Could not send the message.' })
          : t({ id: 'eunha.compose.could_not_post', defaultMessage: 'Could not post.' }),
      { description: reason, ...(isMobile && { position: 'top-center' as const }) },
    )
  }

  const submit = async () => {
    if (!submittable || busy) return
    if (isMessage && recipientQuery.trim()) {
      setError(
        t(
          { id: 'eunha.recipients.unfinished', defaultMessage: 'Choose “{query}” from the list, or clear it, before sending.' },
          { query: recipientQuery.trim() },
        ),
      )
      recipientsRef.current?.focus()
      return
    }
    // A warning turned on and left empty would post with none at all.
    if (warningOpen && !warning.trim()) {
      setError(t({ id: 'eunha.compose.warning_empty', defaultMessage: 'Write the content warning, or turn it off, before posting.' }))
      warningRef.current?.focus()
      return
    }
    setBusy(true)
    setError(null)
    if (failure.current !== undefined) toast.dismiss(failure.current)
    try {
      const options = poll?.options.map((option) => option.trim()).filter(Boolean)
      if (options && (options.length < 2 || new Set(options).size !== options.length
          || options.some((option) => countGraphemes(option) > 50))) {
        setError(t({ id: 'eunha.compose.enter_2_4_distinct_poll_options', defaultMessage: 'Enter 2–4 distinct poll options, each at most 50 characters.' }))
        return
      }
      await Promise.all(attachments.map(saveCaption))
      // A message to people the reader already has a chat with goes on with
      // it, as an answer to its newest message. It is in that chat here
      // whatever it answers (`getChatMessages`), so failing to find it out
      // does not hold the message up; answering keeps it in one thread in
      // other apps too.
      const chat = isMessage
        ? await findChatWith(token, recipients.map((a) => a.id)).catch(() => null)
        : null
      const params = {
        status: address + text,
        // Said outright, so that a post never goes wider than the composer
        // said: the server refuses it if the account has been protected since.
        // Left to the server while the account is not known.
        visibility: visibility === 'public' && !defaultVisibility ? undefined : visibility,
        onlyMention: isMessage ? recipients.map((a) => a.id) : undefined,
        inReplyToId: replyTo?.id ?? chat?.lastStatus?.id,
        quotedStatusId: quoteOf?.id,
        // Said outright, since another app may have set the account's default
        // to something else, which nothing here would show
        // (`quote-policy-not-offered`).
        quoteApprovalPolicy:
          visibility === 'private' || visibility === 'direct' ? 'nobody' as const : 'public' as const,
        mediaIds: attachments.map((a) => a.id),
        spoilerText: warningOpen ? warning.trim() : undefined,
        sensitive: attachments.length > 0 ? sensitive : undefined,
        language: language || undefined,
        poll: poll && options ? { ...poll, options } : undefined,
      }
      let posted: mastodon.v1.Status | null = null
      let scheduled: mastodon.v1.ScheduledStatus | null = null
      if (scheduledAt) {
        const problem = scheduleProblem(scheduledAt)
        if (problem) {
          setError(problem)
          return
        }
        scheduled = await scheduleStatus(token, params, new Date(scheduledAt).toISOString())
      } else {
        posted = await postStatus(token, params)
      }
      sent.current = true
      if (draftKey) clearDraft(draftKey)
      if (saved) deleteDraft(token, saved.id).catch(() => {})
      setText('')
      setWarning('')
      setWarningOpen(false)
      setSensitive(undefined)
      setPoll(undefined)
      setAttachments([])
      setScheduledAt('')
      if (scheduled) {
        toast.success(
          t(
            { id: 'eunha.compose.scheduled_for', defaultMessage: 'Scheduled for {time}.' },
            { time: scheduledTime(scheduled.scheduledAt) },
          ),
          { action: { label: t({ id: 'eunha.compose.view_scheduled', defaultMessage: 'View' }), onClick: () => navigate('/scheduled') } },
        )
        onScheduled?.(scheduled)
      } else if (posted) {
        const path = `/@${posted.account.acct}/${posted.id}`
        // A message needs none: its chat opens, with the message in it.
        if (!isMessage) {
          toast.success(
            replyTo
              ? t({ id: 'eunha.compose.reply_posted', defaultMessage: 'Reply posted.' })
              : t({ id: 'compose.published.body', defaultMessage: 'Posted.' }),
            opensPosted
              ? undefined
              : { action: { label: t({ id: 'eunha.compose.view_scheduled', defaultMessage: 'View' }), onClick: () => navigate(path) } },
          )
        }
        addOwnPost(posted, token, ownPostsAtHome)
        onPosted(posted)
        // A message opens as its chat, where the answer will be.
        if (chat?.unread) markChatRead(token, chat.id).catch(() => {})
        if (isMessage) navigate(path)
      }
    } catch (e) {
      failed(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const mentions = useMentionAutocomplete({
    token,
    text,
    setText,
    caret,
    setCaret,
    textareaRef,
  })

  const emojiSuggestions = useEmojiAutocomplete({
    enabled: !!token,
    text,
    setText,
    caret,
    setCaret,
    textareaRef,
  })
  const insertEmoji = (picked: PickedEmoji) => {
    const el = textareaRef.current
    const at = el ? el.selectionStart ?? caret : caret
    const next =
      picked.type === 'custom'
        ? insertShortcode(text, picked.shortcode, at)
        : insertUnicodeEmoji(text, picked.native, at)
    setText(next.text)
    setCaret(next.caret)
    requestAnimationFrame(() => {
      const field = textareaRef.current
      if (field) {
        field.focus()
        field.setSelectionRange(next.caret, next.caret)
      }
    })
  }

  // Keep the tracked caret in sync as it moves (arrows, clicks, selection).
  const syncCaret = (e: SyntheticEvent<HTMLTextAreaElement>) =>
    setCaret(e.currentTarget.selectionStart ?? 0)

  // Cmd+Enter (macOS) / Ctrl+Enter posts, including replies. Checked before the
  // mention handler so the shortcut fires even while the autocomplete popup is
  // open; plain Enter still selects a suggestion there. submit() guards against
  // empty/in-flight posts, so calling it unconditionally is safe.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      void submit()
      return
    }
    mentions.onKeyDown(e)
    if (!e.defaultPrevented) emojiSuggestions.onKeyDown(e)
  }


  const content = (
    // A column that fills whatever it is given, so the textarea below can take
    // the slack. Everything else here is its natural height.
    <CardContent className="flex flex-1 flex-col space-y-2 px-4">
        {replyTo && (
          <div className="text-muted-foreground flex items-center justify-between gap-2 text-xs">
            <span className="min-w-0 wrap-anywhere">
              {t({ id: 'eunha.compose.replying_to', defaultMessage: 'Replying to @{acct}' }, { acct: replyTo.account.acct })}
            </span>
            {onCancelReply && (
              <button className="shrink-0 underline" onClick={onCancelReply}>
                {t({ id: 'eunha.compose.cancel', defaultMessage: 'cancel' })}
              </button>
            )}
          </div>
        )}
        {quoteOf && (
          <div className="space-y-1">
            <div className="text-muted-foreground flex items-center justify-between text-xs">
              <span>{t({ id: 'eunha.compose.quoting_this_post', defaultMessage: 'Quoting this post' })}</span>
              {onCancelQuote && (
                <button className="underline" onClick={cancelQuote}>
                  {t({ id: 'eunha.compose.remove_quote', defaultMessage: 'Remove quote' })}
                </button>
              )}
            </div>
            <QuotedPost status={quoteOf} linked={false} />
          </div>
        )}
        {visibility === 'direct' && (
          <div className="flex items-center gap-2">
            <ComposeAudience
              text={text}
              replyTo={replyTo}
              meAcct={getMeAccount()?.acct ?? null}
              recipients={
                isMessage && (
                  <RecipientsField
                    token={token}
                    recipients={recipients}
                    onRecipientsChange={setRecipients}
                    query={recipientQuery}
                    onQueryChange={(query) => {
                      setRecipientQuery(query)
                      setError(null)
                    }}
                    inputRef={recipientsRef}
                    disabled={busy}
                  />
                )
              }
            />
          </div>
        )}

        {isMessage && (
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <LockOpen className="size-3.5 shrink-0" />
            {t({ id: 'eunha.compose.messages_are_not_end_to_end', defaultMessage: 'Messages are not end-to-end encrypted.' })}
          </p>
        )}

        {warningOpen && (
          <Input
            ref={warningRef}
            aria-label={t({ id: 'collections.content_warning', defaultMessage: 'Content warning' })}
            placeholder={t({ id: 'collections.content_warning', defaultMessage: 'Content warning' })}
            value={warning}
            onChange={(event) => {
              setWarning(event.target.value)
              setError(null)
            }}
          />
        )}
        <div className="flex items-start gap-2">
          <PostingAs />
          <div className="relative flex min-w-0 flex-1 flex-col">
            <Textarea
              ref={textareaRef}
              // Borderless, like 5.0's: the panel is the frame, so the field
              // inside it does not need one, and no outline when it has the
              // caret either: the blinking caret already says it is live,
              // where upstream draws a 2px brand-coloured outline. The
              // placeholder stays until something is typed, so an empty field
              // still says what it is for. `dark:bg-transparent` is needed too:
              // the shadcn base tints textareas in dark mode.
              className={cn(
                'min-h-24 max-h-[50vh] field-sizing-content resize-none overflow-y-auto border-0 bg-transparent px-1 shadow-none dark:bg-transparent',
                'focus-visible:border-0 focus-visible:ring-0 focus:outline-none',
              )}
              rows={3}
              placeholder={
                isMessage
                  ? t({ id: 'eunha.messages.write_a_message', defaultMessage: 'Write a message' })
                  : t({ id: 'compose.post.placeholder', defaultMessage: 'What would you like to say?' })
              }
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                setCaret(e.target.selectionStart ?? 0)
              }}
              onSelect={syncCaret}
              onKeyDown={onKeyDown}
            />
            {mentions.open && (
              // Pinned to the foot of the writing area rather than hung below
              // it. `top-full` only ever fitted because of the dead space this
              // commit removes: against a field that now reaches the buttons,
              // an open list would run past the panel and be clipped. Inside
              // the field it is always whole, and it sits below a short post's
              // caret rather than over it.
              <ul
                className="bg-popover absolute right-0 bottom-0 left-0 z-50 max-h-56 overflow-auto rounded-md border py-1 shadow-md"
                role="listbox"
              >
                {mentions.suggestions.map((a, i) => (
                  <li key={a.id} role="option" aria-selected={i === mentions.active}>
                    <button
                      type="button"
                      // mousedown (not click) so the textarea keeps focus/caret.
                      onMouseDown={(e) => {
                        e.preventDefault()
                        mentions.select(a)
                      }}
                      className={cn(
                        'flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm',
                        // Hover only highlights; as in Mastodon, it does not move
                        // the selection the keys move.
                        'hover:bg-accent/60',
                        i === mentions.active && 'bg-accent',
                      )}
                    >
                      <SuggestionAvatar account={a} />
                      <NameAndHandle account={a} handleClassName="text-xs" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {emojiSuggestions.open && (
              <ul
                className="bg-popover absolute right-0 bottom-0 left-0 z-50 max-h-56 overflow-auto rounded-md border py-1 shadow-md"
                role="listbox"
                aria-label={t({ id: 'eunha.compose.emoji_suggestions', defaultMessage: 'Emoji suggestions' })}
              >
                {emojiSuggestions.suggestions.map((emoji, i) => (
                  <li
                    key={emoji.type === 'custom' ? `:${emoji.emoji.shortcode}` : emoji.emoji.hexcode}
                    role="option"
                    aria-selected={i === emojiSuggestions.active}
                  >
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault()
                        emojiSuggestions.select(emoji)
                      }}
                      className={cn(
                        'flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm',
                        // Hover only highlights; as in Mastodon, it does not move
                        // the selection the keys move.
                        'hover:bg-accent/60',
                        i === emojiSuggestions.active && 'bg-accent',
                      )}
                    >
                      <SuggestionEmoji emoji={emoji} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {attachments.length > 0 && (
          <div className="grid grid-cols-2 gap-2">
            {attachments.map((a) => (
              <div key={a.id} className="relative rounded-md border p-1">
                <button
                  type="button"
                  onClick={() => removeAttachment(a.id)}
                  aria-label={t({ id: 'eunha.compose.remove_attachment', defaultMessage: 'Remove attachment' })}
                  className="bg-background/80 absolute top-1 right-1 z-10 p-0.5"
                >
                  <X className="size-4" />
                </button>
                {a.type === 'image' || a.type === 'gifv' || a.type === 'video' ? (
                  <img
                    src={a.previewUrl}
                    alt=""
                    className="h-24 w-full object-cover"
                  />
                ) : (
                  <div className="text-muted-foreground flex h-24 items-center justify-center text-xs">
                    {a.type}
                  </div>
                )}
                <Input
                  value={a.description ?? ''}
                  onChange={(e) => setAlt(a.id, e.target.value)}
                  onBlur={() => void saveCaption(a)}
                  placeholder={t({ id: 'eunha.compose.describe_for_the_visually_impaired', defaultMessage: 'Describe for the visually impaired' })}
                  className="mt-1 h-7 text-xs"
                />
              </div>
            ))}
          </div>
        )}

        {attachments.length > 0 && (
          <Label className="self-start font-normal">
            <Checkbox checked={sensitive ?? defaultSensitive} onCheckedChange={setSensitive} />
            {t({ id: 'eunha.compose.mark_media_as_sensitive', defaultMessage: 'Mark media as sensitive' })}
          </Label>
        )}

        {linkCard && attachments.length === 0 && (
          <div className="space-y-1" data-testid="compose-link-card">
            <p className="text-muted-foreground text-xs">
              {t({ id: 'eunha.compose.link_preview', defaultMessage: 'Link preview' })}
            </p>
            <PreviewCard card={linkCard} sensitive={warned} />
          </div>
        )}

        {error && <p className="text-destructive text-xs">{error}</p>}

        <input
          ref={fileRef}
          type="file"
          accept="image/*,video/*,audio/*"
          multiple
          hidden
          onChange={onFiles}
        />

        {poll && <ComposePoll poll={poll} onChange={setPoll} onRemove={() => setPoll(undefined)} />}
        <ComposeHints
          replyTo={replyTo}
          visibility={visibility}
          attachments={attachments}
          parentAuthorFollows={parentAuthor?.id === replyTo?.account.id ? parentAuthor?.follows : undefined}
        />

        {scheduledAt && (
          <p className="text-muted-foreground flex items-center gap-1 text-xs" data-testid="compose-scheduled">
            <Clock className="size-3.5" aria-hidden />
            {t(
              { id: 'eunha.compose.will_be_posted', defaultMessage: 'Will be posted {time}' },
              { time: scheduledTime(scheduledAt) },
            )}
            <button
              type="button"
              className="hover:text-foreground"
              aria-label={t({ id: 'eunha.compose_schedule.post_now_instead', defaultMessage: 'Post now instead' })}
              onClick={() => setScheduledAt('')}
            >
              <X className="size-3.5" />
            </button>
          </p>
        )}
        {/* One row: the tools on the left, the count and the button on the
            right. On a phone the tools scroll sideways rather than wrap,
            which left the count and the button alone on a line of their
            own. */}
        <div className="flex items-center gap-2">
          <div className="-mx-1 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-1 [scrollbar-width:none] md:gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t({ id: 'eunha.compose.add_media', defaultMessage: 'Add media' })}
              disabled={uploading || !!poll || attachments.length >= MAX_ATTACHMENTS}
              onClick={() => fileRef.current?.click()}
            >
              <Paperclip />
            </Button>
            <EmojiPicker onPick={insertEmoji} />
            <Button type="button" variant="ghost" size="icon" aria-label={t({ id: 'poll_button.add_poll', defaultMessage: 'Add a poll' })}
              disabled={busy || uploading || !!poll || !!quoteOf || attachments.length > 0}
              onClick={() => setPoll({ options: ['', ''], expiresIn: 86400, multiple: false })}>
              <ChartBar />
            </Button>
            <ComposeSchedule value={scheduledAt} onChange={setScheduledAt} disabled={busy} />
            <Toggle
              pressed={warningOpen}
              onPressedChange={toggleWarning}
              className="shrink-0"
              aria-label={t({ id: 'collections.content_warning', defaultMessage: 'Content warning' })}
              title={t({ id: 'collections.content_warning', defaultMessage: 'Content warning' })}
            >
              <TriangleAlert />
            </Toggle>
            {uploading && (
              <span className="text-muted-foreground motion-safe:animate-pulse text-xs whitespace-nowrap">
                {t({ id: 'eunha.compose.uploading', defaultMessage: 'Uploading…' })}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span aria-label={t({ id: 'eunha.compose.post_character_count', defaultMessage: 'Post character count' })} className={cn(
              'text-muted-foreground text-xs whitespace-nowrap tabular-nums', postLength > maxPostLength && 'text-destructive',
            )}>
              {postLength}/{maxPostLength}
            </span>
            <Button
              size="sm"
              disabled={busy || !submittable}
              onClick={() => void submit()}
              title={t({ id: 'eunha.compose.ctrl_enter', defaultMessage: '{label} (⌘/Ctrl + Enter)' }, { label })}
            >
              {label}
            </Button>
          </div>
        </div>
    </CardContent>
  )

  if (!framed) return <div className="flex flex-col py-4">{content}</div>

  return (
    <Card>
      {content}
    </Card>
  )
}
