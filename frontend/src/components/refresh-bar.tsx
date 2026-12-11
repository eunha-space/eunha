import { useIntl } from 'react-intl'
import { cn } from '@/lib/utils.ts'
import { useRefreshEdges, useRefreshing } from '@/lib/refresh.ts'

/**
 * A thin mint bar while the page reloads. `edge`: on a column header's bottom
 * border, between the header and its content, laid over the border so
 * nothing moves. Without, along the top of the reading column, shown only
 * where no column header draws one.
 */
export function RefreshBar({ edge = false, className }: { edge?: boolean; className?: string }) {
  const refreshing = useRefreshing()
  const edges = useRefreshEdges()
  const intl = useIntl()
  if (!refreshing || (!edge && edges > 0)) return null
  return (
    <div
      role="progressbar"
      aria-label={intl.formatMessage({ id: 'eunha.refresh.refreshing', defaultMessage: 'Refreshing' })}
      className={cn(edge ? 'refresh-bar-edge' : 'refresh-bar', className)}
    >
      <span />
    </div>
  )
}
