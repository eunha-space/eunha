import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'

import { getNotificationsUnreadCount, NOTIFICATIONS_CHANGED } from '../api.ts'
import { pollWhileVisible } from '../lib/poll.ts'
import { sharedRequest } from '../lib/shared-request.ts'

const POLL_MS = 60_000
let cachedCount: { token: string; count: number } | null = null
// The desktop rail and the mobile drawer both ask, on every navigation; they
// share one request (lib/shared-request.ts), and a count a few seconds old
// is still the count.
const countRequest = sharedRequest<number>(10_000, 'unread-notifications')

/**
 * How many notifications have arrived since the reader last marked the
 * timeline, for the badge in the nav.
 *
 * The count is derived from the notifications marker, which the notifications
 * page moves when it loads — so this asks again on every navigation, as well
 * as on a slow timer, though an answer a few seconds old stands in. Reading the page is what clears the badge, and a reader who
 * has just done that should not have to wait out the interval to see it go.
 * It also asks at once on `NOTIFICATIONS_CHANGED`: a notification arriving on
 * the user stream, or the marker moving.
 */
export function useUnreadNotifications(token: string | null): number {
  const pathname = useLocation().pathname
  const [snapshot, setSnapshot] = useState(() =>
    cachedCount?.token === token ? cachedCount : null,
  )

  useEffect(() => {
    if (!token) {
      cachedCount = null
      setSnapshot(null)
      return
    }
    let cancelled = false
    // The marker is moved by the notifications page after it renders, so a
    // read taken the instant we land there would still see the old one.
    const onNotifications = pathname === '/notifications'
    const delay = onNotifications ? 1_200 : 0
    let sequence = 0
    // There, the count is about to drop: ask the server, not the last answer.
    const load = (fresh = false) => {
      const request = ++sequence
      return countRequest
        .get(token, () => getNotificationsUnreadCount(token), fresh)
        .then((count) => {
          if (cancelled || request !== sequence) return
          cachedCount = { token, count }
          setSnapshot(cachedCount)
        })
        .catch(() => {})
    }

    const first = window.setTimeout(() => void load(onNotifications), delay)
    const stopPolling = pollWhileVisible(() => void load(), POLL_MS)
    // A notification streamed in, or the marker moved: ask the server now
    // rather than at the next tick, so the badge moves with the page.
    const changed = () => void load(true)
    window.addEventListener(NOTIFICATIONS_CHANGED, changed)
    return () => {
      cancelled = true
      window.clearTimeout(first)
      stopPolling()
      window.removeEventListener(NOTIFICATIONS_CHANGED, changed)
    }
  }, [token, pathname])

  return token && snapshot?.token === token ? snapshot.count : 0
}
