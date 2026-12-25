import { createContext, useCallback, useContext } from 'react'
import { useNavigate } from 'react-router-dom'

import { isOverlayEntry } from '@/hooks/use-back-dismiss.ts'

/** Closes the overlay a post is drawn in, for `useOpenPage`; null on a page. */
export const OverlayContext = createContext<(() => void) | null>(null)

/**
 * Opens a page of the web client, from a post that may be drawn in an overlay
 * (the image viewer). From there the page takes the place of the overlay's
 * history entry, and the overlay closes, so that going back lands on the page
 * the overlay was opened on.
 */
export function useOpenPage(): (to: string) => void {
  const navigate = useNavigate()
  const close = useContext(OverlayContext)
  return useCallback(
    (to: string) => {
      if (!close) {
        void navigate(to)
        return
      }
      void navigate(to, { replace: isOverlayEntry() })
      close()
    },
    [navigate, close],
  )
}
