// What a page shows in place of its content: that there is none yet, or that
// it takes an account to see it. The same everywhere.
import { useEffect, type ReactNode } from 'react'

import { beginLogin } from '../auth.ts'
import { Button } from '@/components/ui/button.tsx'
import { t } from '@/i18n.tsx'

/** Says that a list has nothing in it. */
export function EmptyNote({ children }: { children: ReactNode }) {
  return <p className="text-muted-foreground px-3 py-6 text-center text-sm">{children}</p>
}

/** Says what signing in is for here, and offers it. */
export function SignInNote({ children }: { children?: ReactNode }) {
  return (
    <div className="space-y-3 px-3 py-6 text-center">
      <p className="text-muted-foreground text-sm">
        {children ?? t({ id: 'eunha.page_notes.sign_in', defaultMessage: 'Sign in to see this page.' })}
      </p>
      <Button onClick={() => void beginLogin()}>
        {t({ id: 'mastodon.user_mailer.welcome.sign_in_action', defaultMessage: 'Sign in' })}
      </Button>
    </div>
  )
}

/**
 * Says why a list could not be loaded, with a way to ask again. It asks by
 * itself once the device is back on a network, or its reader back on the page.
 */
export function FeedError({ children, onRetry }: { children: ReactNode; onRetry: () => void }) {
  useEffect(() => {
    const back = () => {
      if (navigator.onLine && document.visibilityState === 'visible') onRetry()
    }
    window.addEventListener('online', back)
    document.addEventListener('visibilitychange', back)
    return () => {
      window.removeEventListener('online', back)
      document.removeEventListener('visibilitychange', back)
    }
  }, [onRetry])
  return (
    <div role="alert" className="flex flex-col items-center gap-3 px-3 py-6 text-center text-sm">
      <p className="text-muted-foreground">{children}</p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        {t({ id: 'status.context.retry', defaultMessage: 'Retry' })}
      </Button>
    </div>
  )
}
