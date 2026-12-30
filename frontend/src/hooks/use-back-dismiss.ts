import { useEffect, useId, useRef, useSyncExternalStore } from 'react'
import type { createBrowserRouter } from 'react-router-dom'
import { isLanguageRemount } from '@/lib/language-remount.ts'

/** What an overlay covers: the whole screen, or, as the phone's drawer, only the
    side of it. A window, or a question, lies in the middle of what is there; a
    form is a window that covers the whole of a phone's screen. */
export type OverlayKind = 'screen' | 'drawer' | 'window' | 'form' | 'menu'

// `idx` is React Router's number for an entry. An overlay's has the next one,
// as it is one more to go back over: a link's page that takes its place is
// then after the page under it, not in place of that. `eunhaPage` is that
// page's own.
// `eunhaOverlays` are all that are open there, the last on top: a question
// may be asked over a window.
type OverlayState = { eunhaOverlay?: string; eunhaOverlays?: string[]; eunhaPage?: number; idx?: number } | null

const overlaysHere = () => (window.history.state as OverlayState)?.eunhaOverlays ?? []

/** The number in the history of the page on screen, whatever is open over it. */
export function pageNumber(): number {
  const state = window.history.state as OverlayState
  return state?.eunhaPage ?? state?.idx ?? 0
}

// The entry of an overlay unmounted, still open, by a change of language,
// for the same overlay to take over when it comes back open.
let carried: string | null = null

