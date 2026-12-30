import * as React from "react"

import { useIsMobile } from "@/hooks/use-mobile"
import { useSeen } from "@/hooks/use-still-page"
import { sheetUp } from "@/lib/sheets"

/** What closes the menu or the window around a `SheetGrip`, for a pull down;
    null while it is not open, as a select's is there before it is opened. */
export const SheetClose = React.createContext<(() => void) | null>(null)

// A finger that has moved less than this has not chosen a direction yet.
const SLOP = 8
// Let go this far down, or this fast in pixels a millisecond, it closes.
const FAR = 110
const FLICK = 0.5
const RECENT = 100

/** Whether what is under the finger, inside `sheet`, is to have a pull down:
    something not at its top, or a slider or a text being typed in. */
function keepsPull(target: EventTarget | null, sheet: Element): boolean {
  for (let el = target instanceof Element ? target : null; el; el = el.parentElement) {
    if (el.scrollTop > 0) return true
    if (el.matches('input[type="range"], [role="slider"], .touch-none')) return true
    if (el.matches("textarea, input") && el === document.activeElement) return true
    if (el === sheet) return false
  }
  // Something drawn elsewhere in the page.
  return true
}

/**
 * Has a sheet, and what dims the page under it, set off only once it has been
 * drawn. The clock of an animation runs from before that, while the sheet is
 * still being made, and the first of it to be seen would be most of the way up.
 */
function setOffDrawn(sheet: Element): () => void {
  const moving = [sheet, ...document.querySelectorAll(".phone-sheet-shade, .phone-sheet-dims")]
    .flatMap((el) => el.getAnimations())
    .filter((animation) => animation instanceof CSSAnimation && animation.playState === "running")
  for (const animation of moving) {
    animation.pause()
    animation.currentTime = 0
  }
  const go = () => {
    // One closed meanwhile has another animation, and is not to come back.
    for (const animation of moving) if (animation.playState === "paused") animation.play()
  }
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(go)
  })
  return () => {
    cancelAnimationFrame(frame)
    go()
  }
}

/**
 * The top of a menu or a window that comes up from the foot of a phone's
 * screen as a sheet (`phone-sheet` in styles.css), which a finger pulls down
 * to close it, from anywhere on it that does not scroll. It is the sheet's
 * first child, and draws nothing on a wider screen, where there is no sheet.
 */
export function SheetGrip() {
  return useIsMobile() ? <Grip /> : null
}

function Grip() {
  const ref = React.useRef<HTMLDivElement>(null)
  // What is put at the foot of the screen: a menu's is around the menu,
  // a window its own.
  const place = React.useRef<HTMLElement>(null)
  const close = React.useContext(SheetClose)
  const closing = React.useRef(close)
  closing.current = close

  React.useLayoutEffect(() => {
    place.current = ref.current!.closest<HTMLElement>(".phone-sheet-place, .phone-sheet-window")
  }, [])
  const isOpen = close !== null
  React.useEffect(() => (isOpen ? sheetUp() : undefined), [isOpen])
  useSeen(place, true)
  React.useLayoutEffect(() => {
    if (isOpen) return setOffDrawn(ref.current!.closest(".phone-sheet")!)
  }, [isOpen])

  React.useEffect(() => {
    const sheet = ref.current!.closest<HTMLElement>(".phone-sheet")!
    let start: { x: number; y: number } | null = null
    let origin: number | null = null
    let trail: { y: number; at: number }[] = []
    const letGo = () => {
      start = null
      origin = null
      sheet.style.transition = "transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)"
      sheet.style.transform = ""
    }
    const onStart = (event: TouchEvent) => {
      if (origin !== null) return letGo()
      const touch = event.touches[0]!
      start = event.touches.length === 1 && closing.current && !keepsPull(event.target, sheet)
        ? { x: touch.clientX, y: touch.clientY }
        : null
    }
    const onMove = (event: TouchEvent) => {
      if (!start) return
      const { clientX: x, clientY: y } = event.touches[0]!
      if (origin === null) {
        const dx = Math.abs(x - start.x)
        const dy = y - start.y
        if (Math.max(dx, Math.abs(dy)) < SLOP) return
        // Up or aside is a scroll's, and so is one already under way.
        if (dy <= dx || !event.cancelable) {
          start = null
          return
        }
        origin = y
        trail = []
        sheet.style.transition = "none"
      }
      event.preventDefault()
      trail = [...trail.filter((p) => event.timeStamp - p.at < RECENT), { y, at: event.timeStamp }]
      sheet.style.transform = `translateY(${Math.max(0, y - origin)}px)`
    }
    const onEnd = (event: TouchEvent) => {
      start = null
      if (origin === null) return
      // What was under the finger is not pressed.
      event.preventDefault()
      const { clientY: y } = event.changedTouches[0]!
      const from = trail.find((p) => event.timeStamp - p.at < RECENT)
      const speed = from ? (y - from.y) / Math.max(1, event.timeStamp - from.at) : 0
      const down = y - origin
      origin = null
      if (down < Math.min(FAR, sheet.offsetHeight / 3) && !(speed > FLICK && down > SLOP)) return letGo()
      closing.current?.()
      // It may have stayed, to ask first.
      window.setTimeout(() => {
        if (sheet.isConnected && !sheet.hasAttribute("data-closed")) letGo()
      }, 50)
    }
    const onCancel = () => (origin === null ? (start = null) : letGo())
    sheet.addEventListener("touchstart", onStart, { passive: true })
    sheet.addEventListener("touchmove", onMove, { passive: false })
    sheet.addEventListener("touchend", onEnd)
    sheet.addEventListener("touchcancel", onCancel)
    return () => {
      sheet.removeEventListener("touchstart", onStart)
      sheet.removeEventListener("touchmove", onMove)
      sheet.removeEventListener("touchend", onEnd)
      sheet.removeEventListener("touchcancel", onCancel)
    }
  }, [])

  return <div ref={ref} data-slot="sheet-grip" aria-hidden />
}
