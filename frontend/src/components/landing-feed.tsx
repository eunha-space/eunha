import { useEffect, useLayoutEffect, useState } from 'react'
import { Link } from 'react-router-dom'

import { getCachedInstance, getInstance } from '../api.ts'
import { ServerAbout } from '@/pages/About.tsx'
import { StatusFeed } from '@/components/status-feed.tsx'
import { ServerSummarySkeleton, TextSkeleton } from '@/components/skeletons.tsx'
import { siteName } from '@/lib/server-meta.ts'
import { t } from '@/i18n.tsx'

/**
 * The local timeline as a visitor has it, at `/` and `/local` alike, under a
 * few lines saying what server this is. While it has no posts, what About says
 * stands in for them, so that a new server's front page says whose it is
 * rather than that it has nothing.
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
  const { instance, failed } = useInstance()
  if (!instance) return failed ? null : <ServerSummarySkeleton />
  if (!instance.description) return null
  return (
    <section aria-labelledby="server-summary" className="space-y-1 border-b px-3 py-3 sm:px-4">
      <h1 id="server-summary" className="text-lg font-bold">{instance.title}</h1>
      <p className="text-foreground/90 line-clamp-3 text-sm">{instance.description}</p>
      <Link to="/about" className="text-primary inline-block text-sm hover:underline">
        {t({ id: 'eunha.landing.more_about', defaultMessage: 'More about {name}' }, { name: siteName() })}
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

/** What About says, in place of the posts there are not. */
function ServerIntro({ onShown }: { onShown: (shown: boolean) => void }) {
  const { instance, failed } = useInstance()
  // The summary over the posts says the same, so it goes while this is here,
  // before the two are seen together.
  useLayoutEffect(() => {
    onShown(true)
    return () => onShown(false)
  }, [onShown])

  if (!instance) return failed ? null : <TextSkeleton />
  return (
    <section aria-label={instance.title} className="py-3">
      <ServerAbout instance={instance} heading="h1" />
    </section>
  )
}
