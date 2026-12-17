import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { completeLogin, takeReturnPath } from '../auth.ts'
import { t } from '@/i18n.tsx'
import { errorMessage } from '@/lib/utils.ts'

const logins = new Map<string, Promise<void>>()

function loginOnce(code: string) {
  let login = logins.get(code)
  if (!login) {
    login = completeLogin(code)
    logins.set(code, login)
  }
  return login
}

export default function Callback() {
  const [params] = useSearchParams()
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const code = params.get('code')
    if (!code) {
      setError(params.get('error_description') ?? t({ id: 'eunha.callback.no_authorization_code_returned', defaultMessage: 'No authorization code returned.' }))
      return
    }
    loginOnce(code)
      .then(() => window.location.replace(takeReturnPath()))
      .catch((e) => setError(errorMessage(e)))
  }, [params])

  return (
    <div className="page-frame">
      <p className={error ? 'text-destructive text-sm' : 'text-muted-foreground text-sm'}>
        {error ?? t({ id: 'eunha.callback.signing_you_in', defaultMessage: 'Signing you in…' })}
      </p>
    </div>
  )
}
