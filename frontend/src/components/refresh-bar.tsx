import { useIntl } from 'react-intl'
import { useRefreshing } from '@/lib/refresh.ts'

/** A thin mint bar across the top of the reading column while it reloads. */
export function RefreshBar() {
  const refreshing = useRefreshing()
  const intl = useIntl()
  if (!refreshing) return null
  return (
    <div
      role="progressbar"
      aria-label={intl.formatMessage({ id: 'eunha.refresh.refreshing', defaultMessage: 'Refreshing' })}
      className="refresh-bar"
    >
      <span />
    </div>
  )
}
