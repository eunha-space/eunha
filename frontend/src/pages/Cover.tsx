import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'

import { getCachedInstance, getInstance } from '../api.ts'
import { beginLogin } from '../auth.ts'
import { ServerBanner } from '@/pages/About.tsx'
import { LanguageButton } from '@/components/language-menu.tsx'
import { ModeToggle } from '@/components/mode-toggle.tsx'
import { Button } from '@/components/ui/button.tsx'
import { localFeedForVisitors, serverName } from '@/lib/server-meta.ts'
import { t } from '@/i18n.tsx'
import { startSignUp } from '@/lib/sign-up.ts'

/**
 * A visitor's `/` with `overview` as the landing page: the server's picture,
 * its name, what it says of itself and the way in, with none of the
 * navigation. It shows no posts, so a server that keeps its own from visitors
 * can have it too, only without the way to them.
 */
export default function Cover() {
  const [instance, setInstance] = useState(getCachedInstance)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let cancelled = false
    getInstance()
      .then((loaded) => !cancelled && setInstance(loaded))
      .catch(() => !cancelled && setFailed(true))
    return () => {
      cancelled = true
    }
  }, [])
  const title = instance?.title ?? serverName() ?? ''
  useEffect(() => {
    if (title) document.title = title
  }, [title])

  // Drawn whole once the server has answered, rather than moving down as its
  // picture comes in; without an answer, its name and the way in are enough.
  if (!instance && !failed) return null
  const icon = (instance?.icon as { src?: string }[] | undefined)?.at(-1)?.src
  const uploaded = !!(instance?.thumbnail as { versions?: object } | undefined)?.versions
  const open = instance?.registrations?.enabled ?? false
  const signIn = t({ id: 'sign_in_banner.sign_in', defaultMessage: 'Sign in' })
  const link = 'text-primary inline-flex min-h-11 items-center hover:underline'
  return (
    <div className="flex min-h-dvh flex-col px-6 py-4">
      <main className="cover my-auto flex w-full max-w-lg flex-col items-center gap-5 self-center py-6 text-center">
        {/* At its own shape, never cropped or enlarged: it may be a logo. */}
        {instance && uploaded ? (
          <ServerBanner instance={instance} className="max-h-72 max-w-full rounded-2xl" />
        ) : (
          icon && <img src={icon} alt="" className="size-18 rounded-2xl object-cover" />
        )}
        <h1 className="mt-2 max-w-full text-4xl font-bold tracking-tight text-balance break-words sm:text-5xl">{title}</h1>
        {instance?.description && (
          <p className="max-w-full text-lg text-balance break-words">{instance.description}</p>
        )}
        <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          {open && (
            <Button className="h-11 rounded-full px-6 text-base" onClick={startSignUp}>
              {t({ id: 'sign_in_banner.create_account', defaultMessage: 'Create account' })}
            </Button>
          )}
          <Button
            variant={open ? 'link' : 'default'}
            className="h-11 rounded-full px-6 text-base"
            onClick={() => void beginLogin()}
          >
            {signIn}
          </Button>
        </div>
        <nav className="flex flex-wrap justify-center gap-x-6 text-sm">
          {localFeedForVisitors() && (
            <Link to="/local" className={link}>
              {t({ id: 'eunha.cover.recent_posts', defaultMessage: 'Recent posts' })}
            </Link>
          )}
          <Link to="/about" className={link}>
            {t({ id: 'column.about', defaultMessage: 'About' })}
          </Link>
        </nav>
      </main>
      <footer className="flex items-center justify-end gap-2">
        <ModeToggle />
        <LanguageButton />
      </footer>
    </div>
  )
}
