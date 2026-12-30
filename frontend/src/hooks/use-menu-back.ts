import { useRef, useState } from 'react'

import { useBackDismiss } from '@/hooks/use-back-dismiss.ts'
import { useIsMobile } from '@/hooks/use-mobile.ts'
import { isIos } from '@/lib/install.ts'

interface Root<Details> {
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean, details: Details) => void
}

/**
 * Has Back close a menu, a select or a popover on a phone, as Android's own
 * menus are closed, rather than leave the page under it (`useBackDismiss`).
 * What is given as `root` goes to its root, in place of the same props; `close`
 * closes it, as a pull down does (ui/sheet-grip.tsx). Not on an iPhone,
 * which has no Back but the swipe from its side, nor on a wide screen, where a
 * menu may lead out of the web client: to another account.
 */
export function useMenuBack<Details extends { isCanceled: boolean }>({ open, defaultOpen = false, onOpenChange }: Root<Details>, on = true) {
  const [own, setOwn] = useState(defaultOpen)
  const last = useRef<Details>(undefined)
  const isPhone = useIsMobile() && !isIos()
  const shown = open ?? own
  const close = () => {
    // Of no event of its own; one opened by a hold has had none.
    onOpenChange?.(false, last.current!)
    setOwn(false)
  }
  useBackDismiss(on && isPhone && shown, close, 'menu')
  const root = {
    open: shown,
    onOpenChange: (next: boolean, details: Details) => {
      last.current = details
      onOpenChange?.(next, details)
      if (!details.isCanceled) setOwn(next)
    },
  }
  return { root, close }
}
