import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { toast } from 'sonner'
import { Paperclip, Reply, SendHorizontal, X } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { getCachedInstance, getDefaultPostLanguage, getInstance, postStatus, uploadMedia } from '../api.ts'
import { getActiveAccountId } from '../auth.ts'
import { getMeId } from '../me.ts'
import { statusToTextMentions } from '@/components/compose.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Textarea } from '@/components/ui/textarea.tsx'
import { countPostCharacters } from '@/lib/post-length.ts'
import { chatDraftKey, clearDraft, readDraft, saveDraft } from '@/lib/drafts.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

const MAX_ATTACHMENTS = 4

/**
 * The box at the foot of a message thread, as a chat has one: write and send
 * without opening the composer.
 *
 * A message goes to whom it mentions, so each one is sent with the handles of
 * the message it answers in front, as a reply from the composer starts — but
 * they are not shown here, where they would only repeat the thread's header,
 * just as the bubbles leave them off. Naming anyone else in the message does
 * not send it to them: the chat stays between the people it is with. It is
 * always a direct message, and it answers `replyTo`: the newest message,
 * unless the reader picked another with a bubble's Reply. With `to` in its place, there is nothing to answer
 * yet: the message starts a conversation with that account.
 *
 * What a post can carry beyond words and media — a content warning, a poll,
 * a schedule, a different audience — is left to the full composer.
 */
