// What an app that shows the web client in a web view of its own, as the
// account it is signed in to, can say to it
// (docs/operating/app-web-views.md):
//
//  -  `window.eunhaHost`, set before the page's own scripts run;
//  -  the window event `eunha:open`, to go to a page of the web client without
//     loading it anew, as for a notification tapped in the app;
//  -  the window event `eunha:compose`, to start a post (compose-modal.tsx);
//  -  the window event `eunha:sidebar`, as the app's sidebar opens or closes.
//
// And `eunhaHost.onState` is what the web client tells the app
// (host-state.tsx), and `eunhaHost.onHaptic` asks it for a tap under the
// finger (haptics.ts).
import { matchRoutes, type RouteObject } from 'react-router-dom'

import { getToken } from '../auth.ts'
import { closeOverlays, isOverlayEntry } from '@/hooks/use-back-dismiss.ts'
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
      drawsSidebar?: boolean
      sidebarOpen?: boolean
      onState?: (state: HostState) => void
      onHaptic?: () => void
    }
  }
}

/** The app signs in and switches accounts, so the web client adds none. */
export const hostManagesAccounts = () => window.eunhaHost?.managesAccounts === true

/** The app has tabs and a New post button of its own, so a phone's page has
    neither, and the drawer holds the places its tabs were. */
export const hostDrawsNavigation = () => window.eunhaHost?.drawsNavigation === true

/** It draws the navigation beside a wide page too, in a sidebar of its own, so
    there the page is as a phone's: a column with the header and its drawer,
    and no rail. */
export const hostDrawsSidebar = () => hostDrawsNavigation() && window.eunhaHost?.drawsSidebar === true

// For styles.css: the page keeps clear of the app's bar, and has no rail to.
if (hostDrawsNavigation()) document.documentElement.dataset.hostNavigation = ''
if (hostDrawsSidebar()) {
  // Beside the app's sidebar while that is open, the page fills what is left.
  const show = (open: boolean) => { document.documentElement.dataset.hostSidebar = open ? 'open' : '' }
  show(window.eunhaHost?.sidebarOpen === true)
  window.addEventListener('eunha:sidebar', (event) => show((event as CustomEvent<unknown>).detail === true))
}

// The pages an app's own tabs open.
const PLACES = ['/', '/local', '/public', '/explore', '/notifications', '/messages']
/** Whether the page at `pathname` is one of an app's tabs, with no page before it there. */
export const isPlace = (pathname: string) => PLACES.includes(pathname)

// How many pages of the web client come before this one: React Router numbers
// the entries it pushes.
const pagesBefore = () => (window.history.state as { idx?: number } | null)?.idx ?? 0
/** Nothing in the web client comes before this page. */
export const isFirstPage = () => pagesBefore() === 0

// What to do at the first page, while on the way back to it.
let atFirst: (() => void) | null = null

/**
 * Goes back to the first page of the visit and runs `then` there, which is to
 * put another in its place: the router is not told of the pages on the way, so
 * none is drawn. Asked again meanwhile, only the last `then` runs.
 */
function backToFirst(then: () => void) {
  const going = atFirst !== null
  atFirst = then
  if (!going) stepBack()
}

// Listening before the router does, as this module is loaded before it is made.
window.addEventListener('popstate', (event) => {
  if (!atFirst) return
  event.stopImmediatePropagation()
  stepBack()
})

function stepBack() {
  // An overlay that was navigated from may have left its entry on the way,
  // which has the number of the page under it.
  const steps = isOverlayEntry() ? 1 : pagesBefore()
  if (steps === 0) {
    const then = atFirst
    atFirst = null
    then?.()
    return
  }
  window.history.go(-steps)
}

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
 *
 * A page of the app's tabs takes the place of all that came before it, as one
 * tab of an app is not what another goes back to. Any other page goes on top.
 */
export function openForHost(routes: RouteObject[], navigate: (path: string, options?: { replace: boolean }) => void) {
  window.addEventListener('eunha:open', (event) => {
    const address = (event as CustomEvent<unknown>).detail
    const path = typeof address === 'string' && getToken() ? clientPath(address, routes) : null
    if (path === null) return
    event.preventDefault()
    // None is left over the page gone to.
    closeOverlays(() => {
      // Still on the way to another tab, which this one takes the place of.
      if (atFirst) return backToFirst(() => navigate(path, { replace: true }))
      const { pathname, search, hash } = window.location
      // There already, it is asked for to see what is new.
      if (path === pathname + search + hash) refreshPage()
      else if (hostDrawsNavigation() && isPlace(path)) backToFirst(() => navigate(path, { replace: true }))
      else navigate(path)
    })
  })
}
