import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

import { getToken } from '../auth.ts'
import { pageNumber, useOverlayOpen } from '@/hooks/use-back-dismiss.ts'
import { swipeGoesBack } from '@/hooks/use-back-swipe.ts'
import { useIsMobile } from '@/hooks/use-mobile.ts'
import { useUnreadConversations } from '@/hooks/use-unread-conversations.ts'
import { useUnreadNotifications } from '@/hooks/use-unread-notifications.ts'
import { hostLeavesBackSwipe, tellHost } from '@/lib/host.ts'
import { useSheetUp } from '@/lib/sheets.ts'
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
  const hasScreen = useOverlayOpen('screen')
  const hasForm = useOverlayOpen('form')
  // A sheet comes up from the foot, where the app's bar is.
  const overlay = useSheetUp() || hasForm || hasScreen
  const hasDrawer = useOverlayOpen('drawer')
  const hasWindow = useOverlayOpen('window')
  const menu = useOverlayOpen('menu')
  // For the app they are the same: its bar stays, and its button over the page,
  // which would cover what is in the window, goes.
  const drawer = hasDrawer || hasWindow
  // Over the page, what is open goes first, by the web view's own swipe.
  const swipesBack = useIsMobile() && hostLeavesBackSwipe() && !overlay && !drawer && !menu && swipeGoesBack()
  const goesBack = overlay || drawer || menu || pageNumber() > 0
  const unreadNotifications = useUnreadNotifications(token)
  const unreadMessages = useUnreadConversations(token)
  useEffect(() => {
    tellHost({ path, composes, overlay, drawer, swipesBack, goesBack, unreadNotifications, unreadMessages })
  }, [path, composes, overlay, drawer, swipesBack, goesBack, unreadNotifications, unreadMessages])
  return null
}
