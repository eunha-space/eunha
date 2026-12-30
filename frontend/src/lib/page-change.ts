// On a phone, how one page takes the place of another, as in an app: a page
// opened comes in from the right and going back sends it out there again, and
// a profile opened by its picture grows out of that picture, and goes back
// into it. The browser draws it (`document.startViewTransition`), by the rules
// in styles.css under "Page changes"; one that cannot just changes the page.
import type { createBrowserRouter } from 'react-router-dom'

import { pageNumber } from '@/hooks/use-back-dismiss.ts'
import { hostDrawsNavigation, isPlace, isTurningTab } from '@/lib/host.ts'
import { motionReduced } from '@/lib/motion.ts'
import { forgetPagesFrom, keepPage } from '@/lib/page-before.ts'

type Router = ReturnType<typeof createBrowserRouter>
type Draw = Parameters<Router['subscribe']>[0]
type State = Parameters<Draw>[0]
type Path = State['location']
type Kind = 'forward' | 'back' | 'picture'

// Longer than this for the next page to be drawn, whose code may be yet to
// come, and it changes without: the screen is still meanwhile.
const PATIENCE = 500
const PICTURE = 'profile-picture'

/** Which page of the visit's history this is. */
export const place = pageNumber

// The browser may have drawn this one itself, under a finger from the side. Or
// an app's tab was turned to (`isTurningTab`), which slides nothing in.
let drawnAlready = false
// Or this page did, under a finger (`useBackSwipe`): said before the browser
// goes back, whose `popstate` knows nothing of it.
let byFinger = false
window.addEventListener('popstate', (event) => {
  drawnAlready = byFinger || event.hasUAVisualTransition === true || isTurningTab()
  byFinger = false
})

/** The page gone back to next is where it should be: a finger brought it. */
export const comesByFinger = () => {
  byFinger = true
}

let tap: { target: Element; x: number; y: number; at: number } | null = null
window.addEventListener('click', (event) => {
  tap = event.target instanceof Element
    ? { target: event.target, x: event.clientX, y: event.clientY, at: event.timeStamp }
    : null
}, { capture: true })
const lastTap = () => (tap && performance.now() - tap.at < 1000 ? tap : null)

const AVATAR = '[data-slot="avatar"]'
const isOnScreen = (element: Element) => {
  const { top, bottom, left, right, width } = element.getBoundingClientRect()
  return width > 0 && bottom > 0 && top < window.innerHeight && right > 0 && left < window.innerWidth
}
/** Whose picture it is, as far as can be seen. */
const faceOf = (avatar: Element) => avatar.querySelector('img')?.src ?? avatar.textContent
const middleOf = (element: Element) => {
  const { left, top, width, height } = element.getBoundingClientRect()
  return [left + width / 2, top + height / 2] as const
}

/** The picture tapped: a row's link may lie over it rather than hold it. */
function tappedPicture(): HTMLElement | null {
  const it = lastTap()
  if (!it) return null
  const under = document.elementsFromPoint(it.x, it.y).find((element) => element.closest(AVATAR))
  const avatar = under?.closest<HTMLElement>(AVATAR) ?? it.target.closest('a')?.querySelector<HTMLElement>(AVATAR)
  return avatar && isOnScreen(avatar) ? avatar : null
}

const profilePicture = () => {
  const avatar = document.querySelector<HTMLElement>('[data-profile-picture]')
  return avatar && isOnScreen(avatar) ? avatar : null
}

/** Whose profile the page at `pathname` is, on any of its tabs. */
const profileAt = (pathname: string) =>
  /^\/(@[^/]+)(?:\/(?:with_replies|media|featured))?\/?$/.exec(pathname)?.[1] ?? null

// Which picture on a page, by its history entry, a profile was opened from.
type Origin = { profile: string; face: string | null; x: number; y: number }
const origins = new Map<string, Origin>()

/** That picture on the page come back to, which is scrolled to where it was. */
function pictureAt({ face, x, y }: Origin): HTMLElement | null {
  let nearest: HTMLElement | null = null
  let least = 100
  for (const avatar of document.querySelectorAll<HTMLElement>(AVATAR)) {
    if (faceOf(avatar) !== face || !isOnScreen(avatar)) continue
    const [atX, atY] = middleOf(avatar)
    const distance = Math.hypot(atX - x, atY - y)
    if (distance < least) [nearest, least] = [avatar, distance]
  }
  return nearest
}

