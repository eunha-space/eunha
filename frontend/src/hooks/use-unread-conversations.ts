import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'

import { CONVERSATIONS_CHANGED, getUnreadChatCount } from '../api.ts'
import { pollWhileVisible } from '../lib/poll.ts'
import { sharedRequest } from '../lib/shared-request.ts'

const POLL_MS = 60_000
let cachedCount: { token: string; count: number } | null = null
// The desktop rail and the mobile drawer both ask; see lib/shared-request.ts.
const countRequest = sharedRequest<number>(10_000, 'unread-chats')

/**
 * How many direct-message chats are unread, for the badge on
 * Messages. The notifications leave direct messages out
 * (`exclude_visibilities[]=direct`), so this is where a new one shows.
 * Asked again on navigation and on a slow timer, and at once when a message
 * arrives (`MessagesStream`) or a chat is read.
 */
export function useUnreadConversations(token: string | null): number {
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
    let sequence = 0
    const load = (fresh = false) => {
      const request = ++sequence
      return countRequest
        .get(token, () => getUnreadChatCount(token), fresh)
        .then((count) => {
          if (cancelled || request !== sequence) return
          cachedCount = { token, count }
          setSnapshot(cachedCount)
        })
        .catch(() => {})
    }
    void load()
    const stopPolling = pollWhileVisible(() => void load(), POLL_MS)
    const changed = () => void load(true)
    window.addEventListener(CONVERSATIONS_CHANGED, changed)
    return () => {
      cancelled = true
      stopPolling()
      window.removeEventListener(CONVERSATIONS_CHANGED, changed)
    }
  }, [token, pathname])

  return token && snapshot?.token === token ? snapshot.count : 0
}
