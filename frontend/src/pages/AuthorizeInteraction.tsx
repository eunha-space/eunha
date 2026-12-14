import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'

import { search } from '../api.ts'
import { beginLogin, getToken } from '../auth.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { FeedSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

// Where another server sends someone who wants to follow an account or answer
// a post from their account here. Mastodon's `AuthorizeInteractionsController`,
// which asks the visitor to sign in, looks up what was named, and shows it.
//
// At `/resolve?uri=…` (`lookup`), where a mention the web client could not
// match to an account points (`localizeLinks`), it looks the address up
// without asking anyone to sign in: signed out, it finds only what this
// server already knows. When it finds nothing, it offers the address itself.
export default function AuthorizeInteraction({ lookup = false }: { lookup?: boolean }) {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const [failed, setFailed] = useState(false)
  const target = params.get('uri') ?? (params.get('acct') ?? '').replace(/^acct:/, '')

  useEffect(() => {
    if (!target) {
      setFailed(true)
      return
    }
    const token = getToken()
    if (!token && !lookup) {
      void beginLogin(false, `${window.location.pathname}${window.location.search}`)
      return
    }
    let cancelled = false
    search(target, token ?? undefined)
      .then((results) => {
        if (cancelled) return
        const status = results.statuses[0]
        const account = results.accounts[0]
        if (status) navigate(`/@${status.account.acct}/${status.id}`, { replace: true })
        else if (account) navigate(`/@${account.acct}`, { replace: true })
        else setFailed(true)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [target, navigate, lookup])

  return (
    <>
      <TopBar />
      <div className="page-frame">
        {failed ? (
          <div className="space-y-2 text-sm">
            <p className="text-destructive">{t({ id: 'eunha.authorize_interaction.nothing_was_found_at_that_address', defaultMessage: 'Nothing was found at that address.' })}</p>
            {lookup && /^https?:\/\//i.test(target) && (
              <a href={target} rel="nofollow noopener noreferrer" className="text-primary break-all underline">
                {target}
              </a>
            )}
          </div>
        ) : (
          <FeedSkeleton count={1} />
        )}
      </div>
    </>
  )
}
