import { useEffect, useId, useRef, useSyncExternalStore } from 'react'
import { isLanguageRemount } from '@/lib/language-remount.ts'

/** What an overlay covers: the whole screen, or, as the phone's drawer, only the
    side of it. */
type OverlayKind = 'screen' | 'drawer'

// `idx` is React Router's number for an entry. An overlay's has the next one,
// as it is one more to go back over: a link's page that takes its place is
// then after the page under it, not in place of that. `eunhaPage` is that
// page's own.
type OverlayState = { eunhaOverlay?: string; eunhaPage?: number; idx?: number } | null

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
  else opened.delete(id)
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Whether an overlay of this kind is open over the page. */
export const useOverlayOpen = (kind: OverlayKind) =>
  useSyncExternalStore(subscribe, () => [...opened.values()].includes(kind))

/**
 * Lets the browser's back gesture close an overlay — the phone's drawer, the
 * new-post window, the image viewer — rather than leave the page under it,
 * as a phone's own apps do. While `open`, an entry for the overlay sits on
 * top of the page's in the history, at the same address; going back pops
 * it, and `close` runs. Closed any other way, the overlay takes its entry
 * back off, unless something has already been navigated to over it.
 *
 * A link inside the overlay should go with `replace` while `isOverlayEntry()`
 * says the overlay's entry is the current one, so that going back from where
 * it leads skips the entry and lands on the page the overlay was opened on.
 */
export function useBackDismiss(open: boolean, close: () => void, kind: OverlayKind = 'screen'): void {
  const id = useId()
  const closeRef = useRef(close)
  closeRef.current = close

  useEffect(() => {
    if (!open) return
    const under = window.history.state as OverlayState
    if (carried && under?.eunhaOverlay === carried) {
      window.history.replaceState({ ...under, eunhaOverlay: id }, '')
    } else {
      window.history.pushState({ ...under, eunhaOverlay: id, eunhaPage: pageNumber(), idx: (under?.idx ?? 0) + 1 }, '')
    }
    carried = null
    const onPop = () => {
      if ((window.history.state as OverlayState)?.eunhaOverlay !== id) closeRef.current()
    }
    window.addEventListener('popstate', onPop)
    mark(id, true, kind)
    return () => {
      mark(id, false)
      window.removeEventListener('popstate', onPop)
      if ((window.history.state as OverlayState)?.eunhaOverlay !== id) return
      if (isLanguageRemount()) carried = id
      else window.history.back()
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
 * Closes what is open over the page, one after another, as Back closes it, and
 * then runs `then`.
 */
export function closeOverlays(then: () => void): void {
  if (!isOverlayEntry()) {
    then()
    return
  }
  window.addEventListener('popstate', () => window.setTimeout(() => closeOverlays(then)), { once: true })
  window.history.back()
}
