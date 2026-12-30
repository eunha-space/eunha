import { useRef, type ComponentPropsWithoutRef } from 'react'

import { Input } from '@/components/ui/input.tsx'
import { XButton } from '@/components/ui/x-button.tsx'
import { cn } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

/** A box to search or filter with, and in it, once something is typed, the X
 *  that empties it, in place of the browser's own. */
export function SearchInput({
  value,
  onValueChange,
  className,
  ...props
}: Omit<ComponentPropsWithoutRef<typeof Input>, 'value' | 'onChange' | 'className'> & {
  value: string
  onValueChange: (value: string) => void
  className?: string
}) {
  const field = useRef<HTMLInputElement>(null)
  return (
    <div className="relative">
      <Input
        ref={field}
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        className={cn('own-clear', value && 'pr-9', className)}
        {...props}
      />
      {value && (
        <ClearButton
          className="absolute inset-y-0 right-1.5 my-auto"
          onClick={() => {
            onValueChange('')
            field.current?.focus()
          }}
        />
      )}
    </div>
  )
}

/** The X alone, for a search box that is drawn some other way. */
export function ClearButton({ className, onClick }: { className?: string; onClick: () => void }) {
  const label = t({ id: 'emoji_button.clear', defaultMessage: 'Clear' })
  return <XButton size="field" aria-label={label} title={label} className={className} onClick={onClick} />
}
