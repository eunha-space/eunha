import { useEffect, useRef, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { motionReduced } from '@/lib/motion.ts'

/** The size a picture is laid out at while it is zoomed, in CSS pixels. */
export interface ZoomSize { width: number; height: number }

// How many times its fitted size a picture zooms to, or to its own size
// where that is more, as a tall comic strip's is.
const MOST = 4
// Past either end the picture still gives, by this power of the distance.
const GIVE = 0.3
// Let go this near its fitted size, it fits.
const NEARLY = 1.03
const SETTLE_MS = 240
// How many times its fitted size two taps zoom it to, or the viewer's button,
// which goes to the picture's own size where that is more.
const TAPPED = 2.5
// A tap is no longer than this and moves no further than `SLOP`; the second
// of two follows the first this soon and this near.
const TAP_MS = 250
const AGAIN_MS = 300
const AGAIN_NEAR = 40
// A finger that has moved less than this has not chosen a direction yet.
const SLOP = 10
// How far down the picture is let go to close the viewer, or, flicked, how
// far at least and how fast, in pixels a millisecond, over the last `RECENT`.
const CLOSE = 110
const FLICK = 30
const FLICK_SPEED = 0.5
const RECENT = 100
// How much smaller it gets on its way down the stage.
const SHRINK = 0.3

interface Point { x: number; y: number }
interface Box { left: number; top: number; width: number }

const boxOf = (element: Element): Box => {
  const { left, top, width } = element.getBoundingClientRect()
  return { left, top, width }
}

export interface PictureGestures {
  /** Whether the picture is laid out to fit, not zoomed. */
  fitted: boolean
  /** The size it was left at; null for fitted. */
  onSize: (size: ZoomSize | null) => void
  /** It was pulled down and let go. */
  onClose: () => void
  /** Set to what zooms the picture around the middle of `stage`, or fits it again. */
  toggle: RefObject<(() => void) | null>
}

/**
 * Two fingers on `stage` zoom `picture`, around the point between them, and
 * move it. While they are down the picture is only transformed, which costs
 * no render and no layout. As they let go it is laid out at the size it was
 * left at (`onSize`; null for fitted) with `stage` scrolled to match, so that
 * one finger then moves it by the browser's own scrolling: at the screen's
 * full rate, with its momentum and its bounce, which script on an iPhone
 * cannot match.
 *
 * Two taps on it zoom it there, or fit it again. While it fits, one finger
 * pulls it down to close the viewer.
 *
 * However it is zoomed, a side of it shorter than `stage` stays in the middle.
 *
 * `picture` sits in an element of its own, which has the picture's laid-out
 * size and is never transformed: it is what keeps the scrolled area.
 */
export function usePictureGestures(
  stage: RefObject<HTMLElement | null>,
  picture: RefObject<HTMLImageElement | null>,
  gestures: PictureGestures,
  /** Not for a picture waiting beside the one shown. */
  enabled = true,
) {
  const latest = useRef(gestures)
  latest.current = gestures

  useEffect(() => {
    const area = stage.current
    if (!area || !enabled) return
    // Where the fingers came down, and the picture as it then was. `wanted` is
    // the width they ask for, which past the limits is not the width drawn.
    let grip: { points: Point[]; middle: Point; box: Box; wanted: number } | null = null
    let image: HTMLImageElement | null = null
    // Where the layout puts the picture in its own element.
    let home: Box = { left: 0, top: 0, width: 1 }
    let least = 1
    let most = 1
    let now: Box = home
    let middle: Point = { x: 0, y: 0 }
    let settling: Animation | null = null
    // One finger, until it moves off or a second comes down; and the last tap.
    let press: (Point & { at: number }) | null = null
    let tapped: (Point & { at: number }) | null = null
    // The picture on its way down, from where the finger chose to pull it.
    let pull: { from: Point; box: Box; trail: { y: number; at: number }[] } | null = null

    const bent = (width: number, power: number) => {
      const limit = Math.min(most, Math.max(least, width))
      return limit * (width / limit) ** power
    }

    const fingers = (event: TouchEvent): Point[] =>
      Array.from(event.touches)
        .filter((touch) => area.contains(touch.target as Node))
        .slice(0, 2)
        .map((touch) => ({ x: touch.clientX, y: touch.clientY }))

    const middleOf = (points: Point[]): Point => ({
      x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
      y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
    })

    const apart = ([a, b]: Point[]) => (b ? Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) : 1)

    const hold = (points: Point[]) => {
      middle = middleOf(points)
      grip = { points, middle, box: now, wanted: bent(now.width, 1 / GIVE) }
    }

    // Measured from the picture's element each time, since a scroll that one
    // finger began may still be moving it.
    const draw = () => {
      const at = boxOf(image!.parentElement!)
      image!.style.transform =
        `translate(${now.left - at.left - home.left}px, ${now.top - at.top - home.top}px) scale(${now.width / home.width})`
    }

    const begin = (element: HTMLImageElement) => {
      image = element
      now = boxOf(element)
      settling?.cancel()
      settling = null
      element.style.transform = ''
      const at = boxOf(element.parentElement!)
      const laid = boxOf(element)
      home = { left: laid.left - at.left, top: laid.top - at.top, width: laid.width }
      const style = getComputedStyle(area)
      const across = area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const down = area.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
      least = Math.min(element.naturalWidth, across, (down * element.naturalWidth) / element.naturalHeight)
      most = Math.max(least * MOST, element.naturalWidth)
    }

    // Lays the picture out at `wanted`, or the nearest it goes to, around
    // `middle`, and lets it glide there from where it is drawn.
    const settle = (wanted = now.width) => {
      grip = null
      const element = image!
      const from = now
      const width = Math.min(most, Math.max(least, wanted))
      const fits = width < least * NEARLY
      flushSync(() =>
        latest.current.onSize(fits ? null : { width, height: (width * element.naturalHeight) / element.naturalWidth }),
      )
      element.style.transform = ''
      if (fits) {
        area.scrollTo(0, 0)
      } else {
        const laid = boxOf(element)
        const by = width / from.width
        area.scrollLeft += laid.left - (middle.x - (middle.x - from.left) * by)
        area.scrollTop += laid.top - (middle.y - (middle.y - from.top) * by)
      }
      // From where the fingers left it to where it is now laid out: nowhere,
      // unless it was past a limit or an edge.
      const to = boxOf(element)
      const off = Math.max(
        Math.abs(from.left - to.left), Math.abs(from.top - to.top), Math.abs(from.width - to.width),
      )
      if (off <= 1 || motionReduced()) return
      settling = element.animate(
        [
          { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})` },
          { transform: 'translate(0, 0) scale(1)' },
        ],
        { duration: SETTLE_MS, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
      )
    }

    // Kept from the browser, which would zoom the page or scroll the stage,
    // and would click what is under the last finger up.
    const take = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault()
    }

    const onStart = (event: TouchEvent) => {
      const points = fingers(event)
      if (!grip && points.length < 2) {
        press = points.length ? { ...points[0], at: event.timeStamp } : null
        return
      }
      press = tapped = pull = null
      take(event)
      if (grip) return hold(points)
      const element = picture.current
      if (!element?.naturalWidth) return
      begin(element)
      hold(points)
      draw()
    }

    const onPull = (event: TouchEvent) => {
      const [point] = fingers(event)
      if (!point) return
      if (press && !pull) {
        const across = Math.abs(point.x - press.x)
        const down = point.y - press.y
        if (Math.max(across, Math.abs(down)) < SLOP) return
        press = tapped = null
        const element = picture.current
        if (!latest.current.fitted || down <= across || !element?.naturalWidth) return
        begin(element)
        pull = { from: point, box: now, trail: [] }
      }
      if (!pull) return
      take(event)
      // Nor a swipe sideways (`useSwipe`), however it goes on.
      event.stopPropagation()
      const { from, box, trail } = pull
      pull.trail = [...trail.filter((p) => event.timeStamp - p.at < RECENT), { y: point.y, at: event.timeStamp }]
      const down = Math.max(0, point.y - from.y)
      const by = 1 - SHRINK * Math.min(1, down / area.clientHeight)
      now = {
        left: point.x - (from.x - box.left) * by,
        top: from.y + down - (from.y - box.top) * by,
        width: box.width * by,
      }
      draw()
    }

    // Let go: closed where it is, fading with the viewer, or back to its place.
    const onLetGo = (event: TouchEvent) => {
      const { from, trail } = pull!
      pull = null
      take(event)
      // Not a swipe to the next picture as well, however far across it went.
      event.stopPropagation()
      const last = trail[trail.length - 1]
      const recent = trail.filter((p) => event.timeStamp - p.at < RECENT)
      const speed = recent.length > 1 ? (last.y - recent[0].y) / Math.max(1, last.at - recent[0].at) : 0
      const down = last.y - from.y
      if ((down > CLOSE && speed > -FLICK_SPEED / 2) || (down > FLICK && speed > FLICK_SPEED)) {
        latest.current.onClose()
      } else {
        settle()
      }
    }

    // The second tap of two, on the picture itself: one around it closes the
    // viewer.
    const onTap = (event: TouchEvent) => {
      const tap = press
      press = null
      const element = picture.current
      if (!tap || event.timeStamp - tap.at > TAP_MS || !element?.naturalWidth || event.target !== element) {
        tapped = null
        return
      }
      const again =
        tapped && tap.at - tapped.at < AGAIN_MS && Math.hypot(tap.x - tapped.x, tap.y - tapped.y) < AGAIN_NEAR
      if (!again) {
        tapped = { x: tap.x, y: tap.y, at: event.timeStamp }
        return
      }
      tapped = null
      take(event)
      begin(element)
      middle = { x: tap.x, y: tap.y }
      settle(latest.current.fitted ? least * TAPPED : least)
    }

    const onMove = (event: TouchEvent) => {
      if (!grip) return onPull(event)
      take(event)
      const points = fingers(event)
      if (points.length !== grip.points.length) return
      const width = bent((grip.wanted * apart(points)) / apart(grip.points), GIVE)
      const by = width / grip.box.width
      middle = middleOf(points)
      now = {
        left: middle.x - (grip.middle.x - grip.box.left) * by,
        top: middle.y - (grip.middle.y - grip.box.top) * by,
        width,
      }
      draw()
    }

    const onEnd = (event: TouchEvent) => {
      if (!grip) return pull ? onLetGo(event) : onTap(event)
      take(event)
      // One finger left down goes on moving the picture.
      const points = fingers(event)
      if (points.length) hold(points)
      else settle()
    }

    const onCancel = () => {
      press = tapped = null
      if (!grip && !pull) return
      pull = null
      settle()
    }

    // For a mouse or a keyboard, which have no fingers to put on it.
    const toggle = latest.current.toggle
    toggle.current = () => {
      const element = picture.current
      if (!element?.naturalWidth) return
      begin(element)
      const { left, top } = boxOf(area)
      middle = { x: left + area.clientWidth / 2, y: top + area.clientHeight / 2 }
      settle(latest.current.fitted ? Math.max(least * TAPPED, element.naturalWidth) : least)
    }

    // By hand, not in JSX: React's own touch listeners are passive, which
    // cannot keep the gesture from the browser.
    const options = { passive: false }
    area.addEventListener('touchstart', onStart, options)
    area.addEventListener('touchmove', onMove, options)
    area.addEventListener('touchend', onEnd, options)
    area.addEventListener('touchcancel', onCancel)
    return () => {
      toggle.current = null
      area.removeEventListener('touchstart', onStart)
      area.removeEventListener('touchmove', onMove)
      area.removeEventListener('touchend', onEnd)
      area.removeEventListener('touchcancel', onCancel)
    }
  }, [stage, picture, enabled])
}
