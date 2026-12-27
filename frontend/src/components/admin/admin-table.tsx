import type { ComponentProps, ReactNode } from 'react'

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table.tsx'
import { calendarDay } from '@/lib/date.ts'
import { cn } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'
import { formatDate } from '@/components/admin/admin-common.tsx'

/**
 * A moderation list as a compact table, one line to an entry, so that a long
 * one can be read down. The last column is for each row's buttons, and its
 * heading is only for screen readers. What it shows follows its own width, not
 * the window's, which the sidebar takes a share of.
 */
export function AdminTable({
  columns,
  actions = true,
  children,
}: {
  columns: { label: string; className?: string }[]
  actions?: boolean
  children: ReactNode
}) {
  return (
    <div className="@container rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {columns.map((c) => (
              <TableHead key={c.label} className={cn('text-muted-foreground h-8 text-xs first:pl-3 last:pr-3', c.className)}>
                {c.label}
              </TableHead>
            ))}
            {actions && (
              <TableHead className="h-8">
                <span className="sr-only">{t({ id: 'eunha.shortcuts.actions', defaultMessage: 'Actions' })}</span>
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>{children}</TableBody>
      </Table>
    </div>
  )
}

export function AdminCell({ className, ...props }: ComponentProps<typeof TableCell>) {
  return <TableCell className={cn('py-1 first:pl-3 last:pr-3', className)} {...props} />
}

/**
 * What the row is about. Where it is narrow, as on a phone, there is room for only this and the buttons,
 * so there `below` says under the name what the columns left out would have.
 */
export function AdminNameCell({ className, below, children }: { className?: string; below?: ReactNode; children: ReactNode }) {
  return (
    <AdminCell className="whitespace-normal">
      <div className={cn('font-medium wrap-anywhere @2xl:w-max @2xl:max-w-48 @3xl:max-w-52', className)}>{children}</div>
      {below && <div className="text-muted-foreground flex flex-wrap items-center gap-1 text-xs wrap-anywhere @2xl:hidden">{below}</div>}
    </AdminCell>
  )
}

/** The day, with the time on hover; left out where there is little room. */
export function AdminDateCell({ value }: { value: string }) {
  return (
    <AdminCell className="text-muted-foreground hidden text-xs tabular-nums @3xl:table-cell">
      <time dateTime={value} title={formatDate(value)}>{calendarDay(value)}</time>
    </AdminCell>
  )
}

export function AdminActionsCell({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <AdminCell>
      <div className={cn('flex justify-end gap-1.5', className)}>{children}</div>
    </AdminCell>
  )
}
