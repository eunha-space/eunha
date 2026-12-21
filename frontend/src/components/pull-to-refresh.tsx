import { useEffect, useRef, useState } from 'react'
import { defineMessages, useIntl } from 'react-intl'
import { RefreshCw } from 'lucide-react'
import { refreshPage, useRefreshPhase } from '@/lib/refresh.ts'
import { cn } from '@/lib/utils.ts'

// Pulling the page down from its top reloads it, as the rail's row for the
// page already open does (`refreshPage`). Only in the installed app: a
// browser's tab has its own pull to refresh, which reloads the whole page,
// and an installed app has none, nor a reload button.

/** How far, in CSS pixels, the circle must come down to refresh. */
export const PULL_THRESHOLD = 64
const PULL_MAX = 96
// The finger travels twice as far as the circle, so the pull has weight.
const RESISTANCE = 0.5

function isInstalledApp() {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

const messages = defineMessages({
  refreshing: { id: 'eunha.pull_to_refresh.refreshing', defaultMessage: 'Refreshing' },
})

// A drawer, dialog or menu open over the page takes the gesture for itself.
const OVERLAY = '[data-slot="sheet-content"], [role="dialog"], [role="alertdialog"], [role="menu"]'

export function PullToRefresh() {
  const intl = useIntl()
  const [enabled] = useState(isInstalledApp)
  const [pull, setPull] = useState(0)
  const pullRef = useRef(0)
  const startY = useRef<number | null>(null)
  const phase = useRefreshPhase()
  const [waiting, setWaiting] = useState(false)

  useEffect(() => {
    if (!enabled) return
    const set = (value: number) => {
      pullRef.current = value
      setPull(value)
    }
    const onStart = (event: TouchEvent) => {
      startY.current =
        event.touches.length === 1 && window.scrollY <= 0 && !document.querySelector(OVERLAY)
          ? event.touches[0].clientY
          : null
    }
    const onMove = (event: TouchEvent) => {
      if (startY.current === null) return
      const distance = event.touches[0].clientY - startY.current
      if (distance <= 0 || window.scrollY > 0) {
        startY.current = null
        set(0)
        return
      }
      set(Math.min(distance * RESISTANCE, PULL_MAX))
    }
    const onEnd = () => {
      if (startY.current !== null && pullRef.current >= PULL_THRESHOLD) {
        setWaiting(true)
        refreshPage()
      }
      startY.current = null
      set(0)
    }
    window.addEventListener('touchstart', onStart, { passive: true })
    window.addEventListener('touchmove', onMove, { passive: true })
    window.addEventListener('touchend', onEnd)
    window.addEventListener('touchcancel', onEnd)
    // The page no longer bounces at its top, so the circle is what moves.
    document.documentElement.dataset.pullToRefresh = ''
    return () => {
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchmove', onMove)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', onEnd)
      delete document.documentElement.dataset.pullToRefresh
    }
  }, [enabled])

  // Spins until the reload is in.
  useEffect(() => {
    if (waiting && phase === 'idle') setWaiting(false)
  }, [waiting, phase])

  if (!enabled || (pull === 0 && !waiting)) return null
  const offset = waiting ? PULL_THRESHOLD : pull
  const ready = pull >= PULL_THRESHOLD
  return (
    <div
      className="pull-to-refresh pointer-events-none fixed inset-x-0 z-40 flex justify-center md:hidden"
      style={{ top: `calc(var(--mobile-header-height, 0px) - 2.5rem + ${offset}px)` }}
      role={waiting ? 'status' : undefined}
      aria-label={waiting ? intl.formatMessage(messages.refreshing) : undefined}
      data-ready={ready || waiting ? '' : undefined}
    >
      <span className="bg-background flex size-9 items-center justify-center rounded-full border shadow-md">
        <RefreshCw
          className={cn('text-muted-foreground size-4.5', (ready || waiting) && 'text-primary', waiting && 'animate-spin')}
          style={waiting ? undefined : { transform: `rotate(${(pull / PULL_THRESHOLD) * 270}deg)`, opacity: Math.min(1, pull / PULL_THRESHOLD) }}
        />
      </span>
    </div>
  )
}
