import type { ComponentProps } from 'react'
import { ChevronDown } from 'lucide-react'

import { Button } from '@/components/ui/button.tsx'
import { cn } from '@/lib/utils.ts'

// The end of a list that has more to fetch: a quiet full-width row, muted and
// centred, with a chevron saying the list goes on. An outline button there
// read as a form control left between the rows.
export function LoadMoreButton({ className, children, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      variant="ghost"
      className={cn('text-muted-foreground h-10 w-full', className)}
      {...props}
    >
      {children}
      <ChevronDown data-icon="inline-end" />
    </Button>
  )
}