// The overlays open now, for `useOverlayOpen`, and which of them is the drawer.
const opened = new Map<string, OverlayKind>()
const listeners = new Set<() => void>()
const mark = (id: string, open: boolean, kind: OverlayKind = 'screen') => {
  if (open) opened.set(id, kind)
  else {
    opened.delete(id)
    // What it asked was answered: what closes with that has by then.
    if (held) window.setTimeout(answered)
  }
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// The overlays closed whose entries are yet to be taken off. Those closed at
// once, as a question and the window it was asked over, go in one step: the
// history's place changes only later, so a second step would be from the first.
const closed = new Set<string>()
// Whether all are being closed, for `closeOverlays`.
let closingAll = false
// The window that has stayed open as they were, to ask first, and what is to
// be run if it is let go.
let kept: string | null = null
let held: (() => void) | null = null
let steppingBack = false
// The pages the router is on its way to.
let going = 0
const waiting: (() => void)[] = []
// After the router has heard of the step, as well.
const whenSteppedBack = (then: () => void) => void waiting.push(then)

function takeOff() {
  // A page on its way takes the place of what is on top, which it would not do
  // from a step back.
  if (steppingBack || going > 0) return
  const here = overlaysHere()
  let steps = 0
  while (steps < here.length && closed.has(here[here.length - 1 - steps]!)) steps++
  if (steps === 0) return
  steppingBack = true
  const done = () => {
    window.clearTimeout(timer)
    window.removeEventListener('popstate', done, { capture: true })
    steppingBack = false
    for (const id of here.slice(-steps)) closed.delete(id)
    takeOff()
    if (!steppingBack) for (const then of waiting.splice(0)) window.setTimeout(then)
  }
  // Something gone to meanwhile may have called it off.
  const timer = window.setTimeout(done, 500)
  window.addEventListener('popstate', done, { capture: true })
  window.history.go(-steps)
}

/** Whether an overlay of this kind is open over the page. */
export const useOverlayOpen = (kind: OverlayKind) =>
  useSyncExternalStore(subscribe, () => [...opened.values()].includes(kind))

/**
 * Lets the browser's back gesture close an overlay — the phone's drawer, the
 * new-post window, the image viewer, a question — rather than leave the page
 * under it, as a phone's own apps do. While `open`, an entry for the overlay
 * sits on top of the page's in the history, at the same address; going back
 * pops it, and `close` runs, which gives false where the overlay stays open,
 * as to ask first. Closed any other way, the overlay takes its entry back off,
 * unless something has already been navigated to over it.
 *
 * A link inside the overlay should go with `replace` while `isOverlayEntry()`
 * says the overlay's entry is the current one, so that going back from where
 * it leads skips the entry and lands on the page the overlay was opened on.
 */
export function useBackDismiss(open: boolean, close: () => void | false, kind: OverlayKind = 'screen'): void {
  const id = useId()
  const closeRef = useRef(close)
  closeRef.current = close

  useEffect(() => {
    if (!open) return
    const enter = () => {
      const under = window.history.state as OverlayState
      const others = overlaysHere()
      closed.delete(id)
      if (carried && under?.eunhaOverlay === carried) {
        window.history.replaceState({ ...under, eunhaOverlay: id, eunhaOverlays: [...others.slice(0, -1), id] }, '')
      } else if (others.at(-1) !== id) {
        // Unless it was closed just now, and its entry is still there.
        window.history.pushState({ ...under, eunhaOverlay: id, eunhaOverlays: [...others, id], eunhaPage: pageNumber(), idx: (under?.idx ?? 0) + 1 }, '')
      }
      carried = null
      window.addEventListener('popstate', onPop)
    }
    const onPop = () => {
      if (overlaysHere().includes(id)) return
      // Still open, it is there to go back over again. Before what it asks,
      // whose entry goes on top of its own.
      if (closeRef.current() !== false) {
        // One closed as this one opened over it, as a menu is by what is taken
        // from it, still has its entry under this one's.
        queueMicrotask(takeOff)
        return
      }
      if (!closingAll) enter()
      // A window is the page's, and would be gone with it.
      else if (kind === 'window' || kind === 'form') {
        kept = id
        enter()
      }
    }
    // One just closed is to take its own entry off first, not this one's.
    if (steppingBack) window.addEventListener('popstate', enter, { once: true })
    else enter()
    mark(id, true, kind)
    return () => {
      mark(id, false)
      window.removeEventListener('popstate', enter)
      window.removeEventListener('popstate', onPop)
      if (!overlaysHere().includes(id)) return
      if (isLanguageRemount()) {
        carried = id
        return
      }
      closed.add(id)
      queueMicrotask(takeOff)
    }
  }, [open, id, kind])
}

/** Whether the current history entry is an overlay's (`useBackDismiss`). */
export function isOverlayEntry(): boolean {
  return !!(window.history.state as OverlayState)?.eunhaOverlay
}

/**
 * Runs `then` once the overlay being closed has taken its entry back off the
 * history, which happens a moment later. What `then` opens may have an entry of
 * its own, which would otherwise be the one taken off.
 */
export function afterOverlay(then: () => void): void {
  if (isOverlayEntry()) window.addEventListener('popstate', () => then(), { once: true })
  else then()
}

/**
 * Has the router go to a page as if no window or question were open or closing:
 * one still open as it leads elsewhere gives its entry to the page, rather than
 * stay in the history under it with nothing to show; and while the entries of
 * what was closed are being taken off, the page waits, or it would be the one
 * gone back from.
 */
export function navigateOverOverlays(router: ReturnType<typeof createBrowserRouter>): void {
  const go = router.navigate.bind(router) as (...args: unknown[]) => Promise<void>
  const navigate = (to: unknown, options?: { replace?: boolean }): Promise<void> => {
    if (steppingBack) {
      return new Promise((resolve) => {
        whenSteppedBack(() => resolve(navigate(to, options)))
      })
    }
    if (typeof to === 'number') return go(to)
    const over = opened.get(overlaysHere().at(-1) ?? '')
    going++
    return go(to, over === 'window' || over === 'form' || over === 'menu' ? { ...options, replace: true } : options).finally(() => {
      going--
      takeOff()
    })
  }
  router.navigate = navigate as typeof router.navigate
}

/**
 * Closes what is open over the page, one after another, as Back closes it, and
 * then runs `then`. What the composer asks as it is closed stays, over whatever
 * `then` goes to; but a window that asks first is part of the page, so `then`
 * waits for the answer, and is dropped if the window is kept. `onAsked` is run
 * as it asks.
 */
export function closeOverlays(then: () => void, onAsked?: () => void, open = overlaysHere()): void {
  if (steppingBack) {
    whenSteppedBack(() => closeOverlays(then, onAsked, open))
    return
  }
  const top = overlaysHere().at(-1)
  closingAll = top !== undefined && open.includes(top)
  if (!closingAll) {
    then()
    return
  }
  kept = null
  held = null
  window.addEventListener('popstate', () => window.setTimeout(() => {
    if (kept === null) {
      closeOverlays(then, onAsked, open)
      return
    }
    closingAll = false
    held = then
    onAsked?.()
  }), { once: true })
  window.history.back()
}

function answered() {
  const then = held
  if (!then) return
  held = null
  if (!opened.has(kept ?? '')) closeOverlays(then)
}
