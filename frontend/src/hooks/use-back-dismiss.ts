import { useEffect, useId, useRef } from 'react'

type OverlayState = { eunhaOverlay?: string } | null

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
    window.history.pushState({ ...(window.history.state ?? {}), eunhaOverlay: id }, '')
    const onPop = () => {
      if ((window.history.state as OverlayState)?.eunhaOverlay !== id) closeRef.current()
    }
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      if ((window.history.state as OverlayState)?.eunhaOverlay === id) window.history.back()
    }
  }, [open, id])
}

/** Whether the current history entry is an overlay's (`useBackDismiss`). */
export function isOverlayEntry(): boolean {
  return !!(window.history.state as OverlayState)?.eunhaOverlay
}
