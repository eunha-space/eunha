import { useState } from 'react'
import { RotateCw, X } from 'lucide-react'

import type { Upload } from '@/hooks/use-uploads.ts'
import { Button } from '@/components/ui/button.tsx'
import { cn } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

/**
 * A file on its way to the server, where its attachment will be: the picture
 * from the device, and how much of it has gone, or why it stopped, with a way
 * to send it again. `small` is a message box's, which has room for no words.
 */
export function UploadTile({ upload, small = false, onRetry, onCancel }: {
  upload: Upload
  small?: boolean
  onRetry: () => void
  onCancel: () => void
}) {
  const { file, preview, sent, error } = upload
  const percent = Math.round(sent * 100)
  const retry = t({ id: 'status.context.retry', defaultMessage: 'Retry' })
  // A kind of picture this browser does not draw.
  const [undrawn, setUndrawn] = useState(false)
  return (
    <div className={cn('bg-muted relative overflow-hidden', small ? 'size-full' : 'h-24 w-full')}>
      {preview && !undrawn ? (
        <img src={preview} alt="" onError={() => setUndrawn(true)} className="size-full object-cover opacity-50" />
      ) : !small && (
        <span className="text-muted-foreground flex size-full items-center justify-center truncate px-2 text-xs">{file.name}</span>
      )}
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 p-1 text-center text-xs">
        {error !== null ? (
          <>
            {!small && <p role="alert" className="bg-background/80 line-clamp-2 rounded-sm px-1">{error}</p>}
            <Button type="button" variant="secondary" size={small ? 'icon-sm' : 'xs'} onClick={onRetry}
              aria-label={small ? retry : undefined} title={small ? `${retry}: ${error}` : undefined}>
              <RotateCw /> {!small && retry}
            </Button>
          </>
        ) : (
          <span
            role="progressbar"
            aria-label={t({ id: 'eunha.compose.uploading', defaultMessage: 'Uploading…' })}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="bg-background/80 rounded-sm px-1 tabular-nums"
          >
            {/* All of it sent, the server is still making it ready. */}
            <span className={percent === 100 ? 'motion-safe:animate-pulse' : undefined}>{percent}%</span>
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={onCancel}
        aria-label={t({ id: 'eunha.compose.remove_attachment', defaultMessage: 'Remove attachment' })}
        className="bg-background/80 absolute top-0.5 right-0.5 rounded-sm p-0.5"
      >
        <X className={small ? 'size-3.5' : 'size-4'} />
      </button>
    </div>
  )
}
