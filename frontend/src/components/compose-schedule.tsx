// Scheduling a post from the composer. Mastodon's API keeps a post given
// `scheduled_at` to publish then; its own web client offers no way to set
// it, so the control and its words are eunha's.
import { useState } from 'react'
import { Clock } from 'lucide-react'

import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx'
import { currentLocale, t } from '@/i18n.tsx'

/** `ScheduledStatus::MINIMUM_OFFSET`: a post is scheduled at least five
 *  minutes ahead. */
export const MINIMUM_OFFSET_MS = 5 * 60 * 1000

/** A time as `<input type="datetime-local">` writes it, in this browser's
 *  time zone. */
export function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Why a chosen time cannot be scheduled, if it cannot. */
export function scheduleProblem(value: string, now = Date.now()): string | null {
  const at = new Date(value).getTime()
  if (Number.isNaN(at)) {
    return t({ id: 'eunha.compose_schedule.invalid', defaultMessage: 'Choose a date and time.' })
  }
  if (at < now + MINIMUM_OFFSET_MS) {
    return t({
      id: 'eunha.compose_schedule.too_soon',
      defaultMessage: 'A post can be scheduled at least five minutes ahead.',
    })
  }
  return null
}

/** When a scheduled post goes out, in words. */
export function scheduledTime(value: string | Date): string {
  return new Date(value).toLocaleString(currentLocale(), {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

export function ComposeSchedule({
  value,
  onChange,
  disabled,
}: {
  /** The time chosen, as a `datetime-local` value, or `''` to post now. */
  value: string
  onChange: (value: string) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value)
  const problem = draft ? scheduleProblem(draft) : null
  const label = t({ id: 'eunha.compose_schedule.schedule_post', defaultMessage: 'Schedule post' })

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        // A new schedule starts an hour from now.
        if (next) setDraft(value || toLocalInput(new Date(Date.now() + 60 * 60 * 1000)))
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={label}
            aria-pressed={!!value}
            className={value ? 'text-primary' : undefined}
            disabled={disabled}
          >
            <Clock />
          </Button>
        }
      />
      <PopoverContent align="start" className="w-72 gap-2">
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (problem) return
            onChange(draft)
            setOpen(false)
          }}
        >
          <label className="block space-y-1 text-sm font-medium">
            <span>{t({ id: 'eunha.compose_schedule.post_at', defaultMessage: 'Post at' })}</span>
            <Input
              type="datetime-local"
              value={draft}
              min={toLocalInput(new Date(Date.now() + MINIMUM_OFFSET_MS))}
              onChange={(event) => {
                setDraft(event.target.value)
                // Kept as it is picked: closing the popover any other way
                // than with its button would drop the time, and the post
                // would go out at once. One too soon is kept as well, and
                // refused when the post is sent.
                if (event.target.value) onChange(event.target.value)
              }}
              aria-invalid={!!problem}
              data-testid="schedule-at"
            />
          </label>
          {problem && (
            <p className="text-destructive text-xs" role="alert">
              {problem}
            </p>
          )}
          <div className="flex justify-end gap-2">
            {value && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  onChange('')
                  setOpen(false)
                }}
              >
                {t({ id: 'eunha.compose_schedule.post_now_instead', defaultMessage: 'Post now instead' })}
              </Button>
            )}
            <Button type="submit" size="sm" disabled={!draft || !!problem}>
              {t({ id: 'eunha.compose_schedule.set', defaultMessage: 'Set time' })}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}
