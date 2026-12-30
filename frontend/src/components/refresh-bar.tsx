import { useIntl } from 'react-intl'
import { cn } from '@/lib/utils.ts'
import { useRefreshEdges, useRefreshPhase, useRefreshReason } from '@/lib/refresh.ts'

/**
 * A thin mint bar that sweeps while the first page of a visit loads, or while
 * a page reloads. It has no end to reach: once the requests are in it fades
 * out, still sweeping.
 *
 * Where it is drawn, by `at`:
 *
 *  -  `edge`: on a header's bottom line — `PageHeader`, or a column's
 *     `ColumnHeader` — laid over the line so nothing moves. In a row of tabs
 *     (any `nav`), along its top instead, by the stylesheet's own rule: the
 *     bottom line has the current tab's bar, which this one would run into.
 *     Every page with a title has one of these.
 *  -  `top` (the default): along the top of the reading column, for a page
 *     with no title. None of the rail's pages is one, so this is a fallback.
 */
export function RefreshBar({ at = 'top', className }: { at?: 'top' | 'edge'; className?: string }) {
  const phase = useRefreshPhase()
  const edges = useRefreshEdges()
  const reason = useRefreshReason()
  const intl = useIntl()
  const finishing = phase === 'finishing'
  if (phase === 'idle' || (at !== 'edge' && edges > 0)) return null
  return (
    <div
      // Only while it means something: a fading bar is no longer refreshing.
      role={finishing ? undefined : 'progressbar'}
      aria-hidden={finishing || undefined}
      aria-label={finishing ? undefined : reason === 'load'
        ? intl.formatMessage({ id: 'eunha.refresh.loading', defaultMessage: 'Loading' })
        : intl.formatMessage({ id: 'eunha.refresh.refreshing', defaultMessage: 'Refreshing' })}
      data-finishing={finishing || undefined}
      className={cn(at === 'top' ? 'refresh-bar' : 'refresh-bar-edge', className)}
    >
      <span />
    </div>
  )
}
