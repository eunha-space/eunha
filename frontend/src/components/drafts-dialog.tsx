// The posts saved to finish later, in a window as x.com has them: choosing one
// opens it in the composer, and Edit picks some to delete. Those scheduled are
// beside them, as both are posts not sent yet.
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { toast } from 'sonner'

import { deleteDraft, listDrafts, type SavedDraft } from '../eunha-api.ts'
import { EmptyNote } from '@/components/page-notes.tsx'
import { ManageScheduled } from '@/components/scheduled-posts.tsx'
import { RowsSkeleton } from '@/components/skeletons.tsx'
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
import { Checkbox } from '@/components/ui/checkbox.tsx'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog.tsx'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs.tsx'
import { errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

export function DraftsDialog({
  token,
  open,
  onOpenChange,
  onChoose,
  onClosed,
}: {
  token: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onChoose: (draft: SavedDraft) => Promise<void>
  /** Once it is gone from the page, and the focus is free. */
  onClosed: () => void
}) {
  // A draft chosen takes the focus to the composer, not back to the button
  // that opened this window.
  const chosen = useRef(false)
  const dismiss = (next: boolean) => {
    chosen.current = false
    onOpenChange(next)
  }
  return (
    <Dialog
      open={open}
      onOpenChange={dismiss}
      onOpenChangeComplete={(next) => {
        if (!next) onClosed()
      }}
    >
      <DialogContent
        showCloseButton={false}
        finalFocus={() => !chosen.current}
        className="flex h-[min(40rem,85dvh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
      >
        <Unsent token={token} onBack={() => dismiss(false)} onChoose={async (draft) => {
            chosen.current = true
            await onChoose(draft)
          }} />
      </DialogContent>
    </Dialog>
  )
}

function Unsent({
  token,
  onBack,
  onChoose,
}: {
  token: string
  onBack: () => void
  onChoose: (draft: SavedDraft) => Promise<void>
}) {
  const [tab, setTab] = useState('drafts')
  const [drafts, setDrafts] = useState<SavedDraft[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const choosing = useRef(false)

  useEffect(() => {
    let cancelled = false
    listDrafts(token)
      .then((found) => {
        if (!cancelled) setDrafts(found)
      })
      .catch((e) => {
        if (!cancelled) setError(errorMessage(e))
      })
    return () => {
      cancelled = true
    }
  }, [token])

  const stopEditing = () => {
    setEditing(false)
    setPicked(new Set())
  }

  const toggle = (id: string) =>
    setPicked((now) => {
      const next = new Set(now)
      if (!next.delete(id)) next.add(id)
      return next
    })

  const choose = async (draft: SavedDraft) => {
    if (choosing.current) return
    choosing.current = true
    await onChoose(draft)
    choosing.current = false
  }

  const remove = async () => {
    setBusy(true)
    const ids = [...picked]
    const results = await Promise.allSettled(ids.map((id) => deleteDraft(token, id)))
    const gone = new Set(ids.filter((_, i) => results[i].status === 'fulfilled'))
    const failed = results.find((result) => result.status === 'rejected')
    setDrafts((now) => now?.filter((draft) => !gone.has(draft.id)) ?? null)
    if (failed) {
      toast.error(errorMessage(failed.reason))
      setPicked(new Set(ids.filter((id) => !gone.has(id))))
    } else {
      stopEditing()
    }
    setBusy(false)
    setConfirming(false)
  }

  const all = !!drafts?.length && picked.size === drafts.length

  return (
    <Tabs
      value={tab}
      onValueChange={(next) => {
        setTab(next as string)
        stopEditing()
      }}
      className="min-h-0 flex-1 gap-0"
    >
      <div className="flex shrink-0 items-center gap-3 px-3 py-2">
        <Button
          variant="ghost"
          size="icon"
          aria-label={t({ id: 'column_back_button.label', defaultMessage: 'Back' })}
          onClick={onBack}
        >
          <ArrowLeft />
        </Button>
        <DialogTitle>{t({ id: 'eunha.drafts.title', defaultMessage: 'Drafts' })}</DialogTitle>
        {tab === 'drafts' && !!drafts?.length && (
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => (editing ? stopEditing() : setEditing(true))}>
            {editing
              ? t({ id: 'lists.done', defaultMessage: 'Done' })
              : t({ id: 'eunha.drafts.edit', defaultMessage: 'Edit' })}
          </Button>
        )}
      </div>
      <TabsList variant="line" className="w-full shrink-0 border-b">
        <TabsTrigger value="drafts">
          {t({ id: 'eunha.drafts.unsent', defaultMessage: 'Unsent' })}
        </TabsTrigger>
        <TabsTrigger value="scheduled">
          {t({ id: 'eunha.drafts.scheduled', defaultMessage: 'Scheduled' })}
        </TabsTrigger>
      </TabsList>
      <TabsContent value="drafts" className="min-h-0 overflow-y-auto">
        {error && <p role="alert" className="text-destructive p-3">{error}</p>}
        {!drafts && !error && <RowsSkeleton />}
        {drafts?.length === 0 && (
          <EmptyNote>
            {t({ id: 'eunha.drafts.none', defaultMessage: 'No drafts yet. Close a post you are writing to save it here.' })}
          </EmptyNote>
        )}
        <ul className="divide-y">
          {drafts?.map((draft) => (
            <li key={draft.id} data-testid="draft">
              {editing ? (
                <label className="hover:bg-accent/60 flex cursor-pointer items-start gap-3 px-4 py-3">
                  <Checkbox className="mt-0.5" checked={picked.has(draft.id)} onCheckedChange={() => toggle(draft.id)} />
                  <Summary draft={draft} />
                </label>
              ) : (
                <button
                  type="button"
                  className="hover:bg-accent/60 focus-visible:bg-accent/60 flex w-full items-start gap-3 px-4 py-3 text-left outline-none"
                  onClick={() => void choose(draft)}
                >
                  <Summary draft={draft} />
                </button>
              )}
            </li>
          ))}
        </ul>
      </TabsContent>
      <TabsContent value="scheduled" className="min-h-0 overflow-y-auto p-3">
        <ManageScheduled token={token} />
      </TabsContent>
      {editing && (
        <div className="flex shrink-0 items-center justify-between border-t px-3 py-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setPicked(new Set(all ? [] : drafts?.map((draft) => draft.id)))}
          >
            {all
              ? t({ id: 'eunha.drafts.deselect_all', defaultMessage: 'Deselect all' })
              : t({ id: 'eunha.drafts.select_all', defaultMessage: 'Select all' })}
          </Button>
          <Button variant="destructive" size="sm" disabled={picked.size === 0} onClick={() => setConfirming(true)}>
            {t({ id: 'confirmations.delete.confirm', defaultMessage: 'Delete' })}
          </Button>
        </div>
      )}
      <AlertDialog open={confirming} onOpenChange={(next) => { if (!busy) setConfirming(next) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(
                { id: 'eunha.drafts.delete_title', defaultMessage: '{count, plural, one {Delete this draft?} other {Delete # drafts?}}' },
                { count: picked.size },
              )}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t({ id: 'eunha.drafts.delete_description', defaultMessage: 'What is deleted cannot be brought back.' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>
              {t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}
            </AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={busy} onClick={() => void remove()}>
              {t({ id: 'confirmations.delete.confirm', defaultMessage: 'Delete' })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Tabs>
  )
}

function Summary({ draft }: { draft: SavedDraft }) {
  const [media] = draft.mediaAttachments
  const text = draft.text.trim()
  const kind = draft.inReplyToId
    ? t({ id: 'status.reply', defaultMessage: 'Reply' })
    : draft.quotedStatusId
      ? t({ id: 'status.quote', defaultMessage: 'Quote' })
      : null
  const poll = draft.poll?.options.filter((option) => option.trim()).join(' · ')
  return (
    <>
      <span className="min-w-0 flex-1 space-y-0.5">
        {kind && <span className="text-muted-foreground block text-xs">{kind}</span>}
        {draft.spoilerText?.trim() && <span className="block font-medium wrap-anywhere">{draft.spoilerText}</span>}
        {text && <span className="line-clamp-3 wrap-anywhere whitespace-pre-wrap">{text}</span>}
        {poll && <span className="text-muted-foreground block truncate text-xs">{poll}</span>}
        {!text && !poll && !draft.spoilerText?.trim() && draft.mediaAttachments.length > 0 && (
          <span className="text-muted-foreground block">
            {t(
              { id: 'eunha.scheduled.attachments', defaultMessage: '{count, plural, one {# attachment} other {# attachments}}' },
              { count: draft.mediaAttachments.length },
            )}
          </span>
        )}
      </span>
      {media?.previewUrl && media.type !== 'audio' && (
        <img src={media.previewUrl} alt={media.description ?? ''} className="size-14 shrink-0 rounded-md object-cover" />
      )}
    </>
  )
}
