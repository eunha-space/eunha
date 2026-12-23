import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { defineMessages, useIntl } from 'react-intl'
import { RefreshCw } from 'lucide-react'
import { OVERLAY } from '@/hooks/use-swipe.ts'
import { isStandalone } from '@/lib/install.ts'
import { refreshPage, useRefreshPhase } from '@/lib/refresh.ts'
import { cn } from '@/lib/utils.ts'

// Pulling the page down from its top reloads it, as the rail's row for the
// page already open does (`refreshPage`). Only in the installed app: a
// browser's tab has its own pull to refresh, which reloads the whole page,
// and an installed app has none, nor a reload button.

/** How far, in CSS pixels, the circle must come down to refresh. */
export const PULL_THRESHOLD = 64
// How far the finger goes, past the slop, to bring the circle there.
const PULL_DISTANCE = 128
// Past the threshold the circle has arrived: it gives no more than this,
// however much further the finger goes, so where it stops is where letting
// go refreshes.
const GIVE = 8
const GIVE_DISTANCE = 40
// The gap the list leaves for the circle while it reloads, kept in step with
// `.pull-gap` in styles.css, and how far down puts the circle in its middle.
const GAP = 56
const REST = 50
// A finger that has moved less than this has not chosen a direction yet.
const SLOP = 8
// While the page bounces, the circle shows as the list's top moves past it:
// from this far down, over this much more.
const CLEAR_FROM = 20
const CLEAR_OVER = 28
// How long the circle takes to go; kept in step with `.pull-to-refresh` in
// styles.css.
const LEAVE_MS = 220

// A finger on one of these is not on the list, which is what is pulled.
const BARS = '.mobile-header, .tab-bar'

// Half the finger's way down to the threshold, then all but stopped.
const eased = (distance: number) =>
  distance <= PULL_DISTANCE
    ? (distance * PULL_THRESHOLD) / PULL_DISTANCE
    : PULL_THRESHOLD + GIVE * (1 - Math.exp(-(distance - PULL_DISTANCE) / GIVE_DISTANCE))

const messages = defineMessages({
  refreshing: { id: 'eunha.pull_to_refresh.refreshing', defaultMessage: 'Refreshing' },
})

// `pulling`: under the finger, with no transition between it and the circle.
// `refreshing`: let go past the threshold; it settles there and spins.
// `leaving`: on its way out, let go too early or with the reload in.
type Stage = 'idle' | 'pulling' | 'refreshing' | 'leaving'

/**
 * The circle, and the space the header leaves in the page. An iPhone's page
 * bounces as it is pulled and takes a sticky header down with it, so in the
 * installed app the header is fixed to the screen instead (styles.css): it
 * stays put, the list alone comes down, and the circle shows in between.
 */
