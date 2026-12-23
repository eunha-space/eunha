// Mastodon's `ConfirmUnfollowModal` and `ConfirmWithdrawRequestModal`: an
// unfollow, or a follow request taken back, is asked about first. Following a
// locked account again means asking again, and waiting for its owner, so it
// is not undone by a second press.
//
// The dialog lives here, at the root, not beside the button that asks: a
// button in an account's hover card goes away as the card closes, and the
// question has to stay until it is answered.
import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from 'react'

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
import { handle } from '@/lib/handle.ts'

/** Whose follow is being undone, and whether it is still only a request. */
export interface UnfollowQuestion {
  acct: string
  requested: boolean
}

type ConfirmUnfollow = (question: UnfollowQuestion) => Promise<boolean>

const ConfirmUnfollowContext = createContext<ConfirmUnfollow | null>(null)

function title({ acct, requested }: UnfollowQuestion) {
  // In full, as every handle outside the sidebars is (`full-handles`).
  const name = handle(acct)
  return requested
    ? t({ id: 'confirmations.withdraw_request.title', defaultMessage: 'Withdraw request to follow {name}?' }, { name })
    : t({ id: 'confirmations.unfollow.title', defaultMessage: 'Unfollow {name}?' }, { name })
}

export function ConfirmUnfollowProvider({ children }: { children: ReactNode }) {
  const [question, setQuestion] = useState<UnfollowQuestion | null>(null)
  const [open, setOpen] = useState(false)
  const answer = useRef<((confirmed: boolean) => void) | null>(null)

  const settle = useCallback((confirmed: boolean) => {
    answer.current?.(confirmed)
    answer.current = null
    setOpen(false)
  }, [])

  const confirm = useCallback<ConfirmUnfollow>((next) => {
    // A question still open is answered no: only the newest one is shown.
    answer.current?.(false)
    setQuestion(next)
    setOpen(true)
    return new Promise<boolean>((resolve) => {
      answer.current = resolve
    })
  }, [])

  return (
    <ConfirmUnfollowContext.Provider value={confirm}>
      {children}
      <AlertDialog open={open} onOpenChange={(next) => !next && settle(false)}>
        <AlertDialogContent data-testid="confirm-unfollow">
          {/* Kept while the dialog fades out, so its words do not go blank. */}
          {question && (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>{title(question)}</AlertDialogTitle>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}</AlertDialogCancel>
                <AlertDialogAction onClick={() => settle(true)}>
                  {question.requested
                    ? t({ id: 'confirmations.withdraw_request.confirm', defaultMessage: 'Withdraw request' })
                    : t({ id: 'confirmations.unfollow.confirm', defaultMessage: 'Unfollow' })}
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </ConfirmUnfollowContext.Provider>
  )
}

// Outside the provider there is no dialog to show; the browser's own asks.
const askTheBrowser: ConfirmUnfollow = (question) => Promise.resolve(window.confirm(title(question)))

/** Asks before an unfollow, or before a follow request is withdrawn, and
 *  answers whether to go ahead. */
export function useConfirmUnfollow(): ConfirmUnfollow {
  return useContext(ConfirmUnfollowContext) ?? askTheBrowser
}