// The pages of the tab bar, with those within them: from one to another
// nothing slides, as in any app. A group of notifications is opened from one.
const isTab = (pathname: string) => isPlace(pathname) || /^\/(explore|notifications)\/(?!groups\/)/.test(pathname)

function kindOf(from: Path, to: Path, action: State['historyAction'], ahead: boolean): Kind | null {
  if (action === 'REPLACE' || from.pathname === to.pathname) return null
  if (action === 'PUSH') return isTab(to.pathname) || lastTap()?.target.closest('.tab-bar') ? null : 'forward'
  if (isTab(from.pathname) && isTab(to.pathname)) return null
  return ahead ? 'forward' : 'back'
}

let drawn: (() => void) | null = null
/** The page gone to is in place, scrolled to where it opens. */
export const pageDrawn = () => drawn?.()

/** Has `router` change pages this way. Before anything is drawn. */
export function animatePageChanges(router: Router) {
  const subscribe = router.subscribe.bind(router)
  let from = router.state.location
  let at = place()
  // The change under way: until it has drawn, what it is to draw.
  let now: { cut: () => void; toDraw: Parameters<Draw> | null } | null = null

  router.subscribe = (draw) => subscribe((state, options) => {
    const to = state.location
    if (to === from) {
      if (now?.toDraw) now.toDraw = [state, options]
      else draw(state, options)
      return
    }
    const [was, before, still] = [at, from, drawnAlready]
    from = to
    at = place()
    drawnAlready = false
    now?.cut()

    const isPhone = window.matchMedia('(max-width: 767px)').matches
    // For a finger to go back to: only an app leaves that to the page.
    if (isPhone && hostDrawsNavigation() && at > was) keepPage(at - 1)
    forgetPagesFrom(Math.max(at, 0))
    let kind = kindOf(before, to, state.historyAction, at > was)
    if (!kind || still || !isPhone || motionReduced() || typeof document.startViewTransition !== 'function') {
      return draw(state, options)
    }

    let named: HTMLElement | null = null
    const name = (element: HTMLElement | null) => {
      named?.style.removeProperty('view-transition-name')
      named = element
      named?.style.setProperty('view-transition-name', PICTURE)
    }
    const origin = origins.get(to.key)
    const isReturn = kind === 'back' && !!origin && origin.profile === profileAt(before.pathname)
    if (isReturn) name(profilePicture())
    else if (state.historyAction === 'PUSH' && profileAt(to.pathname)) {
      const picture = tappedPicture()
      name(picture)
      if (picture) {
        const [x, y] = middleOf(picture)
        origins.set(before.key, { profile: profileAt(to.pathname)!, face: faceOf(picture), x, y })
      }
    }
    if (named) kind = 'picture'

    document.documentElement.dataset.pageChange = kind
    let arrive = () => {}
    const arrived = new Promise<void>((resolve) => { arrive = resolve })
    const change: NonNullable<typeof now> = {
      toDraw: [state, options],
      cut: () => {
        change.toDraw = null
        arrive()
        transition.skipTransition()
      },
    }
    now = change
    const transition = document.startViewTransition(async () => {
      const args = change.toDraw
      // Another page is wanted by now, and has been drawn.
      if (!args) return
      name(null)
      change.toDraw = null
      drawn = () => {
        drawn = null
        if (kind === 'picture') name(isReturn ? pictureAt(origin) : profilePicture())
        arrive()
      }
      const timer = window.setTimeout(() => change.cut(), PATIENCE)
      draw(...args)
      await arrived
      window.clearTimeout(timer)
    })
    // Cut short, it says so by failing.
    for (const step of [transition.ready, transition.updateCallbackDone]) step.catch(() => {})
    void transition.finished.catch(() => {}).then(() => {
      name(null)
      if (now !== change) return
      now = null
      drawn = null
      delete document.documentElement.dataset.pageChange
    })
  })
}
