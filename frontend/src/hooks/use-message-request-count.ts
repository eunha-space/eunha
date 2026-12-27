import { useEffect, useState } from 'react'

import { pollWhileVisible } from '../lib/poll.ts'
import { restClient } from '../masto.ts'

const POLL_MS = 60_000
// Shown at once on coming back to the list, which would otherwise move down
// for the row a moment later.
let last: { token: string; count: number } | null = null

/**
 * How many people have messages held as requests: those whose newest filtered
 * post is a direct message, out of the newest eighty requests. Asked again on
 * a slow timer, as nothing filtered is streamed.
 */
export function useMessageRequestCount(token: string): number {
  const [snapshot, setSnapshot] = useState(last)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const requests = await restClient(token).v1.notifications.requests.list({ limit: 80 })
        if (cancelled) return
        const count = requests.filter((r) => r.lastStatus?.visibility === 'direct').length
        last = { token, count }
        setSnapshot(last)
      } catch {
        // Asked again on the timer.
      }
    }
    void load()
    const stopPolling = pollWhileVisible(() => void load(), POLL_MS)
    return () => {
      cancelled = true
      stopPolling()
    }
  }, [token])

  return snapshot?.token === token ? snapshot.count : 0
}
