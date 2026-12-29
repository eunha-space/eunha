import { closeOverlays, useBackDismiss } from '@/hooks/use-back-dismiss.ts'
import { useSeen, useStillPage } from '@/hooks/use-still-page.ts'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { toast } from 'sonner'
import { createPortal, flushSync } from 'react-dom'
import { X } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { getActiveAccountId, getToken } from '../auth.ts'
import { getStatus } from '../api.ts'
import { ApiError, type SavedDraft } from '../eunha-api.ts'
import { Compose, type ComposeHandle, type DraftInfo } from '@/components/compose.tsx'
import { DraftsDialog } from '@/components/drafts-dialog.tsx'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog.tsx'
import { Button } from '@/components/ui/button.tsx'
import { dismiss, isDismissed } from '@/lib/dismissed.ts'
import { clearDraft, readDraft, saveDraft } from '@/lib/drafts.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { mayQuote } from '@/lib/statuses.ts'
import { t } from '@/i18n.tsx'

type ComposeOptions = {
  replyTo?: mastodon.v1.Status | null
  quoteOf?: mastodon.v1.Status | null
  // Open as a message, with these people in its To field: those of a chat it
  // starts from, or nobody yet, as from the Messages page.
  messageTo?: mastodon.v1.Account[]
  // Open a post that starts with this account's handle: Mastodon's
  // `mentionCompose`, the profile menu's Mention.
  mention?: mastodon.v1.Account
  // Open a post that starts with this, as from an app (`eunha:compose`).
  text?: string
  // The text is the member's own, and kept as the draft already: it is no
  // starting text that closing may lose.
  written?: boolean
  onPosted?: (status: mastodon.v1.Status) => void
  // Go on with a draft kept with the account.
  saved?: SavedDraft
}

// What this browser keeps the draft under: what the composer was opened for.
// A quote that joins a draft already open leaves it where it is.
function draftKeyOf(options?: ComposeOptions): string {
  if (options?.saved) return `saved:${options.saved.id}`
  if (options?.replyTo) return `reply:${options.replyTo.id}`
  if (options?.quoteOf) return `quote:${options.quoteOf.id}`
  if (options?.messageTo) return `message:${options.messageTo.map((a) => a.id).sort().join(',')}`
  if (options?.mention) return `mention:${options.mention.id}`
  if (options?.text) return `share:${options.text}`
  return 'post'
}

// Mastodon's dismissed_banners id for `CONFIRM_QUIET_QUOTE`.
const QUIET_POST_HINT = 'quote/quiet_post_hint'

type ComposeModalContextValue = {
  openCompose: (options?: ComposeOptions) => void
  /** The window of the account's drafts, over the composer or the page. */
  openDrafts: () => void
}

const ComposeModalContext = createContext<ComposeModalContextValue | null>(null)

