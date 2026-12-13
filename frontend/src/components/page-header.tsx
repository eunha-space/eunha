import type { ReactNode } from 'react'
import { RefreshBar } from '@/components/refresh-bar.tsx'
import { cn } from '@/lib/utils.ts'
import { useRefreshEdge } from '@/lib/refresh.ts'

/**
 * A page's heading, as /explore has it: the title in bold, with whatever the
 * page can do on the right, ruled off from the content by a line that runs
 * to the column's edges. The refresh bar runs over that line, so nothing
 * moves. A timeline right under it meets the line, as its rows meet each
 * other (see `.page-rule` in styles.css). `rule={false}` where a tab row right under it draws the line
 * instead (/explore); the bar then runs in the gap.
 *
 * The advanced layout's columns keep `ColumnHeader`, a bar that is also the
 * handle a column is dragged by.
 */
export function PageHeader({
  title,
  children,
  rule = true,
}: {
  title: string
  children?: ReactNode
  rule?: boolean
}) {
  useRefreshEdge()
  return (
    <div
      className={cn(
        'relative flex min-h-8 items-center gap-2',
        rule ? 'page-rule frame-bleed mb-3 border-b px-3 pb-2' : 'mb-2',
      )}
    >
      <h1 className="min-w-0 flex-1 truncate text-lg font-bold">{title}</h1>
      {children && <div className="flex shrink-0 items-center gap-1">{children}</div>}
      <RefreshBar edge className={rule ? undefined : 'refresh-bar-gap'} />
    </div>
  )
}
