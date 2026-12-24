import type { ReactNode, Ref } from 'react'

import { cn } from '@/lib/utils.ts'

export function TimelineStack({
  children,
  className,
  ref,
}: {
  children: ReactNode
  className?: string
  ref?: Ref<HTMLDivElement>
}) {
  return (
    // A row whose posts are all gone, deleted or by someone just muted, leaves
    // no line behind.
    <div ref={ref} className={cn('timeline-stack [&>*+*]:border-t [&>*+*]:border-border [&>*:empty]:hidden', className)}>
      {children}
    </div>
  )
}
