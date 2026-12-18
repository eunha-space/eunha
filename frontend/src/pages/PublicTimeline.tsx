import { useEffect, useState } from 'react'
import { Navigate, useLocation } from 'react-router-dom'

import { getCachedInstance, getInstance, limitedFederation } from '../api.ts'
import { getToken } from '../auth.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { PageHeader } from '@/components/page-header.tsx'
import { StatusFeed } from '@/components/status-feed.tsx'
import { FeedSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

/**
 * What decides who may read the federated feed, from the instance:
 * `remote_live_feed_access`, `undefined` until the instance has loaded, and
 * whether it runs in limited federation mode. A failed load answers `public`
 * and not limited, leaving the server to refuse the feed itself.
 */
function useRemoteFeed(): { access: string | undefined; limited: boolean } {
  const read = () =>
    (getCachedInstance()?.configuration as
      | { timelinesAccess?: { liveFeeds?: { remote?: string } } }
      | undefined)?.timelinesAccess?.liveFeeds?.remote
  const [access, setAccess] = useState(() => (getCachedInstance() ? read() ?? 'public' : undefined))
  const [limited, setLimited] = useState(() => limitedFederation())
  useEffect(() => {
    if (access !== undefined) return
    let cancelled = false
    getInstance()
      .then((instance) => {
        if (cancelled) return
        setAccess(read() ?? 'public')
        setLimited(limitedFederation(instance))
      })
      .catch(() => !cancelled && setAccess('public'))
    return () => {
      cancelled = true
    }
  }, [access])
  return { access, limited }
}

// `/local` and `/public` are the same page over two feeds, chosen by the path.
// `local` is also accepted as a prop, because "/" renders this page for a
// signed-out visitor and there is no path to read it from there.
export default function PublicTimeline({ local }: { local?: boolean } = {}) {
  const pathname = useLocation().pathname
  const isLocal = local ?? pathname === '/local'
  const token = getToken()
  const visitorOnFederated = !isLocal && !token
  const { access: remoteAccess, limited } = useRemoteFeed()

  // A visitor may read the federated timeline only when it is `public`
  // (eunha's default is `authenticated`); otherwise "/" is their front door.
  if (visitorOnFederated && remoteAccess !== undefined && remoteAccess !== 'public') {
    return <Navigate to="/" replace />
  }
  // In limited federation mode nobody is offered the federated feed, so a
  // link to it, an old bookmark say, goes home rather than to a feed the
  // navigation no longer has (`federated-row-hidden-in-limited-federation`).
  if (!isLocal && limited) {
    return <Navigate to="/" replace />
  }

  return (
    <>
      <div className="page-frame">
        <TopBar />
        <PageHeader title={isLocal ? t({ id: 'mastodon.admin.accounts.location.local', defaultMessage: 'Local' }) : t({ id: 'eunha.public_timeline.federated', defaultMessage: 'Federated' })} />
        <div className="space-y-2">
          {/* Until the instance says whether the feed is offered, the
              federated feed is not asked for. */}
          {!isLocal && remoteAccess === undefined ? (
            <FeedSkeleton />
          ) : (
            <StatusFeed kind={isLocal ? 'local' : 'public'} token={token} />
          )}
        </div>
      </div>
    </>
  )
}
