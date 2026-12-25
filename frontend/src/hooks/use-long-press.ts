import { useEffect, useRef, type MouseEvent, type PointerEvent, type TouchEvent } from 'react'

// As long as a phone waits before it takes a press for a hold.
const HOLD_MS = 450
// A finger that has gone further than this is scrolling.
const SLOP = 10

// What does something of its own when held or pressed.
const OWN_PRESS = 'a, button, input, textarea, select, audio, video'

/**
 * Handlers for an element that does something when a finger is held on it,
 * told where the finger is. A mouse has its own way in, and holding a link,
 * a button or a player inside the element stays theirs. The element's text
 * should not be selectable by touch, or the phone selects it instead.
 */
export function useLongPress(onLongPress: ((at: { x: number; y: number }) => void) | undefined) {
  const press = useRef<{ x: number; y: number; timer: number } | null>(null)
  // The finger is still down after a hold that was acted on.
  const held = useRef(false)
  const cancel = () => {
    if (press.current) window.clearTimeout(press.current.timer)
    press.current = null
  }
  useEffect(() => cancel, [])

  const hold = () => {
    if (!press.current) return
    const { x, y } = press.current
    cancel()
    held.current = true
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
      if (!e.currentTarget.contains(target) || target.closest(OWN_PRESS)) return
      press.current = { x: e.clientX, y: e.clientY, timer: window.setTimeout(hold, HOLD_MS) }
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
    // Lifting the finger is not a click, which would close what the hold
    // opened.
    onTouchEnd: (e: TouchEvent<HTMLElement>) => {
      if (held.current) e.preventDefault()
      held.current = false
    },
    onTouchCancel: () => {
      held.current = false
    },
  }
}
