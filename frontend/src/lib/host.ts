// What an app that shows the web client in a web view of its own, as the
// account it is signed in to, can say to it
// (docs/operating/app-web-views.md):
//
//  -  `window.eunhaHost`, set before the page's own scripts run;
//  -  the window event `eunha:open`, to go to a page of the web client without
//     loading it anew, as for a notification tapped in the app;
//  -  the window event `eunha:compose`, to start a post, a message on Messages, or a
//     mention on a profile (compose-modal.tsx);
//  -  the window event `eunha:sidebar`, as the app's sidebar opens or closes;
//  -  the window event `eunha:accounts`, as its other accounts change
//     (host-accounts.ts).
//
// And `eunhaHost.onState` is what the web client tells the app
// (host-state.tsx), and `eunhaHost.onHaptic` asks it for a tap under the
// finger (haptics.ts).
import { matchRoutes, type createBrowserRouter, type RouteObject } from 'react-router-dom'

import { getToken } from '../auth.ts'
import type { HostAccount } from '@/lib/host-accounts.ts'
import { closeOverlays, isOverlayEntry, pageNumber } from '@/hooks/use-back-dismiss.ts'
import { isHomeTimeline, refreshPage } from '@/lib/refresh.ts'
import { positionOf, savePositionOnScreen } from '@/lib/resume.ts'
import type { Composes } from '@/lib/shown-profile.ts'
import { scrollToTop } from '@/lib/scroll-to-top.ts'

/** What an app that draws the navigation has to know of the page to draw it. */
export type HostState = {
  /** The page's path. */
  path: string
  /** What the app's button to write starts here (`eunha:compose` without words). */
  composes: Composes
  /** Something fills the screen over the page: the composer, a picture. The
      app's own bars get out of its way. */
  overlay: boolean
  /** The drawer is open at the side of the page. The app's bar stays, so that
      nothing moves as the drawer slides. */
  drawer: boolean
  /** A finger from the screen's left side is the page's, to go back with: the
      app holds the web view's own swipe back meanwhile. */
  swipesBack: boolean
  /** Something is open over the page, a question too, or it was gone to from
      another: Back is the page's, with `history.back()`. The web view does not
      know, as it skips what was gone to before the page was touched. */
  goesBack: boolean
  unreadNotifications: number
  unreadMessages: number
}

declare global {
  interface Window {
    eunhaHost?: {
      managesAccounts?: boolean
      /** Its other accounts, as the page starts. */
      accounts?: HostAccount[]
      /** One of them was chosen, by its `id`. */
      onSwitchAccount?: (id: string) => void
      onAddAccount?: () => void
      /** The app is to show its own list of accounts. */
      onChooseAccount?: () => void
      drawsNavigation?: boolean
      drawsSidebar?: boolean
      sidebarOpen?: boolean
      leavesBackSwipe?: boolean
      onState?: (state: HostState) => void
      onHaptic?: () => void
    }
  }
}

/** The app signs in, switches accounts and signs out, so the web client does none of it. */
export const hostManagesAccounts = () => window.eunhaHost?.managesAccounts === true

/** The app has tabs and a New post button of its own, so a phone's page has
    neither, and the drawer holds the places its tabs were. */
export const hostDrawsNavigation = () => window.eunhaHost?.drawsNavigation === true

/** It holds the web view's own swipe back while the page says that it goes back
    itself (`HostState.swipesBack`), from the side of the screen too. */
export const hostLeavesBackSwipe = () => hostDrawsNavigation() && window.eunhaHost?.leavesBackSwipe === true

/** It draws the navigation beside a wide page too, in a sidebar of its own, so
    there the page is as a phone's: a column with the header and its drawer,
    and no rail. */
export const hostDrawsSidebar = () => hostDrawsNavigation() && window.eunhaHost?.drawsSidebar === true

/** That sidebar is open beside the page now, with all the drawer would have. */
export const hostSidebarOpen = () => document.documentElement.dataset.hostSidebar === 'open'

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
const pagesBefore = pageNumber
/** Nothing in the web client comes before this page. */
export const isFirstPage = () => pagesBefore() === 0

