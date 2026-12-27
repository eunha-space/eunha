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
import { t } from '@/i18n.tsx'
import { setAccountHidden } from '@/lib/hidden-accounts.ts'
import { errorMessage } from '@/lib/utils.ts'

/**
 * Asks before a moderator mutes an account for the whole server, and does it:
 * Mastodon's *limit*, from a post of the account's. Needs `manage_users`.
 */
export function LimitAccountDialog({
  account,
  token,
  onClose,
}: {
  account: Pick<mastodon.v1.Account, 'id' | 'acct'>
  token: string
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const { id, acct } = account
  const undo = async () => {
    try {
      await undoAccount(token, id, 'unsilence')
    } catch (e) {
      toast.error(errorMessage(e))
      return
    }
    setAccountHidden(id, false)
    toast.success(t({ id: 'eunha.limit_account.undone', defaultMessage: '@{acct} is no longer muted for everyone.' }, { acct }))
  }
  const run = async () => {
    setBusy(true)
    try {
      // The email is sent unless told not to (`moderation-email-opt-in`).
      await accountAction(token, id, { type: 'silence', send_email_notification: false })
    } catch (e) {
      toast.error(errorMessage(e))
      setBusy(false)
      return
    }
    onClose()
    setAccountHidden(id, true)
    toast.success(t({ id: 'eunha.limit_account.done', defaultMessage: 'Muted @{acct} for everyone on this server.' }, { acct }), {
      action: {
        label: t({ id: 'eunha.status_card.undo', defaultMessage: 'Undo' }),
        onClick: () => void undo(),
      },
    })
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            {t({ id: 'eunha.limit_account.title', defaultMessage: 'Mute @{acct} for everyone?' }, { acct })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t({ id: 'eunha.limit_account.description', defaultMessage: 'This limits the account: only people who follow it still see its posts. A strike is recorded, and open reports against it are closed. You can undo it from its profile.' })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={busy} onClick={() => void run()}>
            {t({ id: 'eunha.limit_account.confirm', defaultMessage: 'Mute for everyone' })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
