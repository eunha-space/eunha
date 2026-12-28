import { useEffect, useLayoutEffect, type RefObject } from 'react'

const SLOP = 3

/** Whether something under the finger, on the way up to the page, still scrolls the way it goes. */
function scrolls(target: EventTarget | null, dx: number, dy: number): boolean {
  const across = Math.abs(dx) > Math.abs(dy)
  for (let el = target instanceof Element ? target : null; el && el !== document.body; el = el.parentElement) {
    if (el instanceof HTMLInputElement && el.type === 'range') return true
    const room = across ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight
    if (room <= 0) continue
    const style = getComputedStyle(el)
    if (!/auto|scroll/.test(across ? style.overflowX : style.overflowY)) continue
    const at = Math.abs(across ? el.scrollLeft : el.scrollTop)
    if (across || (dy < 0 ? at < room - 1 : at > 0)) return true
  }
  return false
}

/**
 * While `on`, a finger does not move the page under a window over it. Hiding
 * the page's overflow would not do: with the keyboard up, an iPhone moves the
 * whole page beneath it all the same, and what is fixed over the page too.
 */
export function useStillPage(on: boolean): void {
  useEffect(() => {
    if (!on) return
    let start: { x: number; y: number } | null = null
    // Told by the finger's first move, which is the one a browser listens to.
    let still: boolean | null = null
    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      start = event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null
      still = null
    }
    const onMove = (event: TouchEvent) => {
      if (!start) return
      const dx = event.touches[0].clientX - start.x
      const dy = event.touches[0].clientY - start.y
      if (still === null) {
        const moving = !scrolls(event.target, dx, dy)
        if (Math.max(Math.abs(dx), Math.abs(dy)) >= SLOP) still = moving
        if (moving && event.cancelable) event.preventDefault()
      } else if (still && event.cancelable) event.preventDefault()
    }
    window.addEventListener('touchstart', onStart, { passive: true })
    window.addEventListener('touchmove', onMove, { passive: false })
    return () => {
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchmove', onMove)
    }
  }, [on])
}

/**
 * Tells `ref`'s element, which fills the window, how much of it is out of
 * sight: `--unseen-top`, and `--unseen-bottom`, under an iPhone's keyboard.
 */
export function useSeen(ref: RefObject<HTMLElement | null>, on: boolean): void {
  useLayoutEffect(() => {
    const view = window.visualViewport
    if (!on || !view) return
    const tell = () => {
      const el = ref.current
      if (!el) return
      const top = Math.max(0, view.offsetTop)
      el.style.setProperty('--unseen-top', `${top}px`)
      el.style.setProperty('--unseen-bottom', `${Math.max(0, el.offsetHeight - top - view.height)}px`)
    }
    tell()
    view.addEventListener('resize', tell)
    view.addEventListener('scroll', tell)
    return () => {
      view.removeEventListener('resize', tell)
      view.removeEventListener('scroll', tell)
    }
  }, [ref, on])
}
