import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'

import { hasScheduledStatuses, SCHEDULED_CHANGED } from '../api.ts'
import { pollWhileVisible } from '../lib/poll.ts'
import { sharedRequest } from '../lib/shared-request.ts'

const POLL_MS = 60_000
let cached: { token: string; has: boolean } | null = null
// The desktop rail and the mobile drawer both ask; see lib/shared-request.ts.
const request = sharedRequest<boolean>(30_000, 'scheduled')

/**
 * Whether the member has a post waiting to be published, so the rail shows
 * Scheduled posts only then. Asked again on navigation, on a slow timer (a
 * scheduled post publishes itself), and at once when one is scheduled or
 * cancelled.
 */
export function useHasScheduled(token: string | null): boolean {
  const pathname = useLocation().pathname
  const [snapshot, setSnapshot] = useState(() => (cached?.token === token ? cached : null))

  useEffect(() => {
    if (!token) {
      cached = null
      setSnapshot(null)
      return
    }
    let cancelled = false
    let sequence = 0
    const load = (fresh = false) => {
      const current = ++sequence
      return request
        .get(token, () => hasScheduledStatuses(token), fresh)
        .then((has) => {
          if (cancelled || current !== sequence) return
          cached = { token, has }
          setSnapshot(cached)
        })
        .catch(() => {})
    }
    void load()
    const stopPolling = pollWhileVisible(() => void load(true), POLL_MS)
    const changed = () => void load(true)
    window.addEventListener(SCHEDULED_CHANGED, changed)
    return () => {
      cancelled = true
      stopPolling()
      window.removeEventListener(SCHEDULED_CHANGED, changed)
    }
  }, [token, pathname])

  return !!token && snapshot?.token === token && snapshot.has
}
