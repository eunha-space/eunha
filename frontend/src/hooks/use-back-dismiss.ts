import { useEffect, useId, useRef } from 'react'
import { isLanguageRemount } from '@/lib/language-remount.ts'

type OverlayState = { eunhaOverlay?: string } | null

// The entry of an overlay unmounted, still open, by a change of language,
// for the same overlay to take over when it comes back open.
let carried: string | null = null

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
export function useBackDismiss(open: boolean, close: () => void): void {
  const id = useId()
  const closeRef = useRef(close)
  closeRef.current = close

  useEffect(() => {
    if (!open) return
    const state = { ...(window.history.state ?? {}), eunhaOverlay: id }
    if (carried && (window.history.state as OverlayState)?.eunhaOverlay === carried) {
      window.history.replaceState(state, '')
    } else {
      window.history.pushState(state, '')
    }
    carried = null
    const onPop = () => {
      if ((window.history.state as OverlayState)?.eunhaOverlay !== id) closeRef.current()
    }
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      if ((window.history.state as OverlayState)?.eunhaOverlay !== id) return
      if (isLanguageRemount()) carried = id
      else window.history.back()
    }
  }, [open, id])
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
