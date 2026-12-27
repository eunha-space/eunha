// What an app that shows the web client in a web view of its own, as the
// account it is signed in to, can say to it
// (docs/operating/app-web-views.md):
//
//  -  `window.eunhaHost`, set before the page's own scripts run;
//  -  the window event `eunha:open`, to go to a page of the web client without
//     loading it anew, as for a notification tapped in the app;
//  -  the window event `eunha:compose`, to start a post (compose-modal.tsx).
//
// And `eunhaHost.onState` is what the web client tells the app
// (host-state.tsx).
import { matchRoutes, type RouteObject } from 'react-router-dom'

import { getToken } from '../auth.ts'
import { closeOverlays } from '@/hooks/use-back-dismiss.ts'
import { refreshPage } from '@/lib/refresh.ts'

/** What an app that draws the navigation has to know of the page to draw it. */
export type HostState = {
  /** The page's path. */
  path: string
  /** Something fills the screen over the page: the composer, a picture. The
      app's own bars get out of its way. */
  overlay: boolean
  /** The drawer is open at the side of the page. The app's bar stays, so that
      nothing moves as the drawer slides. */
  drawer: boolean
  unreadNotifications: number
  unreadMessages: number
}

declare global {
  interface Window {
    eunhaHost?: {
      managesAccounts?: boolean
      drawsNavigation?: boolean
      onState?: (state: HostState) => void
    }
  }
}

/** The app signs in and switches accounts, so the web client adds none. */
export const hostManagesAccounts = () => window.eunhaHost?.managesAccounts === true

/** The app has tabs and a New post button of its own, so a phone's page has
    neither, and the drawer holds the places its tabs were. */
export const hostDrawsNavigation = () => window.eunhaHost?.drawsNavigation === true

// For styles.css: the page keeps clear of the app's bar.
if (hostDrawsNavigation()) document.documentElement.dataset.hostNavigation = ''

/** The path of `address` where it is a page of the web client's own, or null. */
function clientPath(address: string, routes: RouteObject[]): string | null {
  let url: URL
  try {
    url = new URL(address, window.location.href)
  } catch {
    return null
  }
  if (url.origin !== window.location.origin) return null
  const path = matchRoutes(routes, url)?.at(-1)?.route.path
  // Any path at all matches the last route, and any of one or two segments a
  // profile's or a post's: the server's own pages have such paths too.
  if (!path || path === '*' || (path.startsWith('/:acct') && !url.pathname.startsWith('/@'))) return null
  return url.pathname + url.search + url.hash
}

/**
 * Answers `eunha:open`, whose `detail` is the page's address, by taking it
 * (`preventDefault`) where the web client can go there as it is. Otherwise,
 * signed out or for a page of the server's, the app is to load it.
 */
export function openForHost(routes: RouteObject[], navigate: (path: string) => void) {
  window.addEventListener('eunha:open', (event) => {
    const address = (event as CustomEvent<unknown>).detail
    const path = typeof address === 'string' && getToken() ? clientPath(address, routes) : null
    if (path === null) return
    event.preventDefault()
    // None is left over the page gone to.
    closeOverlays(() => {
      const { pathname, search, hash } = window.location
      // There already, it is asked for to see what is new.
      if (path === pathname + search + hash) refreshPage()
      else navigate(path)
    })
  })
}
