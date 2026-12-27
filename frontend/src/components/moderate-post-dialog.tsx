import { useState } from 'react'
import { toast } from 'sonner'

import { moderatePost, type ModerationActionType } from '../admin-api.ts'
import type { mastodon } from '../masto.ts'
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
import { Checkbox } from '@/components/ui/checkbox.tsx'
import { Label } from '@/components/ui/label.tsx'
import { t } from '@/i18n.tsx'
import { errorMessage } from '@/lib/utils.ts'

/**
 * Asks before a moderator deletes someone's post or marks it sensitive, and
 * does it: what the administration does through a report, from the post.
 */
export function ModeratePostDialog({
  status,
  action,
  token,
  onClose,
  onDone,
}: {
  status: mastodon.v1.Status
  action: ModerationActionType
  token: string
  onClose: () => void
  onDone: () => void
}) {
  const [busy, setBusy] = useState(false)
  // Unchecked unless the moderator asks (`moderation-email-opt-in`).
  const [notify, setNotify] = useState(false)
  const { acct } = status.account
  // Only a member of this server can be written to.
  const local = !acct.includes('@')
  const deleting = action === 'delete'
  const run = async () => {
    setBusy(true)
    try {
      await moderatePost(token, status.account.id, status.id, action, local && notify)
    } catch (e) {
      toast.error(errorMessage(e))
      setBusy(false)
      return
    }
    toast.success(
      deleting
        ? t({ id: 'eunha.moderate_post.deleted', defaultMessage: 'Deleted the post by @{acct}.' }, { acct })
        : t({ id: 'eunha.moderate_post.marked', defaultMessage: 'Marked the post by @{acct} as sensitive.' }, { acct }),
    )
    onClose()
    onDone()
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            {deleting
              ? t({ id: 'eunha.moderate_post.delete_title', defaultMessage: 'Delete this post by @{acct}?' }, { acct })
              : t({ id: 'eunha.moderate_post.mark_title', defaultMessage: 'Mark this post by @{acct} as sensitive?' }, { acct })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {!deleting
              ? t({ id: 'eunha.moderate_post.mark_description', defaultMessage: 'Its media is hidden behind a warning for everyone on this server, and a strike is recorded against the account.' })
              : local
                ? t({ id: 'eunha.moderate_post.delete_description', defaultMessage: 'It is deleted for everyone, and a strike is recorded against the account. This cannot be undone.' })
                : t({ id: 'eunha.moderate_post.delete_remote_description', defaultMessage: 'It is deleted from this server only, and a strike is recorded against the account. This cannot be undone.' })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {local && (
          <Label className="text-sm font-normal">
            <Checkbox checked={notify} onCheckedChange={(v) => setNotify(v === true)} />
            {t({ id: 'eunha.admin.account_action_dialog.notify_the_user_by_email', defaultMessage: 'Notify the user by email' })}
          </Label>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}</AlertDialogCancel>
          <AlertDialogAction variant={deleting ? 'destructive' : 'default'} disabled={busy} onClick={() => void run()}>
            {deleting
              ? t({ id: 'confirmations.delete.confirm', defaultMessage: 'Delete' })
              : t({ id: 'collections.mark_as_sensitive', defaultMessage: 'Mark as sensitive' })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
