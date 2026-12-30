import { useEffect, useLayoutEffect, type RefObject } from 'react'

import { GLIDE, glided, holdsStill } from '@/lib/keyboard-glide.ts'
import { seenHeight } from '@/lib/keyboard.ts'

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

// The windows told what is seen, the one on top last.
const windows: RefObject<HTMLElement | null>[] = []
let foot: HTMLElement | null = null
const MOST = 1600
// How tall the window is at this width without a keyboard.
const whole = { width: window.innerWidth, height: window.innerHeight }
window.addEventListener('resize', () => {
  const { innerWidth: width, innerHeight: height } = window
  whole.height = whole.width === width ? Math.max(whole.height, height) : height
  whole.width = width
})

/** What `el` is drawn on: its own colour, or what is around it has. */
function groundOf(el: Element): string {
  for (let at: Element | null = el; at; at = at.parentElement) {
    const { backgroundColor } = getComputedStyle(at)
    if (!/^(transparent|rgba\(0, 0, 0, 0\))$/.test(backgroundColor)) return backgroundColor
  }
  return ''
}

/**
 * Draws the page from `top` down, below what is seen of it, in the colour of
 * the window over it. As a keyboard goes, an app's web view that ended at it
 * grows, and until the page is laid out for that, an iPhone shows the page
 * there: whatever is fixed over the page, and anything it draws outside itself,
 * is cut off where the screen ended. What is in the page is not, so this is.
 */
function drawFoot(top: number): void {
  const over = windows.at(-1)?.current
  const page = document.documentElement
  // Beside a narrower window the page is seen, and is to stay so.
  if (!over || over.offsetWidth < page.clientWidth) {
    foot?.remove()
    foot = null
    return
  }
  if (!foot) {
    foot = document.createElement('div')
    foot.className = 'page-foot'
    foot.ariaHidden = 'true'
    document.body.append(foot)
  }
  // A menu's place at the foot of the screen has no colour, but the menu does.
  const drawn = over.matches('.phone-sheet-place') ? over.querySelector('.phone-sheet') : over
  foot.style.backgroundColor = groundOf(drawn ?? over)
  foot.style.top = `${top}px`
  // Not past the page's end or the whole window's, which would have the page
  // scroll further than it does.
  foot.style.height = '0'
  const end = Math.max(page.scrollHeight, window.scrollY + whole.height)
  foot.style.height = `${Math.max(0, Math.min(MOST, end - top))}px`
}

/**
 * Tells `ref`'s element, a window over the page, what is seen of the page:
 * `--seen-top`, how far down that begins, and `--seen-height`, which an iPhone's
 * keyboard takes from without the page becoming any shorter.
 *
 * They are what the browser says is seen and nothing reckoned from the page's
 * height. In an app whose web view ends at the keyboard, the page does become
 * shorter, but only after the keyboard was taken from what is seen, which is
 * then the same as before, so that nobody is told: a difference between the two
 * would be the keyboard's height still, taken a second time.
 *
 * The browser says it once, in one step, while the keyboard is on its way. One
 * coming up is to cover nothing, so the window is above it at once; one going
 * down has the window's foot glide after it.
 */
export function useSeen(ref: RefObject<HTMLElement | null>, on: boolean): void {
  useLayoutEffect(() => {
    const view = window.visualViewport
    if (!on || !view) return
    const seen = () => seenHeight(view)
    let height = seen()
    let target = height
    let width = window.innerWidth
    let frame = 0
    const draw = () => {
      const el = ref.current
      if (!el) return
      // Enlarged by two fingers, the window stays as it was: a part of it is seen.
      const enlarged = view.scale > 1.01
      el.style.setProperty('--seen-top', `${enlarged ? 0 : Math.max(0, view.offsetTop)}px`)
      el.style.setProperty('--seen-height', `${height}px`)
      if (windows.at(-1) === ref) drawFoot(view.pageTop + height / view.scale)
    }
    const glide = () => {
      const from = height
      const start = performance.now()
      const step = (now: number) => {
        const part = Math.min(1, Math.max(0, now - start) / GLIDE)
        height = from + (target - from) * glided(part)
        frame = part < 1 ? requestAnimationFrame(step) : 0
        draw()
      }
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(step)
    }
    const tell = () => {
      const next = seen()
      // Turned on its side, the screen is another one.
      const turned = window.innerWidth !== width
      width = window.innerWidth
      if (next !== target || turned) {
        target = next
        if (next > height && !turned && !holdsStill()) {
          glide()
          return
        }
        cancelAnimationFrame(frame)
        frame = 0
        height = next
      }
      draw()
    }
    windows.push(ref)
    draw()
    view.addEventListener('resize', tell)
    view.addEventListener('scroll', tell)
    window.addEventListener('resize', tell)
    return () => {
      cancelAnimationFrame(frame)
      view.removeEventListener('resize', tell)
      view.removeEventListener('scroll', tell)
      window.removeEventListener('resize', tell)
      windows.splice(windows.indexOf(ref), 1)
      drawFoot(view.pageTop + view.height)
    }
  }, [ref, on])
}
