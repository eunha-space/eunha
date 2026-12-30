import { useEffect, useState } from 'react'

import { getLoadedInstance, getInstance, limitedFederation } from '../api.ts'
import { getToken } from '../auth.ts'

/**
 * What decides who may read the federated feed, from the instance:
 * `remote_live_feed_access`, `undefined` until the instance has loaded, and
 * whether it runs in limited federation mode. A failed load answers `public`
 * and not limited, leaving the server to refuse the feed itself.
 */
function useRemoteFeed(): { access: string | undefined; limited: boolean } {
  const read = () =>
    (getLoadedInstance()?.configuration as
      | { timelinesAccess?: { liveFeeds?: { remote?: string } } }
      | undefined)?.timelinesAccess?.liveFeeds?.remote
  const [access, setAccess] = useState(() => (getLoadedInstance() ? read() ?? 'public' : undefined))
  const [limited, setLimited] = useState(() => limitedFederation(getLoadedInstance()))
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

/**
 * Whether the page at `/public` may show the federated feed: `away`, it goes
 * home instead; `wait`, the instance has not said yet; or `open`.
 */
export function useFederatedFeed(): 'away' | 'wait' | 'open' {
  const { access, limited } = useRemoteFeed()
  // A visitor may read the federated timeline only when it is `public`
  // (eunha's default is `authenticated`); otherwise "/" is their front door.
  if (!getToken() && access !== undefined && access !== 'public') return 'away'
  // In limited federation mode nobody is offered the federated feed, so a
  // link to it, an old bookmark say, goes home rather than to a feed the
  // navigation no longer has (`federated-row-hidden-in-limited-federation`).
  if (limited) return 'away'
  return access === undefined ? 'wait' : 'open'
}