/** Which of the app's tabs the page at `pathname` is in; null for one that is
    anywhere's, such as a post, which is in the tab it was opened from. */
function tabOf(pathname: string): string | null {
  const first = pathname.split('/')[1]
  if (first === '' || first === 'local' || first === 'public') return '/'
  if (first === 'explore' || first === 'search') return '/explore'
  return first === 'notifications' || first === 'messages' ? `/${first}` : null
}
/** The tab the last of `pages` is in. An app starts out at home, whatever page
    it opens first. */
const tabOfLast = (pages: Entry[]) => pages.map((page) => tabOf(pathOf(page))).filter((tab) => tab !== null).at(-1) ?? '/'
/** A tab's own page, rather than one opened from it. */
const isTabPage = (pathname: string) =>
  isPlace(pathname) || /^\/(explore\/[^/]+|notifications\/(mentions|moderation))$/.test(pathname)

/**
 * At Explore already, asked for again: into its search box, or the right
 * sidebar's where that is shown, atop the page. At once, while the app's call
 * is being handled, as an iPhone raises its keyboard only for a focus given
 * then. False where there is none.
 */
function searchHere(): boolean {
  if (!isTabPage(window.location.pathname) || tabOf(window.location.pathname) !== '/explore') return false
  const box = [...document.querySelectorAll<HTMLInputElement>('form[role="search"] input')]
    .find((it) => it.checkVisibility())
  if (!box) return false
  scrollToTop(window, undefined, 0, true)
  box.focus({ preventScroll: true })
  return true
}

type Navigate = (path: string, options?: { replace: boolean }) => void

// The history's entries, by their numbers: the page of each and the state it
// has there, by which it is brought back as it was left (lib/resume.ts).
type Entry = { url: string; state: { key?: string; idx?: number } }
const entries: (Entry | undefined)[] = []
// Each tab's, as they were when it was turned from.
const tabs = new Map<string, Entry[]>()

// The last page noted.
let noted = 0

/** Notes the page just gone to: `opened`, not gone back or forward to. */
function note(opened = false) {
  const at = pagesBefore()
  // What it was opened from may have been an overlay, whose entry is between.
  if (opened) for (let between = noted + 1; between < at; between++) entries[between] = undefined
  noted = at
  const { pathname, search, hash } = window.location
  // An overlay's entry over the page is not the page's.
  const { eunhaOverlay: _, eunhaOverlays: __, eunhaPage: ___, ...state } = (window.history.state ?? {}) as { key?: string; eunhaOverlay?: string; eunhaOverlays?: string[]; eunhaPage?: number }
  entries[at] = { url: pathname + search + hash, state: { ...state, idx: at } }
}

/** The pages up to the one on screen, but for those from before the web client
    was last loaded, which it knows nothing of, and overlays' entries. */
function openPages(): Entry[] {
  const pages: Entry[] = []
  for (let at = pagesBefore(); at >= 0; at--) {
    const page = entries[at]
    if (page) pages.unshift(page)
  }
  return pages
}

const pathOf = (entry: Entry) => new URL(entry.url, window.location.origin).pathname

/** Notes the pages that make way for a tab, each for the tab it is in: a link
    may have led from one tab into another. Those before any are in none. */
function keepTabs(pages: Entry[]) {
  let kept: Entry[] | null = null
  let current: string | null = null
  for (const page of pages) {
    const tab = tabOf(pathOf(page))
    if (tab !== null && tab !== current) tabs.set((current = tab), (kept = []))
    kept?.push(page)
  }
}

let turning = false
/** The page being gone to is another tab's, brought back as it was. */
export const isTurningTab = () => turning

/**
 * At the first page: puts `pages` in place of it and all after it. The router
 * is told only of the last, as if Back had led there, so that it is as it was
 * left; the others are drawn when they are gone back to.
 */
function putBack(pages: Entry[]) {
  pages.forEach(({ url, state }, idx) => {
    const own = { ...state, idx }
    entries[idx] = { url, state: own }
    if (idx === 0) window.history.replaceState(own, '', url)
    else window.history.pushState(own, '', url)
  })
  entries.length = pages.length
  window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
}

