import { useRef, type ComponentProps, type ReactNode } from 'react'
import { Plus, SmilePlus } from 'lucide-react'

import { EmojiPicker } from '@/components/emoji-picker.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx'
import { LIKE } from '@/lib/own-reaction.ts'
import { cn } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

// What chat apps offer first, the like among them.
const QUICK = [LIKE, '👍', '😂', '😮', '😢', '🙏']

/**
 * Reacting to a message: a few emoji in a row, and the whole picker behind the
 * last button. The button beside the message opens it, or a finger held on the
 * message, which opens it at `anchor`, where the finger is, with what else can
 * be done to the message (`children`) under the emoji. On a touch screen the
 * button is there only for a screen reader, so the bubble keeps the room.
 *
 * `own` is the emoji the reader reacted with, which choosing again takes back.
 */
export function MessageReact({
  own,
  open,
  onOpenChange,
  anchor,
  disabled,
  onReact,
  children,
}: {
  own: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  anchor?: ComponentProps<typeof PopoverContent>['anchor']
  disabled?: boolean
  /** Handed a Unicode emoji, or a custom one's shortcode. */
  onReact: (emoji: string) => void
  children?: ReactNode
}) {
  const popup = useRef<HTMLDivElement>(null)
  const label = t({ id: 'eunha.reactions.react', defaultMessage: 'React' })
  const more = t({ id: 'eunha.reactions.more', defaultMessage: 'More emoji' })
  const pick = (emoji: string) => {
    onOpenChange(false)
    onReact(emoji)
  }
  return (
    <Popover open={open} onOpenChange={(next) => onOpenChange(next)}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            title={label}
            className="pointer-coarse:sr-only"
          >
            <SmilePlus />
          </Button>
        }
      />
      <PopoverContent
        side="top"
        sideOffset={anchor ? 16 : 4}
        anchor={anchor}
        aria-label={label}
        ref={popup}
        // Under a finger no one emoji is picked out.
        initialFocus={anchor ? popup : undefined}
        // Replying has the focus go to the box, and stay there.
        finalFocus={anchor ? false : undefined}
        className={cn('w-auto gap-0 p-1', anchor ? 'rounded-2xl' : 'rounded-full')}
      >
        <div className="flex gap-0.5">
        {QUICK.map((emoji) => (
          <Button
            key={emoji}
            variant="ghost"
            size="icon-lg"
            disabled={disabled}
            aria-pressed={own === emoji}
            onClick={() => pick(emoji)}
            className={cn('rounded-full text-xl', own === emoji && 'bg-primary/15')}
          >
            {emoji}
          </Button>
        ))}
        <EmojiPicker
          label={more}
          trigger={
            <Button
              variant="ghost"
              size="icon-lg"
              aria-label={more}
              title={more}
              disabled={disabled}
              className="text-muted-foreground rounded-full"
            >
              <Plus />
            </Button>
          }
          onPick={(picked) => pick(picked.type === 'custom' ? picked.shortcode : picked.native)}
        />
        </div>
        {anchor && children && <div className="mt-1 flex flex-col border-t pt-1">{children}</div>}
      </PopoverContent>
    </Popover>
  )
}
