import { useState } from 'react'
import { toast } from 'sonner'

import { accountAction, undoAccount } from '../admin-api.ts'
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
import { setAccountSuspended } from '@/lib/hidden-accounts.ts'
import { errorMessage } from '@/lib/utils.ts'

/**
 * Asks before a moderator suspends a member of the server, and does it, from
 * a post of the member's. Needs `manage_users`.
 */
export function SuspendAccountDialog({
  account,
  token,
  onClose,
  onDone,
}: {
  account: Pick<mastodon.v1.Account, 'id' | 'acct'>
  token: string
  onClose: () => void
  onDone?: () => void
}) {
  const [busy, setBusy] = useState(false)
  // Unchecked unless the moderator asks (`moderation-email-opt-in`).
  const [notify, setNotify] = useState(false)
  const { id, acct } = account
  const undo = async () => {
    try {
      await undoAccount(token, id, 'unsuspend')
    } catch (e) {
      toast.error(errorMessage(e))
      return
    }
    setAccountSuspended(id, false)
    toast.success(t({ id: 'eunha.suspend_account.undone', defaultMessage: '@{acct} is no longer suspended.' }, { acct }))
  }
  const run = async () => {
    setBusy(true)
    try {
      await accountAction(token, id, { type: 'suspend', send_email_notification: notify })
    } catch (e) {
      toast.error(errorMessage(e))
      setBusy(false)
      return
    }
    onClose()
    setAccountSuspended(id, true)
    toast.success(t({ id: 'eunha.suspend_account.done', defaultMessage: 'Suspended @{acct}.' }, { acct }), {
      action: {
        label: t({ id: 'eunha.status_card.undo', defaultMessage: 'Undo' }),
        onClick: () => void undo(),
      },
    })
    onDone?.()
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            {t({ id: 'eunha.suspend_account.title', defaultMessage: 'Suspend @{acct}?' }, { acct })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t({ id: 'eunha.suspend_account.description', defaultMessage: 'They can no longer use their account, and their profile and posts are hidden from everyone. A strike is recorded, and open reports against it are closed. You can undo it for 30 days; after that, everything they posted is deleted.' })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Label className="text-sm font-normal">
          <Checkbox checked={notify} onCheckedChange={(v) => setNotify(v === true)} />
          {t({ id: 'eunha.admin.account_action_dialog.notify_the_user_by_email', defaultMessage: 'Notify the user by email' })}
        </Label>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={busy} onClick={() => void run()}>
            {t({ id: 'mastodon.admin.accounts.perform_full_suspension', defaultMessage: 'Suspend' })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
