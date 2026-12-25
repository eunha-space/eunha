import { useCallback, useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'

import { FOLLOW_REQUESTS_CHANGED, NOTIFICATIONS_CHANGED } from '../api.ts'
import { getToken } from '../auth.ts'
import type { mastodon } from '../masto.ts'
import { useStreamingSubscription } from '../hooks/use-streaming-subscription.ts'

const subscribeNotifications = (client: mastodon.streaming.Client) =>
  client.user.notification.subscribe()

/**
 * Keeps the unread notification badges live. Mounted once for the whole app,
 * so the connection outlives a page change, and the rail, the phone menu and
 * the phone's tab bar all hear of a notification the moment it streams in
 * rather than at the next minute's poll (`useUnreadNotifications`).
 *
 * The count itself still comes from the server, which knows where the marker
 * is: this only says when to ask. On the notifications page it says nothing,
 * because the page shows the new notification and moves the marker past it,
 * and asking before that lands would flash a badge for something already read.
 * A direct message is left out as the count leaves it out; it badges Messages.
 * A follow request also has the profile's Follow requests button ask again.
 */
export function NotificationsStream() {
  const token = getToken()
  const pathname = useLocation().pathname
  const pathnameRef = useRef(pathname)
  useEffect(() => {
    pathnameRef.current = pathname
  }, [pathname])

  const onEvent = useCallback((event: mastodon.streaming.Event) => {
    if (event.event !== 'notification') return
    if (event.payload.type === 'mention' && event.payload.status?.visibility === 'direct') return
    if (event.payload.type === 'follow_request') window.dispatchEvent(new Event(FOLLOW_REQUESTS_CHANGED))
    if (pathnameRef.current === '/notifications') return
    window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED))
  }, [])

  useStreamingSubscription({
    enabled: !!token,
    token: token ?? undefined,
    subscribe: subscribeNotifications,
    onEvent,
  })
  return null
}
