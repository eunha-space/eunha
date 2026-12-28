import { EyeOff } from 'lucide-react'

import { cn } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

/** Mastodon's `SpoilerButton`: what hid the media, then how to show it. It
 *  fills whatever it is put in. `compact` is for a thumbnail, with room for
 *  only an icon: the words are its title and what a screen reader says. */
export function MediaCover({ sensitive, filteredBy, onShow, compact = false }: {
  sensitive: boolean
  filteredBy: string[]
  onShow: () => void
  compact?: boolean
}) {
  const reason = filteredBy.length > 0
    ? t({ id: 'eunha.media_attachments.matches_filter', defaultMessage: 'Matches filter “{filters}”' }, { filters: filteredBy.join(', ') })
    : sensitive
      ? t({ id: 'status.sensitive_warning', defaultMessage: 'Sensitive content' })
      : t({ id: 'status.media_hidden', defaultMessage: 'Media hidden' })
  return (
    <button
      type="button"
      onClick={onShow}
      title={compact ? reason : undefined}
      className="absolute inset-0 flex items-center justify-center"
    >
      {compact && (
        <span className="bg-background/85 rounded-md p-1.5">
          <EyeOff className="size-4" />
        </span>
      )}
      <span className={cn(compact ? 'sr-only' : 'bg-background/85 flex flex-col items-center rounded-md px-3 py-1.5 text-sm')}>
        <span className="font-medium">{reason}</span>{' '}
        <span className="text-muted-foreground text-xs">{t({ id: 'status.media.show', defaultMessage: 'Click to show' })}</span>
      </span>
    </button>
  )
}
