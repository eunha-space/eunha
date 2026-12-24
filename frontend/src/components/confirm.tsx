// The one way eunha asks before something that cannot be taken back, or that
// is easy to press by accident: `useConfirm` asks and answers yes or no.
//
// The dialog lives here, at the root, not beside the button that asks: a
// button in an account's hover card goes away as the card closes, and the
// question has to stay until it is answered. A question asked from inside
// another dialog is the exception, and draws `ConfirmDialog` in that dialog:
// a press in a dialog from elsewhere would count as one outside it.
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
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog.tsx'
import { t } from '@/i18n.tsx'

export interface Question {
  title: string
  description?: string
  /** What the button that goes ahead says. */
  confirm: string
  /** What the button that does not says; Cancel, unless said. */
  cancel?: string
  /** Whether going ahead loses something, which draws its button in red. */
  destructive?: boolean
  testId?: string
}

/** The question as a dialog. `question` is kept while it fades out, so that
 *  its words do not go blank. */
export function ConfirmDialog({
  question,
  open,
  onAnswer,
}: {
  question: Question | null
  open: boolean
  onAnswer: (confirmed: boolean) => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onAnswer(false)}>
      <AlertDialogContent data-testid={question?.testId}>
        {question && (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>{question.title}</AlertDialogTitle>
              {question.description && (
                <AlertDialogDescription>{question.description}</AlertDialogDescription>
              )}
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>
                {question.cancel ?? t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}
              </AlertDialogCancel>
              <AlertDialogAction
                variant={question.destructive ? 'destructive' : 'default'}
                onClick={() => onAnswer(true)}
              >
                {question.confirm}
              </AlertDialogAction>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  )
}

type Confirm = (question: Question) => Promise<boolean>

const ConfirmContext = createContext<Confirm | null>(null)

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [question, setQuestion] = useState<Question | null>(null)
  const [open, setOpen] = useState(false)
  const answer = useRef<((confirmed: boolean) => void) | null>(null)

  const settle = useCallback((confirmed: boolean) => {
    answer.current?.(confirmed)
    answer.current = null
    setOpen(false)
  }, [])

  const confirm = useCallback<Confirm>((next) => {
    // A question still open is answered no: only the newest one is shown.
    answer.current?.(false)
    setQuestion(next)
    setOpen(true)
    return new Promise<boolean>((resolve) => {
      answer.current = resolve
    })
  }, [])

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <ConfirmDialog question={question} open={open} onAnswer={settle} />
    </ConfirmContext.Provider>
  )
}

// Outside the provider there is no dialog to show; the browser's own asks.
const askTheBrowser: Confirm = ({ title, description }) =>
  Promise.resolve(window.confirm(description ? `${title}\n\n${description}` : title))

/** Asks, and answers whether to go ahead. */
export function useConfirm(): Confirm {
  return useContext(ConfirmContext) ?? askTheBrowser
}

/** What is asked before changes not yet saved are thrown away. */
export const discardChanges = (): Question => ({
  title: t({ id: 'eunha.confirm.discard_changes', defaultMessage: 'Discard your changes?' }),
  description: t({ id: 'eunha.confirm.discard_changes_hint', defaultMessage: 'What you changed has not been saved.' }),
  confirm: t({ id: 'eunha.confirm.discard', defaultMessage: 'Discard' }),
  cancel: t({ id: 'eunha.confirm.keep_editing', defaultMessage: 'Keep editing' }),
  destructive: true,
})
