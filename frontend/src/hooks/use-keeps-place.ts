import { useLayoutEffect } from 'react'

import { isIos } from '@/lib/install.ts'

/**
 * Leaves the page where it was once a window over it closes. An iPhone scrolls
 * the page under a window as its keyboard comes up for a field there, though
 * the window is fitted over the keyboard by itself, and does not scroll it
 * back.
 */
export function useKeepsPlace(open: boolean): void {
  useLayoutEffect(() => {
    if (!open || !isIos()) return
    const { scrollY, location: { pathname } } = window
    return () => {
      if (window.location.pathname === pathname && window.scrollY !== scrollY) window.scrollTo(0, scrollY)
    }
  }, [open])
}
