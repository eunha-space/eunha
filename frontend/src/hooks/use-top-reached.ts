import { useEffect, useRef, type RefObject } from 'react'

import { scrollerOf, scrollTopOf } from '@/lib/glide.ts'

// How long nothing has moved the page before it is at rest there. A trackpad
// or a finger let go of goes on for a while, and taking the page somewhere
// meanwhile would fight it.
const REST_MS = 100

/**
 * Calls `reached` once the reader has scrolled up to the top of what scrolls
 * the list in `top`, and the page is at rest there with no finger on it: come
 * from further down, or already there and turning the wheel up over the list
 * for more. Being at the top is not enough, nor being brought there while
 * `taken` says that something else is moving the page. Listens while `on`.
 */
export function useTopReached(
  top: RefObject<HTMLElement | null>,
  { on, taken, reached }: { on: boolean; taken: () => boolean; reached: () => void },
) {
  const latest = useRef({ taken, reached })
  latest.current = { taken, reached }

  useEffect(() => {
    if (!on) return
    const target = scrollerOf(top.current) ?? window
    const atTop = () => scrollTopOf(target) <= 0
    let below = !atTop() && !latest.current.taken()
    let asking = false
    let touching = false
    let timer: number | undefined
    // Once at rest, counted from the last thing that moved it.
    const wait = () => {
      window.clearTimeout(timer)
      if (!asking || touching) return
      timer = window.setTimeout(() => {
        asking = false
        if (atTop() && !latest.current.taken()) latest.current.reached()
      }, REST_MS)
    }
    const onScroll = () => {
      if (latest.current.taken()) {
        below = false
        asking = false
      } else if (!atTop()) {
        below = true
        asking = false
      } else if (below) {
        below = false
        asking = true
      }
      wait()
    }
    const onWheel = (event: WheelEvent) => {
      // With Ctrl it zooms.
      const up = event.deltaY < 0 && !event.ctrlKey
      if (up && atTop() && event.target instanceof Node && top.current?.contains(event.target)) asking = true
      wait()
    }
    const onTouch = (event: TouchEvent) => {
      touching = event.touches.length > 0
      wait()
    }
    const listeners = new AbortController()
    const options = { passive: true, signal: listeners.signal }
    target.addEventListener('scroll', onScroll, options)
    window.addEventListener('wheel', onWheel, options)
    for (const event of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) {
      window.addEventListener(event, onTouch, options)
    }
    return () => {
      window.clearTimeout(timer)
      listeners.abort()
    }
  }, [on, top])
}
