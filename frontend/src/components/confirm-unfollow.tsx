// Mastodon's `ConfirmUnfollowModal` and `ConfirmWithdrawRequestModal`: an
// unfollow, or a follow request taken back, is asked about first. Following a
// locked account again means asking again, and waiting for its owner, so it
// is not undone by a second press.
import { useCallback } from 'react'

import { useConfirm } from '@/components/confirm.tsx'
import { t } from '@/i18n.tsx'
import { handle } from '@/lib/handle.ts'

/** Whose follow is being undone, and whether it is still only a request. */
export interface UnfollowQuestion {
  acct: string
  requested: boolean
}

function title({ acct, requested }: UnfollowQuestion) {
  // In full, as every handle outside the sidebars is (`full-handles`).
  const name = handle(acct)
  return requested
    ? t({ id: 'confirmations.withdraw_request.title', defaultMessage: 'Withdraw request to follow {name}?' }, { name })
    : t({ id: 'confirmations.unfollow.title', defaultMessage: 'Unfollow {name}?' }, { name })
}

/** Asks before an unfollow, or before a follow request is withdrawn, and
 *  answers whether to go ahead. */
export function useConfirmUnfollow() {
  const confirm = useConfirm()
  return useCallback(
    (question: UnfollowQuestion) =>
      confirm({
        title: title(question),
        confirm: question.requested
          ? t({ id: 'confirmations.withdraw_request.confirm', defaultMessage: 'Withdraw request' })
          : t({ id: 'confirmations.unfollow.confirm', defaultMessage: 'Unfollow' }),
        testId: 'confirm-unfollow',
      }),
    [confirm],
  )
}
