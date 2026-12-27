import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'

import { getCachedInstance, getInstance } from '../api.ts'
import { Fact, Operator, ServerBanner, signUpAnswer } from '@/pages/About.tsx'
import { StatusFeed } from '@/components/status-feed.tsx'
import { TextSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

/**
 * The local timeline as a visitor's `/`, under a few lines saying what server
 * this is. While it has no posts the whole introduction stands in for them, so
 * that a new server's front page says whose it is rather than that it has
 * nothing.
 */
export function LandingFeed() {
  const [empty, setEmpty] = useState(false)
  return (
    <>
      {!empty && <ServerSummary />}
      <StatusFeed kind="local" token={null} empty={<ServerIntro onShown={setEmpty} />} />
    </>
  )
}

/** The server's name and description, over its posts. One without a
 *  description has nothing to add to the name already in the bar. */
function ServerSummary() {
  const instance = useInstance().instance
  if (!instance?.description) return null
  return (
    <section aria-labelledby="server-summary" className="space-y-1 border-b px-3 py-3 sm:px-4">
      <h1 id="server-summary" className="text-lg font-bold">{instance.title}</h1>
      <p className="text-foreground/90 line-clamp-3 text-sm">{instance.description}</p>
      <Link to="/about" className="text-primary inline-block text-sm hover:underline">
        {t({ id: 'eunha.landing.more_about', defaultMessage: 'More about this server' })}
      </Link>
    </section>
  )
}

/** The instance as last known, then as the server has it. */
function useInstance() {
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
  return { instance, failed }
}

/** Whose server this is, who runs it and who may join; the rest is on About. */
function ServerIntro({ onShown }: { onShown: (shown: boolean) => void }) {
  const { instance, failed } = useInstance()
  // The summary over the posts says the same, so it goes while this is here.
  useEffect(() => {
    onShown(true)
    return () => onShown(false)
  }, [onShown])

  if (!instance) return failed ? null : <TextSkeleton />
  return (
    <section aria-labelledby="server-intro" className="space-y-4 py-3">
      <ServerBanner instance={instance} />
      <div className="space-y-2">
        <h1 id="server-intro" className="text-2xl font-bold">{instance.title}</h1>
        {instance.description && <p className="text-foreground/90">{instance.description}</p>}
      </div>
      <div className="bg-card divide-y overflow-hidden rounded-xl border">
        {instance.contact?.account && <Operator account={instance.contact.account} />}
        <dl>
          <Fact label={t({ id: 'eunha.about.signing_up', defaultMessage: 'Signing up' })}>{signUpAnswer(instance)}</Fact>
        </dl>
      </div>
      <Link to="/about" className="text-primary inline-block text-sm hover:underline">
        {t({ id: 'eunha.landing.more_about', defaultMessage: 'More about this server' })}
      </Link>
    </section>
  )
}
