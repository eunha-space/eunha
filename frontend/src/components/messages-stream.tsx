import { useCallback } from 'react'

import { CONVERSATIONS_CHANGED, type ChatChange } from '../api.ts'
import { getToken } from '../auth.ts'
import type { mastodon } from '../masto.ts'
import { useStreamingSubscription } from '../hooks/use-streaming-subscription.ts'
import { chatChanged } from '@/lib/chat-changes.ts'
import { knowMessage } from '@/lib/open-chats.ts'

const subscribeMessages = (client: mastodon.streaming.Client) => client.direct.subscribe()

/**
 * Says when a direct message arrives, or a chat is read elsewhere, to the
 * chat that is open, the Messages list and its badge. Mounted once for the
 * whole app, as `NotificationsStream` is. Events missed while the connection
 * was down are not sent again, so once it is back everything asks anew.
 */
export function MessagesStream() {
  const token = getToken()

  // The open chat marks what it shows as read, and the badge asks again after
  // that: asking before would flash it for a message already being read.
  const tell = useCallback((conversation: ChatChange | null) => {
    if (chatChanged(conversation)) window.dispatchEvent(new Event(CONVERSATIONS_CHANGED))
  }, [])
  const onEvent = useCallback((event: mastodon.streaming.Event) => {
    if (event.event !== 'conversation') return
    const { lastStatus, accounts } = event.payload
    // Its notification may be what is pressed next.
    if (lastStatus) knowMessage(lastStatus, accounts)
    // Eunha adds whom the chat is with to Mastodon's conversation.
    tell(event.payload as ChatChange)
  }, [tell])
  const onOpen = useCallback((again: boolean) => {
    if (again) tell(null)
  }, [tell])

  useStreamingSubscription({
    enabled: !!token,
    token: token ?? undefined,
    subscribe: subscribeMessages,
    onEvent,
    onOpen,
  })
  return null
}
