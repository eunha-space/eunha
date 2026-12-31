import { useEffect, useLayoutEffect, type RefObject } from 'react'

import { GLIDE, glided, holdsStill } from '@/lib/keyboard-glide.ts'
import { isIos } from '@/lib/install.ts'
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

// How tall this phone's keyboard was last, at this width; until one has been
// up, about what an iPhone's is.
const KEYBOARD = 'eunha:keyboard'
const GUESS = 0.48
const LEAST = 150
// A keyboard that has not come after this long is not to: one of keys is
// connected. An iPhone holds the page's frames back while it readies its own,
// so only time in which the page is drawn counts.
const PATIENCE = 900
const FRAME = 50
let comes = true
const TAP = 10
const TYPED_IN = 'textarea, input:not([type]), input:is([type=text], [type=search], [type=email], [type=url], [type=number], [type=password])' // i18n-ignore: CSS

function keyboardHeight(): number {
  try {
    const [width, height] = JSON.parse(localStorage.getItem(KEYBOARD) ?? '[]') as number[]
    if (width === whole.width && height > LEAST && height < whole.height * 0.7) return height
  } catch {
    // Nothing that can be read.
  }
  return Math.round(whole.height * GUESS)
}

function keepKeyboardHeight(height: number) {
  try {
    localStorage.setItem(KEYBOARD, JSON.stringify([whole.width, Math.round(height)]))
  } catch {
    // Nowhere to keep it.
  }
}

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
 * keyboard takes from without the page becoming any shorter. `--seen-below` is
 * how much of the screen is below that.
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
    // A sheet is put in the page itself while the keyboard is up: as it comes,
    // an iPhone places what is fixed over the page anew, and wrongly, until the
    // page is laid out for it. What is in the page stays where it is.
    let inPage = false
    const putInPage = (put: boolean) => {
      inPage = put
      ref.current?.toggleAttribute('data-in-page', put)
    }
    const draw = () => {
      const el = ref.current
      if (!el) return
      // Enlarged by two fingers, the window stays as it was: a part of it is seen.
      const enlarged = view.scale > 1.01
      const top = enlarged ? 0 : Math.max(0, view.offsetTop)
      el.style.setProperty('--seen-top', `${inPage ? window.scrollY + top : top}px`)
      el.style.setProperty('--seen-height', `${height}px`)
      el.style.setProperty('--seen-below', `${Math.max(0, whole.height - height)}px`)
      if (windows.at(-1) === ref) drawFoot(view.pageTop + height / view.scale)
    }
    const glide = () => {
      const from = height
      const start = performance.now()
      const step = (now: number) => {
        const part = Math.min(1, Math.max(0, now - start) / GLIDE)
        height = from + (target - from) * glided(part)
        frame = part < 1 ? requestAnimationFrame(step) : 0
        if (!frame && whole.height - height <= LEAST) putInPage(false)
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
      const covered = whole.height - next
      if (covered > LEAST && !turned) {
        comes = true
        keepKeyboardHeight(covered)
      }
      // Not there yet: where it is to end is known better.
      if (waiting && !turned) {
        if (covered <= LEAST) return
        cancelAnimationFrame(waiting)
        waiting = 0
      }
      if (next !== target || turned) {
        target = next
        if (next > height && !turned && !holdsStill()) {
          glide()
          return
        }
        cancelAnimationFrame(frame)
        frame = 0
        height = next
        if (whole.height - next <= LEAST) putInPage(false)
      }
      draw()
    }
    // As a field in a sheet is tapped, the sheet goes to where the keyboard is
    // about to end, and the field then has the focus from here. An iPhone would
    // otherwise bring the keyboard up over the sheet, move the whole page to
    // find the field, and only then say what is seen: its own focus, and the
    // press, reach the page after that has begun.
    let waiting = 0
    let finger: { x: number; y: number } | null = null
    const onFinger = (event: TouchEvent) => {
      finger = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null
    }
    const ahead = (event: TouchEvent) => {
      const el = ref.current
      const field = event.target
      const from = finger
      finger = null
      if (!from || !event.cancelable || event.defaultPrevented) return
      if (!isIos() || !el?.matches('.phone-sheet-place, .phone-sheet-window')) return
      if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return
      if (!field.matches(TYPED_IN) || field.disabled || !el.contains(field)) return
      const { clientX, clientY } = event.changedTouches[0]
      if (Math.hypot(clientX - from.x, clientY - from.y) > TAP) return
      // With the keyboard up, the tap is to put the cursor somewhere.
      if (!comes || waiting || whole.height - seen() > LEAST || view.scale > 1.01) return
      // An app's web view that has not been pressed yet raises no keyboard for this.
      if (!document.hasFocus()) return
      event.preventDefault()
      const stay = target
      target = height = whole.height - keyboardHeight()
      cancelAnimationFrame(frame)
      frame = 0
      putInPage(true)
      draw()
      // One that has the focus already, as a window gives it one, is to have it anew.
      field.blur()
      field.focus({ preventScroll: true })
      let drawn = 0
      let last = performance.now()
      const wait = (now: number) => {
        drawn += Math.min(FRAME, now - last)
        last = now
        waiting = drawn < PATIENCE ? requestAnimationFrame(wait) : 0
        if (waiting || whole.height - seen() > LEAST) return
        comes = false
        target = stay
        glide()
      }
      waiting = requestAnimationFrame(wait)
    }
    document.addEventListener('touchstart', onFinger, { passive: true })
    document.addEventListener('touchend', ahead)
    windows.push(ref)
    draw()
    view.addEventListener('resize', tell)
    view.addEventListener('scroll', tell)
    window.addEventListener('resize', tell)
    return () => {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(waiting)
      putInPage(false)
      document.removeEventListener('touchstart', onFinger)
      document.removeEventListener('touchend', ahead)
      view.removeEventListener('resize', tell)
      view.removeEventListener('scroll', tell)
      window.removeEventListener('resize', tell)
      windows.splice(windows.indexOf(ref), 1)
      drawFoot(view.pageTop + view.height)
    }
  }, [ref, on])
}
