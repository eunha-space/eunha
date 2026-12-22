import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'

import { getCachedInstance, getInstance } from '../api.ts'
import { Fact, Operator, ServerBanner, signUpAnswer } from '@/pages/About.tsx'
import { StatusFeed } from '@/components/status-feed.tsx'
import { TextSkeleton } from '@/components/skeletons.tsx'
import { landingPage } from '@/lib/server-meta.ts'
import { t } from '@/i18n.tsx'

/**
 * The local timeline as a visitor's `/`. With `overview` as the landing page
 * the server's introduction is above the posts, as on Mastodon's `/overview`;
 * otherwise it stands in for them while there are none, so that a new
 * server's front page says whose it is rather than that it has nothing.
 */
export function LandingFeed() {
  if (landingPage() !== 'overview') {
    return <StatusFeed kind="local" token={null} empty={<ServerIntro />} />
  }
  return (
    <>
      <ServerIntro />
      <StatusFeed kind="local" token={null} empty={null} />
    </>
  )
}

/** Whose server this is, who runs it and who may join; the rest is on About. */
function ServerIntro() {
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
