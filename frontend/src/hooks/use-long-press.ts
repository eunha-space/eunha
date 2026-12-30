import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react'

import { tapFeedback } from '@/lib/haptics.ts'

// As long as a phone waits before it takes a press for a hold.
const HOLD_MS = 450
// A finger that has gone further than this is scrolling.
const SLOP = 10

// What does something of its own when held or pressed.
const OWN_PRESS = 'a, button, input, textarea, select, audio, video'

/**
 * Handlers for an element that does something when a finger is held on it,
 * told where the finger is, which feels a tap as it does. A mouse has its own way in, and holding a link,
 * a button or a player inside the element stays theirs; the element may be a
 * button itself, which a hold does not press. The element's text should not be
 * selectable by touch, or the phone selects it instead.
 */
export function useLongPress(onLongPress: ((at: { x: number; y: number }) => void) | undefined) {
  const press = useRef<{ x: number; y: number; element: HTMLElement; timer: number } | null>(null)
  // The finger is still down after a hold that was acted on.
  const held = useRef(false)
  const cancel = () => {
    if (press.current) window.clearTimeout(press.current.timer)
    press.current = null
  }
  useEffect(() => cancel, [])

  // Lifting the finger is not a click, which would close what the hold opened,
  // and the phone has no menu of its own for the hold. A hold may open another
  // page, which takes the element off this one with the finger still down: the
  // finger's events then go to the element alone, where React does not hear
  // them, and the phone's menu would be for whatever is there instead. Nor is
  // the text there selected (`data-held` in styles.css).
  const untilLifted = (element: HTMLElement) => {
    const prevent = (e: Event) => e.preventDefault()
    const lifted = (e: Event) => {
      if (e.type === 'touchend') e.preventDefault()
      held.current = false
      element.removeEventListener('touchend', lifted)
      element.removeEventListener('touchcancel', lifted)
      document.removeEventListener('contextmenu', prevent, true)
      document.removeEventListener('pointerdown', lifted, true)
      delete document.documentElement.dataset.held
    }
    document.documentElement.dataset.held = ''
    element.addEventListener('touchend', lifted)
    element.addEventListener('touchcancel', lifted)
    document.addEventListener('contextmenu', prevent, true)
    // Another finger, or this one again if its lift was never told of.
    document.addEventListener('pointerdown', lifted, true)
  }

  const hold = () => {
    if (!press.current) return
    const { x, y, element } = press.current
    cancel()
    held.current = true
    untilLifted(element)
    tapFeedback()
    onLongPress?.({ x, y })
  }

  return {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      cancel()
      held.current = false
      if (!onLongPress || e.pointerType !== 'touch' || !e.isPrimary) return
      const target = e.target as Element
      // What a popover opened from inside the element is pressed for comes
      // here too, through React, though it is elsewhere on the page.
      if (!e.currentTarget.contains(target)) return
      const own = target.closest(OWN_PRESS)
      if (own && own !== e.currentTarget) return
      press.current = { x: e.clientX, y: e.clientY, element: e.currentTarget, timer: window.setTimeout(hold, HOLD_MS) }
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const from = press.current
      if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > SLOP) cancel()
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    // Android tells of a hold this way, sometimes before the time above is up.
    onContextMenu: (e: MouseEvent<HTMLElement>) => {
      hold()
      if (held.current) e.preventDefault()
    },
  }
}