/**
 * Goes to the app's tab whose page is at `path`: as it was left, with the
 * pages opened from it, or, where it is the one open, back to its own page.
 */
function openTab(path: string, navigate: Navigate) {
  const fresh = (url: string) => backToFirst(() => navigate(url, { replace: true }))
  // Still on the way to another tab, those on screen are noted already.
  if (!atFirst) {
    savePositionOnScreen()
    const here = openPages()
    const inTabs = here.filter((page) => tabOf(pathOf(page)) !== null)
    if (tabOfLast(here) === path) {
      if (isTabPage(window.location.pathname)) return fresh(path)
      const under = inTabs.filter((page) => isTabPage(pathOf(page))).at(-1)
      // With none under it, as for a notification's post, it comes as if it were.
      const back = under && tabOf(pathOf(under)) === path
        ? here.slice(0, here.indexOf(under) + 1)
        : [{ url: path, state: { key: Math.random().toString(36).slice(2, 10) } }]
      return backToFirst(() => putBack(back))
    }
    keepTabs(here)
  }
  const pages = tabs.get(path)
  if (!pages) return fresh(path)
  // Left at its top, it is what is new there that one comes back for.
  if (pages.length === 1 && positionOf(pages[0].state.key ?? 'default') === 0) return fresh(pages[0].url)
  backToFirst(() => {
    turning = true
    putBack(pages)
    turning = false
  })
}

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
  // From an overlay, first to the page under it.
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

// The state the app was last told.
let told: HostState | null = null
/** Tells the app the state of the page. */
export function tellHost(state: HostState) {
  told = state
  window.eunhaHost?.onState?.(state)
}

/**
 * A window asks before it closes, and the page stays meanwhile. An app marks
 * the tab pressed at once, and a page such as a profile as in the tab marked
 * last: told of the tab's own page first, it marks that one again.
 */
function stayed() {
  if (!told) return
  const state = told
  tellHost({ ...state, path: tabOfLast(openPages()) })
  tellHost(state)
}

/**
 * Answers `eunha:open`, whose `detail` is the page's address, by taking it
 * (`preventDefault`) where the web client can go there as it is. Otherwise,
 * signed out or for a page of the server's, the app is to load it.
 *
 * A page of the app's tabs takes the place of all that came before it, as one
 * tab of an app is not what another goes back to; each tab keeps its own pages
 * meanwhile (`openTab`). Any other page goes on top.
 */
export function openForHost(routes: RouteObject[], router: ReturnType<typeof createBrowserRouter>) {
  const navigate: Navigate = (path, options) => void router.navigate(path, options)
  let shown = router.state.location
  note()
  router.subscribe(({ location, historyAction }) => {
    if (location === shown) return
    shown = location
    note(historyAction === 'PUSH')
  })
  window.addEventListener('eunha:open', (event) => {
    const address = (event as CustomEvent<unknown>).detail
    const path = typeof address === 'string' && getToken() ? clientPath(address, routes) : null
    if (path === null) return
    event.preventDefault()
    const isTab = hostDrawsNavigation() && tabOf(path) === path
    // None is left over the page gone to.
    closeOverlays(() => {
      const { pathname, search, hash } = window.location
      if (atFirst) {
        // Still on the way to another tab, which this one takes the place of.
        if (isTab) openTab(path, navigate)
        else backToFirst(() => navigate(path, { replace: true }))
      }
      else if (isTab && path === '/explore' && searchHere()) return
      // There already, it is asked for to see what is new. Home is there on any
      // of its timelines: the one open is gone to the top of, not left for the first.
      else if (path === pathname + search + hash || (isTab && path === '/' && isHomeTimeline(pathname))) refreshPage()
      else if (isTab) openTab(path, navigate)
      else if (hostDrawsNavigation() && isPlace(path)) backToFirst(() => navigate(path, { replace: true }))
      else navigate(path)
    }, stayed)
  })
}
