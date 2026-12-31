import { useCallback, useEffect, useRef } from 'react'

// How long nothing has moved before the page is at rest. The end of a flick on
// an iPhone moves it less than once in every few frames.
const REST_MS = 200

/**
 * A function that has `then` called once the page is at rest: nothing on it has
 * scrolled for a moment, up or down or sideways, no finger is on it, and it is
 * looked at. It is called again each time the page comes to rest after that, as
 * long as `on`. `isTouched` is whether a finger is on it now.
 */
export function useAtRest(on: boolean, then: () => void): { restSoon: () => void; isTouched: () => boolean } {
  const latest = useRef(then)
  latest.current = then
  const plan = useRef(() => {})
  const touched = useRef(false)

  useEffect(() => {
    if (!on) return
    let timer: number | undefined
    let frame = 0
    const stop = () => {
      window.clearTimeout(timer)
      cancelAnimationFrame(frame)
    }
    const soon = () => {
      stop()
      if (touched.current || document.hidden) return
      timer = window.setTimeout(() => {
        // A page that was busy hears only with its next frame that it was
        // scrolled meanwhile.
        frame = requestAnimationFrame(() => latest.current())
      }, REST_MS)
    }
    const onTouch = (event: TouchEvent) => {
      touched.current = event.touches.length > 0
      soon()
    }
    plan.current = soon
    const listeners = new AbortController()
    const options = { capture: true, passive: true, signal: listeners.signal }
    // Captured, as the scrolling of what is in the page does not come up to it.
    for (const event of ['scroll', 'wheel', 'visibilitychange'] as const) document.addEventListener(event, soon, options)
    for (const event of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) {
      window.addEventListener(event, onTouch, options)
    }
    soon()
    return () => {
      plan.current = () => {}
      touched.current = false
      stop()
      listeners.abort()
    }
  }, [on])

  const restSoon = useCallback(() => plan.current(), [])
  const isTouched = useCallback(() => touched.current, [])
  return { restSoon, isTouched }
}
