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
    <div ref={ref} className={cn('timeline-stack [&>*+*]:border-t [&>*+*]:border-border', className)}>
      {children}
    </div>
  )
}