export function PullToRefresh() {
  const intl = useIntl()
  const [enabled] = useState(isStandalone)
  const [stage, setStage] = useState<Stage>('idle')
  const [ready, setReady] = useState(false)
  const [gap, setGap] = useState(false)
  const stageRef = useRef(stage)
  const readyRef = useRef(false)
  const bouncing = useRef(false)
  const circle = useRef<HTMLDivElement>(null)
  const pull = useRef(0)
  const phase = useRefreshPhase()

  const go = (next: Stage) => {
    stageRef.current = next
    setStage(next)
  }

  // Written to the element rather than rendered, so following the finger
  // costs no React render; styles.css makes a transform and opacity of it.
  const draw = () => {
    // Noted before the circle is in the page to be drawn, as it is not yet on
    // the pull's first move.
    const pulling = stageRef.current === 'pulling'
    if (pulling && window.scrollY < 0) bouncing.current = true
    const el = circle.current
    if (!el) return
    // Where the page bounces (an iPhone), the circle stays still where it
    // rests while it reloads, and the list pulls away from under it. The
    // bounce is drawn at the screen's full rate and the page's own code at
    // no more than 60 frames a second, so a circle moved by the finger would
    // trail the list. It shows as the list clears it. Where nothing bounces,
    // the circle itself comes down with the finger.
    if (bouncing.current) {
      el.style.setProperty('--pull', `${REST}px`)
      // Hidden by the list as it springs back over it too (below).
      const clear = pulling || stageRef.current === 'refreshing'
        ? Math.min(1, Math.max(0, (-window.scrollY - CLEAR_FROM) / CLEAR_OVER))
        : 1
      el.style.setProperty('--pull-clear', `${clear}`)
    } else {
      el.style.setProperty('--pull', `${pull.current}px`)
    }
    el.toggleAttribute('data-bounce', bouncing.current)
    // Full from ready on, while it spins and as it goes too, though the circle
    // then rests above the threshold.
    const progress = readyRef.current ? 1 : Math.min(1, pull.current / PULL_THRESHOLD)
    el.style.setProperty('--pull-progress', `${progress}`)
    // The icon turns as the ring fills, and stops with it.
    el.style.setProperty('--pull-turn', `${progress * 270}deg`)
  }
  // The circle's first frame, once it is in the page to be drawn.
  useLayoutEffect(draw, [stage])

  // Fixes the header and turns off Android's own pull to refresh, which would
  // run as well (styles.css).
  useLayoutEffect(() => {
    if (!enabled) return
    document.documentElement.dataset.pullToRefresh = ''
    return () => {
      delete document.documentElement.dataset.pullToRefresh
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) return
    let start: { x: number; y: number } | null = null
    const leave = () => {
      start = null
      if (stageRef.current !== 'pulling') return
      readyRef.current = false
      setReady(false)
      go('leaving')
    }
    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return leave()
      const bar = event.target instanceof Element && event.target.closest(BARS)
      start =
        !bar && stageRef.current !== 'refreshing' && window.scrollY <= 0 && !document.querySelector(OVERLAY)
          ? { x: event.touches[0].clientX, y: event.touches[0].clientY }
          : null
    }
    const onMove = (event: TouchEvent) => {
      if (!start) return
      if (window.scrollY > 0) return leave()
      const dx = event.touches[0].clientX - start.x
      const dy = event.touches[0].clientY - start.y
      if (stageRef.current !== 'pulling') {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP) return
        // Up is the page's scroll, and sideways a swipe (`useSwipe`).
        if (dy <= Math.abs(dx)) {
          start = null
          return
        }
        bouncing.current = false
        go('pulling')
      }
      // From the end of the slop, so the circle does not start with a jump.
      pull.current = eased(Math.max(0, dy - SLOP))
      const nowReady = pull.current >= PULL_THRESHOLD
      // A tap on Android as it turns ready; an iPhone has no way for a page
      // to do this.
      if (nowReady && !readyRef.current) navigator.vibrate?.(8)
      readyRef.current = nowReady
      setReady(nowReady)
      draw()
    }
    const onEnd = () => {
      if (start && stageRef.current === 'pulling' && pull.current >= PULL_THRESHOLD) {
        start = null
        pull.current = REST
        refreshPage()
        // Where the page bounced, no gap: opening one as the list springs
        // back pushes it down again partway, a second bounce. The list
        // springs back once, over the circle, and the header's bar shows
        // the reload.
        if (!bouncing.current) setGap(true)
        go('refreshing')
      } else {
        leave()
      }
    }
    window.addEventListener('touchstart', onStart, { passive: true })
    window.addEventListener('touchmove', onMove, { passive: true })
    window.addEventListener('touchend', onEnd)
    window.addEventListener('touchcancel', leave)
    return () => {
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchmove', onMove)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', leave)
    }
  }, [enabled])

  // Where the page bounced, the circle fades as the list springs back over
  // it, read every frame rather than from scroll events, which an iPhone may
  // not send during the spring.
  useEffect(() => {
    if (stage !== 'refreshing' || !bouncing.current) return
    let frame = requestAnimationFrame(function follow() {
      draw()
      if (window.scrollY < 0) frame = requestAnimationFrame(follow)
    })
    return () => cancelAnimationFrame(frame)
  }, [stage])

  // Spins until the reload is in, and goes as the header's bar fades.
  useEffect(() => {
    if (stage === 'refreshing' && phase !== 'active') go('leaving')
  }, [stage, phase])

  // The gap closes with the reload in, unless it has been scrolled away:
  // closing it above the screen would shift what is being read, so it waits
  // until it is about to be seen again.
  useEffect(() => {
    if (!gap || stage === 'refreshing') return
    const close = () => {
      if (window.scrollY < GAP) setGap(false)
    }
    close()
    window.addEventListener('scroll', close, { passive: true })
    return () => window.removeEventListener('scroll', close)
  }, [gap, stage])

  useEffect(() => {
    if (stage !== 'leaving') return
    const timer = window.setTimeout(() => {
      pull.current = 0
      readyRef.current = false
      setReady(false)
      go('idle')
    }, LEAVE_MS)
    return () => window.clearTimeout(timer)
  }, [stage])

  if (!enabled) return null
  const refreshing = stage === 'refreshing'
  return (
    <>
      <div className="pull-gap md:hidden" data-open={gap || undefined} aria-hidden />
      {stage !== 'idle' && (
        <div
          ref={circle}
          className="pull-to-refresh pointer-events-none fixed inset-x-0 z-25 flex justify-center md:hidden"
          role={refreshing ? 'status' : undefined}
          aria-label={refreshing ? intl.formatMessage(messages.refreshing) : undefined}
          data-stage={stage}
          data-ready={ready || undefined}
        >
          <span className="pull-to-refresh-circle bg-background relative flex size-9 items-center justify-center rounded-full shadow-md">
            {/* A ring round the circle fills as it comes down, and is full
                where letting go refreshes; then the circle fills too. */}
            <svg className="pull-to-refresh-ring absolute inset-0 size-full" viewBox="0 0 36 36" aria-hidden>
              <circle cx="18" cy="18" r="17" />
              <circle cx="18" cy="18" r="17" />
            </svg>
            {/* The spin is the wrapper's and the pull's turn the icon's, so the
                one takes over from wherever the other had got to. It keeps
                spinning as it goes, rather than snapping back upright. */}
            <span className={cn('relative flex', (refreshing || (stage === 'leaving' && ready)) && 'animate-spin')}>
              <RefreshCw className="pull-to-refresh-icon size-4.5" />
            </span>
          </span>
        </div>
      )}
    </>
  )
}
