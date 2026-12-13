// A count that rolls to its new value, up when it grew and down when it
// shrank, rather than jumping: `.count-roll` in styles.css. Drawn the first
// time as it is.
import { useState } from 'react'

import { cn } from '@/lib/utils.ts'

export function RollingCount({ value, className }: { value: number; className?: string }) {
  const [shown, setShown] = useState(value)
  const [leaving, setLeaving] = useState<number | null>(null)
  if (value !== shown) {
    setLeaving(shown)
    setShown(value)
  }
  return (
    <span className={cn('count-roll', className)} data-down={leaving !== null && leaving > shown ? '' : undefined}>
      {leaving !== null && (
        <span key={`out-${leaving}-${shown}`} data-leaving="" aria-hidden onAnimationEnd={() => setLeaving(null)}>
          {leaving}
        </span>
      )}
      <span key={shown} data-entering={leaving !== null ? '' : undefined}>
        {shown}
      </span>
    </span>
  )
}
