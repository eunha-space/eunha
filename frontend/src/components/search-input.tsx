import { useRef, type ComponentPropsWithoutRef, type FormEvent } from 'react'

import { Input } from '@/components/ui/input.tsx'
import { XButton } from '@/components/ui/x-button.tsx'
import { keyboardIsOnScreen } from '@/lib/keyboard.ts'
import { cn } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

/**
 * Around every box to search or filter with. Enter searches, and on a phone
 * puts the keyboard away, off what was found. A box that filters as it is typed
 * in has no `onSearch`: there Enter does only that.
 *
 * Not around one where Enter picks from a list or adds to one and typing goes
 * on, such as a new message's recipients.
 */
export function SearchForm({
  onSearch,
  ...props
}: Omit<ComponentPropsWithoutRef<'form'>, 'onSubmit' | 'role'> & { onSearch?: () => void }) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    // In a popover, not also the form that has it open.
    event.stopPropagation()
    const field = document.activeElement
    if (keyboardIsOnScreen() && field instanceof HTMLElement && event.currentTarget.contains(field)) field.blur()
    onSearch?.()
  }
  return <form role="search" onSubmit={submit} {...props} />
}

/** A box to search or filter with, which goes in a `SearchForm`, and in it,
 *  once something is typed, the X that empties it, in place of the browser's
 *  own. */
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
        enterKeyHint="search"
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