export function ComposeModalProvider({ children }: { children: ReactNode }) {
  const headingId = useId()
  const [draftVersion, setDraftVersion] = useState(0)
  const [draftKey, setDraftKey] = useState('post')
  const [open, setOpen] = useState(false)
  const [dirty, setDirtyState] = useState(false)
  // The same at once, for a key pressed before the window is drawn again.
  const dirtyNow = useRef(false)
  const setDirty = useCallback((dirty: boolean) => {
    dirtyNow.current = dirty
    setDirtyState(dirty)
  }, [])
  const closeTimer = useRef<number | undefined>(undefined)
  const [replyTo, setReplyTo] = useState<mastodon.v1.Status | null>(null)
  const [quoteOf, setQuoteOf] = useState<mastodon.v1.Status | null>(null)
  const [messageTo, setMessageTo] = useState<mastodon.v1.Account[] | undefined>(undefined)
  const [mention, setMention] = useState<mastodon.v1.Account | null>(null)
  const [text, setText] = useState('')
  // The composer decides its own mode and tells the window, which titles itself
  // by it.
  const [type, setType] = useState<'post' | 'reply' | 'message'>('post')
  // Closing a draft with something in it asks first, as x.com does, rather
  // than setting it aside: the window is the one place a post is written.
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)
  const [saved, setSaved] = useState<SavedDraft | null>(null)
  const [saving, setSaving] = useState(false)
  const [draftsOpen, setDraftsOpen] = useState(false)
  // The draft chosen, opened once the window it was chosen in is gone, so
  // that the composer has the focus.
  const chosen = useRef<ComposeOptions | null>(null)
  const composer = useRef<ComposeHandle>(null)
  // Closing is a state rather than an unmount so the panel can animate out.
  // Without it the composer would vanish on the frame the button is pressed,
  // which is the one moment the motion is actually worth having.
  const [closing, setClosing] = useState(false)
  const [onPosted, setOnPosted] =
    useState<((status: mastodon.v1.Status) => void) | null>(null)
  // A quote of a quiet public post waiting on Mastodon's note about it.
  const [quietQuote, setQuietQuote] = useState<ComposeOptions | null>(null)
  // A quote waiting on what to do with the reply being drafted.
  const [draftQuote, setDraftQuote] = useState<ComposeOptions | null>(null)
  const draftInfo = useRef<DraftInfo>({ direct: false, poll: false })
  const onDraftInfo = useCallback((info: DraftInfo) => {
    draftInfo.current = info
  }, [])

  const finishClose = useCallback(() => {
    setOpen(false)
    setDirty(false)
    setClosing(false)
    setReplyTo(null)
    setQuoteOf(null)
    setMessageTo(undefined)
    setMention(null)
    setText('')
    setSaved(null)
    setType('post')
    setConfirmingDiscard(false)
    setOnPosted(null)
  }, [setDirty])

  const close = useCallback(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finishClose()
      return
    }
    setClosing(true)
    window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(finishClose, 140)
  }, [finishClose])

  const drafting = open && dirty && !closing

  const panel = useRef<HTMLElement>(null)
  useStillPage(open)
  useSeen(panel, open)

  // A back swipe closes the window as its close button would, asking first
  // when there is a draft to lose.
  useBackDismiss(open, () => {
    setDraftsOpen(false)
    if (dirtyNow.current) setConfirmingDiscard(true)
    else close()
  })

  // The close button, the dimmed page and Escape: straight away when there
  // is nothing to lose, else once the writer says to discard it.
  const requestClose = useCallback(() => {
    if (dirtyNow.current) setConfirmingDiscard(true)
    else close()
  }, [close])

  useEffect(() => {
    if (!open || closing) return
    // A menu or dialog over the composer closes first, on its own. Whether
    // one is open is read before anything handles the key, as one that
    // Escape closes is marked closed (`data-closed`) by the time it reaches
    // the composer. One already on its way out, fading after a choice in it,
    // is not over the composer: Escape pressed then is for the composer. A
    // combobox marks its popup closed and not the list inside it.
    let overlaid = false
    const onKeyFirst = (event: KeyboardEvent) => {
      overlaid =
        event.key === 'Escape' &&
        !!document.querySelector(':is([role="menu"], [role="listbox"], [role="alertdialog"], [data-slot="combobox-content"], [data-slot="dialog-content"]):not([data-closed], [data-closed] *)')
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || overlaid) return
      requestClose()
    }
    window.addEventListener('keydown', onKeyFirst, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKeyFirst, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, closing, requestClose])

  // A fresh composer, whatever was in the last one.
  const begin = useCallback((options?: ComposeOptions) => {
    window.clearTimeout(closeTimer.current)
    setClosing(false)
    setDraftVersion((version) => version + 1)
    setDraftKey(draftKeyOf(options))
    setReplyTo(options?.replyTo ?? null)
    setQuoteOf(options?.quoteOf ?? null)
    setMessageTo(options?.messageTo)
    setMention(options?.mention ?? null)
    setText((!options?.written && options?.text) || '')
    setSaved(options?.saved ?? null)
    setOnPosted(() => options?.onPosted ?? null)
    setOpen(true)
  }, [])

  const start = useCallback((options?: ComposeOptions) => {
    const people = (accounts?: mastodon.v1.Account[]) => accounts?.map((a) => a.id).join()
    if (drafting) {
      if (replyTo?.id !== options?.replyTo?.id || quoteOf?.id !== options?.quoteOf?.id
          || people(messageTo) !== people(options?.messageTo)
          || mention?.id !== options?.mention?.id
          || (options?.text && options.text !== text)) {
        toast.info(t({ id: 'eunha.compose_modal.finish_or_close_your_current_draft', defaultMessage: 'Finish or close your current draft to start another.' }))
      }
      return
    }
    begin(options)
  }, [drafting, replyTo, quoteOf, messageTo, mention, text, begin])

  // An app's own New post button (docs/operating/app-web-views.md). What else
  // is open over the page closes first; a composer already open stays.
  const startNow = useRef(start)
  startNow.current = start
  const beginNow = useRef(begin)
  beginNow.current = begin
  useEffect(() => {
    const onCompose = (event: Event) => {
      if (!getToken()) return
      event.preventDefault()
      const { text: given, written } =
        (event as CustomEvent<{ text?: unknown; written?: unknown } | null>).detail ?? {}
      const options = typeof given === 'string' && given ? { text: given } : undefined
      // Written already, as another account: a draft of this one's from now on,
      // to ask about before it is thrown away. One this account had stays kept,
      // for the next post.
      const goOn = options && written === true
        ? () => {
            const kept = readDraft(draftKeyOf())
            const taken = kept ? { ...options, written: true } : undefined
            saveDraft(draftKeyOf(taken), { text: options.text })
            beginNow.current(taken)
          }
        : null
      // At once, while the app's call is still being handled: an iPhone raises
      // its keyboard only for a focus given then (`focusAt` in compose.tsx).
      const startAtOnce = () => flushSync(() => (goOn ? goOn() : startNow.current(options)))
      if (open && !closing) startAtOnce()
      else closeOverlays(startAtOnce)
    }
    window.addEventListener('eunha:compose', onCompose)
    return () => window.removeEventListener('eunha:compose', onCompose)
  }, [open, closing])

  // The app has given what is written here to another account's page, to go on
  // with there (`PostingAs`): none of it is to stay with this one.
  useEffect(() => {
    if (!open) return
    const onMoved = () => {
      clearDraft(draftKey)
      finishClose()
    }
    window.addEventListener('eunha:compose-moved', onMoved)
    return () => window.removeEventListener('eunha:compose-moved', onMoved)
  }, [open, draftKey, finishClose])

  const openDrafts = useCallback(() => setDraftsOpen(true), [])

  // The posts it answers and quotes are asked for again. One that is gone is
  // left out, and said to be; the draft goes no wider than it was going.
  const chooseDraft = useCallback(async (draft: SavedDraft) => {
    let gone = false
    const find = (id: string | null) =>
      id
        ? getStatus(id, getToken() ?? undefined).catch((error: unknown) => {
            const status = error instanceof ApiError ? error.status : (error as { statusCode?: number }).statusCode
            if (status !== 404) throw error
            gone = true
            return null
          })
        : null
    try {
      const [replyTo, quoteOf] = await Promise.all([find(draft.inReplyToId), find(draft.quotedStatusId)])
      if (gone) {
        toast.info(t({ id: 'eunha.drafts.post_gone', defaultMessage: 'The post this draft answers or quotes is no longer available.' }))
      }
      chosen.current = { replyTo, quoteOf, saved: draft }
      setDraftsOpen(false)
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }, [])

  const saveToDrafts = async () => {
    setSaving(true)
    try {
      await composer.current?.saveToDrafts()
      setConfirmingDiscard(false)
      close()
      toast.success(t({ id: 'eunha.drafts.saved', defaultMessage: 'Saved to your drafts.' }), {
        action: { label: t({ id: 'eunha.compose.view_scheduled', defaultMessage: 'View' }), onClick: openDrafts },
      })
    } catch (error) {
      // The composer stays as it was, with everything in it.
      setConfirmingDiscard(false)
      toast.error(t({ id: 'eunha.drafts.could_not_save', defaultMessage: 'Could not save the draft.' }), {
        description: errorMessage(error),
      })
    } finally {
      setSaving(false)
    }
  }

  // Mastodon's `quoteCompose`: a quote joins the draft being written, or
  // starts one.
  const addQuote = useCallback((options: ComposeOptions) => {
    if (!drafting) {
      begin(options)
      return
    }
    setQuoteOf(options.quoteOf ?? null)
  }, [drafting, begin])

  // Mastodon's `quoteComposeByStatus`, in its order: a draft holding what a
  // quote cannot join refuses it; so does a post the reader may not quote;
  // quoting a quiet public post first says what that does to the quote,
  // until told not to again; and a reply being drafted asks whether the
  // quote joins it. Otherwise the quote joins the draft, or starts one.
  const openCompose = useCallback((options?: ComposeOptions) => {
    const quoted = options?.quoteOf
    if (!options || !quoted) {
      start(options)
      return
    }
    if (drafting) {
      const refusal = draftInfo.current.direct
        ? t({ id: 'quote_error.private_mentions', defaultMessage: 'Quoting is not allowed with direct mentions.' })
        : draftInfo.current.poll
          ? t({ id: 'quote_error.poll', defaultMessage: 'Quoting is not allowed with polls.' })
          : quoteOf
            ? t({ id: 'quote_error.quote', defaultMessage: 'Only one quote at a time is allowed.' })
            : null
      if (refusal) {
        toast.error(refusal)
        return
      }
    }
    if (!mayQuote(quoted)) {
      toast.error(t({ id: 'quote_error.unauthorized', defaultMessage: 'You are not authorized to quote this post.' }))
      return
    }
    if (quoted.visibility === 'unlisted' && !isDismissed(QUIET_POST_HINT)) {
      setQuietQuote(options)
      return
    }
    if (drafting && replyTo) {
      setDraftQuote(options)
      return
    }
    addQuote(options)
  }, [start, drafting, quoteOf, replyTo, addQuote])

  const value = useMemo(() => ({ openCompose, openDrafts }), [openCompose, openDrafts])
  const token = getToken()
  // A reply is a reply even when it is private, matching upstream's
  // `selectComposeType` — reply wins over message.
  const isMessage = type === 'message'

  return (
    <ComposeModalContext.Provider value={value}>
      {children}
      <AlertDialog
        open={!!quietQuote}
        onOpenChange={(next) => {
          if (!next) setQuietQuote(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t({ id: 'confirmations.quiet_post_quote_info.title', defaultMessage: 'Quoting quiet public posts' })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t({ id: 'confirmations.quiet_post_quote_info.message', defaultMessage: 'When quoting a quiet public post, your post will be hidden from trending timelines.' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              onClick={() => {
                dismiss(QUIET_POST_HINT)
                if (quietQuote) addQuote(quietQuote)
              }}
            >
              {t({ id: 'confirmations.quiet_post_quote_info.dismiss', defaultMessage: 'Don\'\'t remind me again' })}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setQuietQuote(null)
                if (quietQuote) addQuote(quietQuote)
              }}
            >
              {t({ id: 'remove_quote_hint.button_label', defaultMessage: 'Got it' })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* As x.com asks on closing a post: save it to the drafts, or not. */}
      <AlertDialog open={confirmingDiscard && !isMessage} onOpenChange={(next) => { if (!saving) setConfirmingDiscard(next) }}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {saved
                ? t({ id: 'eunha.drafts.save_changes_title', defaultMessage: 'Save your changes?' })
                : t({ id: 'eunha.drafts.save_title', defaultMessage: 'Save this post?' })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {saved
                ? t({ id: 'eunha.drafts.save_changes_description', defaultMessage: 'If you discard them, the draft stays as you last saved it.' })
                : t({ id: 'eunha.drafts.save_description', defaultMessage: 'Save it to your drafts to finish and post later.' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex flex-col gap-2">
            <Button disabled={saving} onClick={() => void saveToDrafts()}>
              {t({ id: 'lists.save', defaultMessage: 'Save' })}
            </Button>
            <Button
              variant="destructive"
              disabled={saving}
              onClick={() => {
                setConfirmingDiscard(false)
                clearDraft(draftKey)
                close()
              }}
            >
              {t({ id: 'eunha.confirm.discard', defaultMessage: 'Discard' })}
            </Button>
            <AlertDialogCancel variant="ghost" disabled={saving}>
              {t({ id: 'confirmations.discard_draft.post.cancel', defaultMessage: 'Resume draft' })}
            </AlertDialogCancel>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      {token && (
        <DraftsDialog
          token={token}
          open={draftsOpen}
          onOpenChange={setDraftsOpen}
          onChoose={chooseDraft}
          onClosed={() => {
            const options = chosen.current
            chosen.current = null
            if (options) begin(options)
          }}
        />
      )}
      {/* Mastodon's `ConfirmDiscardDraftModal`, for a message, which has no
          place among the drafts. */}
      <AlertDialog open={confirmingDiscard && isMessage} onOpenChange={setConfirmingDiscard}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t({ id: 'confirmations.discard_draft.post.title', defaultMessage: 'Discard your draft post?' })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t({ id: 'confirmations.discard_draft.post.message', defaultMessage: 'Continuing will discard the post you are currently composing.' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t({ id: 'confirmations.discard_draft.post.cancel', defaultMessage: 'Resume draft' })}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirmingDiscard(false)
                clearDraft(draftKey)
                close()
              }}
            >
              {t({ id: 'confirmations.discard_draft.confirm', defaultMessage: 'Discard and continue' })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* Mastodon's `ComposerQuoteAddConfirm`. */}
      <AlertDialog
        open={!!draftQuote}
        onOpenChange={(next) => {
          if (!next) setDraftQuote(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t({ id: 'compose.quote_modal.title', defaultMessage: 'Draft in progress' })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t({ id: 'compose.cancel_modal.body', defaultMessage: 'You have a draft already in progress. What would you like to do?' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex flex-col gap-2">
            <Button
              onClick={() => {
                setDraftQuote(null)
                if (draftQuote) addQuote(draftQuote)
              }}
            >
              {t({ id: 'compose.quote_modal.add', defaultMessage: 'Add quote to existing draft' })}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setDraftQuote(null)
                clearDraft(draftKey)
                if (draftQuote) begin(draftQuote)
              }}
            >
              {t({ id: 'compose.quote_modal.delete', defaultMessage: 'Delete draft and start a new post' })}
            </Button>
            <AlertDialogCancel variant="ghost">{t({ id: 'compose.quote_modal.cancel', defaultMessage: 'Go back' })}</AlertDialogCancel>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      {open && token
        ? createPortal(
            <>
            {/* The page dims behind the open window, so the window reads as
                one; clicking the dimmed page closes it, asking first if
                there is a draft to lose. */}
              <div
                aria-hidden
                data-closing={closing || undefined}
                // Not shown on a phone, where the window fills the screen.
                className={cn(
                  'compose-backdrop fixed inset-0 z-50',
                  closing
                    ? 'motion-safe:animate-out motion-safe:fade-out motion-safe:duration-150 fill-mode-forwards'
                    : 'motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200',
                )}
                onClick={requestClose}
              />
            <section
              ref={panel}
              aria-labelledby={headingId}
              data-mode={isMessage ? 'message' : 'post'}
              className={cn(
                'compose-panel text-foreground fixed z-50 md:rounded-xl md:border md:shadow-xl',
                // Where it sits and how wide: `.compose-panel` in styles.css.
                // Motion eunha adds: upstream swaps the panel in with none.
                closing
                  ? 'motion-safe:animate-out motion-safe:fade-out md:motion-safe:zoom-out-95 motion-safe:slide-out-to-bottom-2 md:motion-safe:slide-out-to-top-2 motion-safe:duration-150'
                  : 'motion-safe:animate-in motion-safe:fade-in md:motion-safe:zoom-in-95 motion-safe:slide-in-from-bottom-4 md:motion-safe:slide-in-from-top-4 motion-safe:duration-200',
                // The page's own ground: on a phone the window is a page.
                // The ground changes in message mode, which is the whole
                // point of it being a mode: you can see what you are writing
                // into without reading a label.
                isMessage ? 'bg-secondary' : 'bg-background',
                'flex flex-col',
              )}
            >
              <div
                className={cn(
                  'flex shrink-0 items-center gap-3 border-b px-3 py-2',
                )}
              >
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0"
                  aria-label={t({ id: 'lightbox.close', defaultMessage: 'Close' })}
                  onClick={requestClose}
                >
                  <X />
                </Button>
                <h2 id={headingId} className="shrink-0 text-sm font-semibold">
                  {type === 'reply'
                    ? t({ id: 'status.reply', defaultMessage: 'Reply' })
                    : isMessage
                      ? t({ id: 'compose_form.message.title.new', defaultMessage: 'New message' })
                      : quoteOf
                        ? t({ id: 'keyboard_shortcuts.quote', defaultMessage: 'Quote post' })
                        : t({ id: 'compose.post.title.new', defaultMessage: 'New post' })}
                </h2>
                {/* Only while there is nothing here to lose to another. */}
                {!isMessage && !dirty && (
                  <Button variant="ghost" size="sm" className="ml-auto shrink-0" onClick={openDrafts}>
                    {t({ id: 'eunha.drafts.title', defaultMessage: 'Drafts' })}
                  </Button>
                )}
              </div>
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
                <Compose
                  key={`${getActiveAccountId()}:${draftVersion}`}
                  token={token}
                  replyTo={replyTo}
                  quoteOf={quoteOf}
                  messageTo={messageTo}
                  initialText={mention ? `@${mention.acct} ` : text}
                  onTypeChange={setType}
                  onDraftChange={setDirty}
                  onDraftInfo={onDraftInfo}
                  onMove={window.eunhaHost?.onChooseAccount ? (text) => window.eunhaHost?.onChooseAccount?.({ text }) : undefined}
                  draftKey={draftKey}
                  saved={saved}
                  handle={composer}
                  // Only the quote goes: what was written stays, as a post
                  // of its own. With nothing written, neither does the window.
                  onCancelQuote={() => {
                    if (dirty || replyTo) setQuoteOf(null)
                    else close()
                  }}
                  onPosted={(status) => {
                    onPosted?.(status)
                    close()
                  }}
                  onScheduled={close}
                  framed={false}
                />
              </div>
            </section>
            </>,
            document.body,
          )
        : null}
    </ComposeModalContext.Provider>
  )
}

/**
 * For what is drawn in an overlay of the page: opening the composer from
 * `children` goes through `leave`, which closes the overlay and then opens it.
 * The composer's window over the overlay would count as a press outside it, and
 * Escape would close both.
 */
export function ComposeModalAfter({ leave, children }: {
  leave: (then: () => void) => void
  children: ReactNode
}) {
  const { openCompose, openDrafts } = useComposeModal()
  const latest = useRef(leave)
  latest.current = leave
  const value = useMemo(
    () => ({
      openCompose: (options?: ComposeOptions) => latest.current(() => openCompose(options)),
      openDrafts: () => latest.current(openDrafts),
    }),
    [openCompose, openDrafts],
  )
  return <ComposeModalContext.Provider value={value}>{children}</ComposeModalContext.Provider>
}

export function useComposeModal() {
  const context = useContext(ComposeModalContext)
  if (!context) throw new Error('useComposeModal must be used inside ComposeModalProvider')
  return context
}
