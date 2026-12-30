import { useEffect, useState } from 'react'

import { restClient } from '../masto.ts'

// Shown at once on coming back to the page.
let last: { token: string; count: number } | null = null

/** How many people have notifications held as requests, as the notification
 *  policy counts them. Asked each time what shows it is opened, which is after
 *  any are answered. */
export function usePendingRequestCount(token: string | null): number {
  const [snapshot, setSnapshot] = useState(last)
  useEffect(() => {
    if (!token) return
    let cancelled = false
    restClient(token).v2.notifications.policy.fetch()
      .then(({ summary }) => {
        if (cancelled) return
        last = { token, count: Number(summary?.pendingRequestsCount ?? 0) }
        setSnapshot(last)
      })
      // The button is there without it.
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [token])
  return snapshot?.token === token ? snapshot!.count : 0
}
