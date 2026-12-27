import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

import { getToken } from '../auth.ts'
import { useOverlayOpen } from '@/hooks/use-back-dismiss.ts'
import { useUnreadConversations } from '@/hooks/use-unread-conversations.ts'
import { useUnreadNotifications } from '@/hooks/use-unread-notifications.ts'

/** Tells an app that draws the navigation, whenever it changes, what it needs
    to draw it (lib/host.ts). */
export function HostState() {
  return window.eunhaHost?.onState ? <Teller /> : null
}

function Teller() {
  const token = getToken()
  const path = useLocation().pathname
  const overlay = useOverlayOpen('screen')
  const drawer = useOverlayOpen('drawer')
  const unreadNotifications = useUnreadNotifications(token)
  const unreadMessages = useUnreadConversations(token)
  useEffect(() => {
    window.eunhaHost?.onState?.({ path, overlay, drawer, unreadNotifications, unreadMessages })
  }, [path, overlay, drawer, unreadNotifications, unreadMessages])
  return null
}
