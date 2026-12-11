import type { ReactNode } from 'react'
import { RefreshBar } from '@/components/refresh-bar.tsx'
import { useRefreshEdge } from '@/lib/refresh.ts'

/**
 * A page's heading, as /explore has it: the title in bold, with whatever the
 * page can do on the right. The refresh bar runs in the gap under it,
 * between the heading and the content, without moving either.
 *
 * The advanced layout's columns keep `ColumnHeader`, a bar that is also the
 * handle a column is dragged by.
 */
export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  useRefreshEdge()
  return (
    <div className="relative mb-2 flex min-h-8 items-center gap-2">
      <h1 className="min-w-0 flex-1 truncate text-lg font-bold">{title}</h1>
      {children && <div className="flex shrink-0 items-center gap-1">{children}</div>}
      <RefreshBar edge className="refresh-bar-gap" />
    </div>
  )
}
