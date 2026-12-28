import { useState } from 'react'
import { toast } from 'sonner'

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
import { t } from '@/i18n.tsx'
import { deletePost } from '@/lib/deleted-posts.ts'
import { errorMessage } from '@/lib/utils.ts'

/** Asks before the reader's post, or message in a chat, is deleted, and deletes it. */
export function DeletePostDialog({
  id,
  token,
  message = false,
  onClose,
  onDeleted,
}: {
  id: string
  token: string
  /** It is a message in a chat, which goes for everyone in it. */
  message?: boolean
  onClose: () => void
  onDeleted?: () => void
}) {
  const [deleting, setDeleting] = useState(false)
  const remove = async () => {
    setDeleting(true)
    try {
      await deletePost(id, token)
      onDeleted?.()
    } catch (e) {
      toast.error(errorMessage(e))
    }
    onClose()
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && !deleting && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {message
              ? t({ id: 'eunha.messages.delete_message_title', defaultMessage: 'Delete this message?' })
              : t({ id: 'eunha.status_card.delete_this_post', defaultMessage: 'Delete this post?' })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {message
              ? t({ id: 'eunha.messages.delete_message_description', defaultMessage: 'It is deleted for everyone in the chat, not only for you. Other servers are asked to delete their copies, but may keep them.' })
              : t({ id: 'eunha.status_card.delete_post_description', defaultMessage: 'Other servers are asked to delete their copies, but may keep them.' })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting}>{t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={deleting} onClick={() => void remove()}>
            {t({ id: 'confirmations.delete.confirm', defaultMessage: 'Delete' })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