export function MessageComposer({
  token,
  replyTo,
  to,
  quoting,
  onCancelQuoting,
  onPosted,
}: {
  token: string
  replyTo?: mastodon.v1.Status
  to?: mastodon.v1.Account
  // Set when the reader chose to answer a message other than the newest; the
  // box then says which, with a way back.
  quoting?: string
  onCancelQuoting?: () => void
  onPosted: (status: mastodon.v1.Status) => void
}) {
  // Whom the chat is with, which is what its unsent message is kept under
  // until the reader comes back to it.
  const draftKey = chatDraftKey(
    (replyTo ? [replyTo.account.id, ...replyTo.mentions.map((m) => m.id)] : to ? [to.id] : [])
      .filter((id) => id !== getActiveAccountId()),
  )
  const [draftOf, setDraftOf] = useState(draftKey)
  const [text, setText] = useState(() => readDraft(draftKey)?.text ?? '')
  // The page of one chat can turn into another's.
  if (draftOf !== draftKey) {
    setDraftOf(draftKey)
    setText(readDraft(draftKey)?.text ?? '')
  }
  const [attachments, setAttachments] = useState<mastodon.v1.MediaAttachment[]>([])
  const [uploading, setUploading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [language, setLanguage] = useState<string>()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (text.trim()) saveDraft(draftOf, { text })
    else clearDraft(draftOf)
  }, [draftOf, text])

  useEffect(() => {
    let active = true
    getDefaultPostLanguage(token)
      .then((value) => {
        if (active) setLanguage(value ?? undefined)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [token])

  // Choosing a message to answer puts the cursor here to answer it.
  useEffect(() => {
    if (quoting) textareaRef.current?.focus()
  }, [quoting, replyTo?.id])

  // Starting a conversation is why the reader came, so the cursor waits here.
  useEffect(() => {
    if (to) textareaRef.current?.focus()
  }, [to?.id])

  const mentions = replyTo
    ? statusToTextMentions(replyTo, getMeId())
    : to ? `@${to.acct} ` : ''
  const recipients = replyTo
    ? [replyTo.account.id, ...replyTo.mentions.map((m) => m.id)].filter((id) => id !== getMeId())
    : to ? [to.id] : []
  const limits = getCachedInstance()?.configuration?.statuses
  const maxLength = limits?.maxCharacters ?? 500
  const length = countPostCharacters(mentions + text, '', limits?.charactersReservedPerUrl)
  const tooLong = length > maxLength
  const sendable = (!!text.trim() || attachments.length > 0) && !tooLong && !uploading && !busy

  const send = async () => {
    if (!sendable) return
    setBusy(true)
    try {
      const posted = await postStatus(token, {
        status: mentions + text,
        visibility: 'direct',
        inReplyToId: replyTo?.id,
        mediaIds: attachments.map((a) => a.id),
        language,
        quoteApprovalPolicy: 'nobody',
        onlyMention: recipients,
      })
      // Before the page moves on to the chat this starts, which would find it.
      clearDraft(draftOf)
      // Only what was sent: the field takes the next message meanwhile.
      setText((now) => (now.startsWith(text) ? now.slice(text.length).trimStart() : now))
      setAttachments((now) => now.filter((a) => !attachments.includes(a)))
      onPosted(posted)
      textareaRef.current?.focus()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  // Enter sends, as in a chat, and Shift+Enter starts a new line. On a touch
  // screen the keyboard's return key is the only way to a new line, so there
  // it stays one, and the Send button sends. Enter that ends an input
  // method's composition — choosing a Hangul syllable or a kanji — is not a
  // send either.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return
    const coarse = window.matchMedia?.('(pointer: coarse)').matches
    if (e.metaKey || e.ctrlKey || (!e.shiftKey && !coarse)) {
      e.preventDefault()
      void send()
    }
  }

  const onFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []).slice(0, MAX_ATTACHMENTS - attachments.length)
    e.target.value = ''
    if (files.length === 0) return
    setUploading(true)
    try {
      const instance = getCachedInstance() ?? (await getInstance().catch(() => null))
      const sizes = instance?.configuration?.mediaAttachments
      for (const file of files) {
        const limit = file.type.startsWith('image/') ? sizes?.imageSizeLimit : sizes?.videoSizeLimit
        if (limit !== undefined && file.size > limit) {
          throw new Error(
            t(
              { id: 'eunha.compose.file_too_large', defaultMessage: '{name} exceeds the {size} MiB upload limit.' },
              { name: file.name, size: limit / 1024 ** 2 },
            ),
          )
        }
      }
      for (const file of files) {
        const media = await uploadMedia(file, token)
        setAttachments((prev) => (prev.length < MAX_ATTACHMENTS ? [...prev, media] : prev))
      }
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setUploading(false)
    }
  }

  return (
    <div className="space-y-2">
      {quoting && (
        <p className="text-muted-foreground flex items-center gap-1 text-xs">
          <Reply className="size-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{quoting}</span>
          <button
            type="button"
            onClick={onCancelQuoting}
            aria-label={t({ id: 'eunha.compose.cancel', defaultMessage: 'cancel' })}
            className="hover:text-foreground shrink-0"
          >
            <X className="size-3.5" />
          </button>
        </p>
      )}
      {attachments.length > 0 && (
        <ul className="flex gap-2">
          {attachments.map((a) => (
            <li key={a.id} className="relative size-16 shrink-0 overflow-hidden rounded-md border">
              {a.type === 'image' || a.type === 'gifv' || a.type === 'video' ? (
                <img src={a.previewUrl ?? undefined} alt="" className="size-full object-cover" />
              ) : (
                <span className="text-muted-foreground flex size-full items-center justify-center text-xs">
                  {a.type}
                </span>
              )}
              <button
                type="button"
                onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))}
                aria-label={t({ id: 'eunha.compose.remove_attachment', defaultMessage: 'Remove attachment' })}
                className="bg-background/80 absolute top-0.5 right-0.5 rounded-sm p-0.5"
              >
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="bg-background focus-within:ring-ring/50 focus-within:border-ring flex items-end gap-1 rounded-3xl border p-1 focus-within:ring-[3px]"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        <input ref={fileRef} type="file" accept="image/*,video/*,audio/*" multiple hidden onChange={onFiles} />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="text-muted-foreground shrink-0 rounded-full"
          disabled={uploading || attachments.length >= MAX_ATTACHMENTS}
          onClick={() => fileRef.current?.click()}
          aria-label={t({ id: 'eunha.compose.add_media', defaultMessage: 'Add media' })}
          title={t({ id: 'eunha.compose.add_media', defaultMessage: 'Add media' })}
        >
          <Paperclip />
        </Button>
        <Textarea
          ref={textareaRef}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label={t({ id: 'eunha.messages.write_a_message', defaultMessage: 'Write a message' })}
          placeholder={t({ id: 'eunha.messages.write_a_message', defaultMessage: 'Write a message' })}
          className={cn(
            'field-sizing-content max-h-40 min-h-8 flex-1 resize-none border-0 bg-transparent px-1 py-1.5 shadow-none dark:bg-transparent',
            'focus-visible:border-0 focus-visible:ring-0',
          )}
        />
        {length > maxLength - 50 && (
          <span className={cn('self-center px-1 text-xs tabular-nums', tooLong ? 'text-destructive' : 'text-muted-foreground')}>
            {maxLength - length}
          </span>
        )}
        <Button
          type="submit"
          size="icon"
          className="shrink-0 rounded-full"
          disabled={!sendable}
          aria-label={t({ id: 'compose.message.publish', defaultMessage: 'Send' })}
          title={t({ id: 'compose.message.publish', defaultMessage: 'Send' })}
        >
          <SendHorizontal />
        </Button>
      </form>
    </div>
  )
}
