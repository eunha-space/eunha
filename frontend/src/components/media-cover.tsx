import { t } from '@/i18n.tsx'

/** Mastodon's `SpoilerButton`: what hid the media, then how to show it. It
 *  fills whatever it is put in. */
export function MediaCover({ sensitive, filteredBy, onShow }: {
  sensitive: boolean
  filteredBy: string[]
  onShow: () => void
}) {
  return (
    <button
      type="button"
      onClick={onShow}
      className="absolute inset-0 flex items-center justify-center"
    >
      <span className="bg-background/85 flex flex-col items-center rounded-md px-3 py-1.5 text-sm">
        <span className="font-medium">
          {filteredBy.length > 0
            ? t({ id: 'eunha.media_attachments.matches_filter', defaultMessage: 'Matches filter “{filters}”' }, { filters: filteredBy.join(', ') })
            : sensitive
              ? t({ id: 'status.sensitive_warning', defaultMessage: 'Sensitive content' })
              : t({ id: 'status.media_hidden', defaultMessage: 'Media hidden' })}
        </span>
        <span className="text-muted-foreground text-xs">{t({ id: 'status.media.show', defaultMessage: 'Click to show' })}</span>
      </span>
    </button>
  )
}
