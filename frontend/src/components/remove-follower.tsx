// Ending someone's follow of the member, X's Remove this follower: offered on
// their profile and in the member's own list of followers.
import { useCallback } from 'react'
import { toast } from 'sonner'

import { removeFromFollowers } from '../api.ts'
import { useConfirm } from '@/components/confirm.tsx'
import { t } from '@/i18n.tsx'
import { handle } from '@/lib/handle.ts'
import { errorMessage } from '@/lib/utils.ts'

export const removeFollowerLabel = () =>
  t({ id: 'eunha.remove_follower.action', defaultMessage: 'Remove from followers' })

/** Asks, then removes the account from the member's followers. Answers
 *  whether it was. */
export function useRemoveFollower() {
  const confirm = useConfirm()
  return useCallback(
    async (account: { id: string; acct: string }, token: string): Promise<boolean> => {
      const name = handle(account.acct)
      const sure = await confirm({
        title: t({ id: 'eunha.remove_follower.title', defaultMessage: 'Remove {name} from your followers?' }, { name }),
        description: t({ id: 'eunha.remove_follower.description', defaultMessage: 'Your posts no longer reach their home timeline. They can follow you again, and if you approve followers, they have to ask first.' }),
        confirm: t({ id: 'eunha.remove_follower.confirm', defaultMessage: 'Remove' }),
        destructive: true,
        testId: 'confirm-remove-follower',
      })
      if (!sure) return false
      try {
        await removeFromFollowers(account.id, token)
      } catch (e) {
        toast.error(errorMessage(e))
        return false
      }
      toast.success(t({ id: 'eunha.remove_follower.done', defaultMessage: 'Removed {name} from your followers.' }, { name }))
      return true
    },
    [confirm],
  )
}
