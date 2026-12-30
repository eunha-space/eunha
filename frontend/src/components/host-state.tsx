import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

import { getToken } from '../auth.ts'
import { pageNumber, useOverlayOpen } from '@/hooks/use-back-dismiss.ts'
import { swipeGoesBack } from '@/hooks/use-back-swipe.ts'
import { useIsMobile } from '@/hooks/use-mobile.ts'
import { useUnreadConversations } from '@/hooks/use-unread-conversations.ts'
import { useUnreadNotifications } from '@/hooks/use-unread-notifications.ts'
import { hostLeavesBackSwipe } from '@/lib/host.ts'
import { useComposes } from '@/lib/shown-profile.ts'

/** Tells an app that draws the navigation, whenever it changes, what it needs
    to draw it (lib/host.ts). */
export function HostState() {
  return window.eunhaHost?.onState ? <Teller /> : null
}

function Teller() {
  const token = getToken()
  const path = useLocation().pathname
  const composes = useComposes(path)
  const overlay = useOverlayOpen('screen')
  const drawer = useOverlayOpen('drawer')
  const question = useOverlayOpen('question')
  // Over the page, what is open goes first, by the web view's own swipe.
  const swipesBack = useIsMobile() && hostLeavesBackSwipe() && !overlay && !drawer && !question && swipeGoesBack()
  const goesBack = overlay || drawer || question || pageNumber() > 0
  const unreadNotifications = useUnreadNotifications(token)
  const unreadMessages = useUnreadConversations(token)
  useEffect(() => {
    window.eunhaHost?.onState?.({ path, composes, overlay, drawer, swipesBack, goesBack, unreadNotifications, unreadMessages })
  }, [path, composes, overlay, drawer, swipesBack, goesBack, unreadNotifications, unreadMessages])
  return null
}
