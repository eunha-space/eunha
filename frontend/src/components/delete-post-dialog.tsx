import { useState } from 'react'
import { toast } from 'sonner'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog.tsx'
import { t } from '@/i18n.tsx'
import { deletePost } from '@/lib/deleted-posts.ts'
import { errorMessage } from '@/lib/utils.ts'

/** Asks before the reader's post is deleted, and deletes it. */
export function DeletePostDialog({
  id,
  token,
  onClose,
  onDeleted,
}: {
  id: string
  token: string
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
          <AlertDialogTitle>{t({ id: 'eunha.status_card.delete_this_post', defaultMessage: 'Delete this post?' })}</AlertDialogTitle>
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
