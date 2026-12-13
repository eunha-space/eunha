import { useLayoutEffect, useRef } from 'react'
import { useIntl } from 'react-intl'
import { cn } from '@/lib/utils.ts'
import { useRefreshEdges, useRefreshPhase, useRefreshReason } from '@/lib/refresh.ts'

/**
 * A thin mint bar while the page loads or reloads. Once the requests are in
 * it fills the rest of the way from wherever its sweep is, and fades, rather
 * than vanishing mid-sweep or going round again.
 *
 * Where it is drawn, by `at`:
 *
 *  -  `edge`: on a header's bottom line — `PageHeader`, a tab row under one
 *     (`PageTabs`), or a column's `ColumnHeader` — laid over the line so
 *     nothing moves. Every page with a title has one of these.
 *  -  `top` (the default): along the top of the reading column, for a page
 *     with no title. None of the rail's pages is one, so this is a fallback.
 */
export function RefreshBar({ at = 'top', className }: { at?: 'top' | 'edge'; className?: string }) {
  const phase = useRefreshPhase()
  const edges = useRefreshEdges()
  const reason = useRefreshReason()
  const intl = useIntl()
  const finishing = phase === 'finishing'
  const span = useRef<HTMLSpanElement>(null)
  // The fill runs on from where the sweep is when the requests come in,
  // starting as wide as the visible part of it. So the sweep is read before
  // `data-finishing` takes its animation away, and the attribute is set here
  // rather than rendered. Between sweeps nothing is showing, and the fill
  // runs from the left instead.
  useLayoutEffect(() => {
    const el = span.current
    const bar = el?.parentElement
    if (!el || !bar) return
    if (!finishing) {
      bar.removeAttribute('data-finishing')
      el.style.removeProperty('--fill-left')
      el.style.removeProperty('--fill-from')
      return
    }
    const outer = bar.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    if (outer.width) {
      const left = Math.max(0, (box.left - outer.left) / outer.width)
      const right = Math.min(1, (box.right - outer.left) / outer.width)
      if (right > left && left < 0.95) {
        el.style.setProperty('--fill-left', `${left * 100}%`)
        el.style.setProperty('--fill-from', String((right - left) / (1 - left)))
      }
    }
    bar.setAttribute('data-finishing', '')
  }, [finishing])
  if (phase === 'idle' || (at !== 'edge' && edges > 0)) return null
  return (
    <div
      // Only while it means something: a fading bar is no longer refreshing.
      role={finishing ? undefined : 'progressbar'}
      aria-hidden={finishing || undefined}
      aria-label={finishing ? undefined : reason === 'load'
        ? intl.formatMessage({ id: 'eunha.refresh.loading', defaultMessage: 'Loading' })
        : intl.formatMessage({ id: 'eunha.refresh.refreshing', defaultMessage: 'Refreshing' })}
      className={cn(at === 'top' ? 'refresh-bar' : 'refresh-bar-edge', className)}
    >
      <span ref={span} />
    </div>
  )
}
