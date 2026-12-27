import { useEffect, useRef } from 'react'

import { FOLLOW_REQUESTS_CHANGED, getCurrentAccount } from '../api.ts'
import { pollWhileVisible } from '../lib/poll.ts'

const POLL_MS = 60_000

/**
 * Keeps the number of follow requests waiting up to date while the member
 * looks at their own profile, which learned it when it opened. Asked again at
 * once when a request arrives (`NotificationsStream`) or is answered, and on a
 * slow timer, as nothing announces one withdrawn or answered elsewhere.
 * No token, no asking.
 */
export function useFollowRequestCount(
  token: string | null,
  onCount: (count: number) => void,
): void {
  // The latest callback, so that a parent passing a new one on each render
  // does not restart the timer.
  const onCountRef = useRef(onCount)
  useEffect(() => {
    onCountRef.current = onCount
  })

  useEffect(() => {
    if (!token) return
    let cancelled = false
    let sequence = 0
    const load = () => {
      const current = ++sequence
      getCurrentAccount(token)
        .then((me) => {
          if (!cancelled && current === sequence) onCountRef.current(me.source?.followRequestsCount ?? 0)
        })
        .catch(() => {})
    }
    const stopPolling = pollWhileVisible(load, POLL_MS)
    window.addEventListener(FOLLOW_REQUESTS_CHANGED, load)
    return () => {
      cancelled = true
      stopPolling()
      window.removeEventListener(FOLLOW_REQUESTS_CHANGED, load)
    }
  }, [token])
}
