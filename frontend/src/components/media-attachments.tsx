import { useRef, useState } from 'react'

import type { mastodon } from '../masto.ts'
import { mediaShownByDefault, useReadingPreferences } from '../reading-preferences.ts'
import { Blurhash } from '@/components/blurhash.tsx'
import { useResponsiveImage } from '@/hooks/use-responsive-image.ts'
import { Button } from '@/components/ui/button.tsx'
import { ImageViewer, viewerImage } from '@/components/image-viewer.tsx'
import { MediaCover } from '@/components/media-cover.tsx'
import type { PostOfMedia } from '@/components/viewer-post.tsx'
import { motionReduced } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

// Pictures that have loaded since the page was: drawn again, one shows as it
// arrives instead of fading in once more.
const loadedPictures = new Set<string>()

function ImageItem({ m, onOpen, disabled }: {
  m: mastodon.v1.MediaAttachment
  onOpen: (trigger: HTMLButtonElement) => void
  disabled: boolean
}) {
  const picture = m.previewUrl || m.url || m.remoteUrl
  const [loadedBefore] = useState(() => !!picture && loadedPictures.has(picture))
  const [loaded, setLoaded] = useState(loadedBefore)
  // The blurhash stays under the image until it has faded in over it, so
  // the one blurs into the other; a transparent image then loses it.
  const [settled, setSettled] = useState(false)
  const { ref, src: preview, srcSet, sizes } = useResponsiveImage<HTMLImageElement>(m)
  const full = m.url || m.remoteUrl || preview

  return (
    <Button variant="ghost" disabled={disabled || !full}
      aria-label={m.description ? t({ id: 'eunha.media_attachments.view_image', defaultMessage: 'View image: {description}' }, { description: m.description }) : t({ id: 'eunha.media_attachments.view_image_attachment', defaultMessage: 'View image attachment' })}
      data-media-open=""
      onClick={event => onOpen(event.currentTarget)}
      className="relative block h-full w-full overflow-hidden rounded-none p-0">
      {m.blurhash && !settled && (
        <Blurhash hash={m.blurhash} className="absolute inset-0 h-full w-full" />
      )}
      <img
        ref={ref}
        src={preview || full}
        srcSet={srcSet}
        sizes={sizes}
        alt={m.description ?? ''}
        title={m.description ?? undefined}
        loading="lazy"
        onLoad={() => {
          setLoaded(true)
          if (picture) loadedPictures.add(picture)
          // No transition runs to end when motion is reduced, or when there
          // was none to run.
          if (loadedBefore || motionReduced()) setSettled(true)
        }}
        onTransitionEnd={() => setSettled(true)}
        className={cn(
          'relative h-full w-full object-cover transition-opacity duration-200',
          !loaded && 'opacity-0',
        )}
      />
    </Button>
  )
}

// Mastodon's `MediaGalleryItem`: a GIF plays by itself only when GIFs
// auto-play, and otherwise while the pointer is over it, starting again from
// the top each time.
function GifvItem({ m, autoPlay }: { m: mastodon.v1.MediaAttachment; autoPlay: boolean }) {
  return (
    <video
      src={m.url ?? undefined}
      poster={m.previewUrl}
      aria-label={m.description ?? undefined}
      title={m.description ?? undefined}
      autoPlay={autoPlay}
      loop
      muted
      playsInline
      onMouseEnter={autoPlay ? undefined : (event) => void event.currentTarget.play().catch(() => {})}
      onMouseLeave={autoPlay ? undefined : (event) => {
        event.currentTarget.pause()
        event.currentTarget.currentTime = 0
      }}
      className="h-full w-full object-cover"
    />
  )
}

function MediaItem({ m, onOpen, disabled }: {
  m: mastodon.v1.MediaAttachment
  onOpen: (trigger: HTMLButtonElement) => void
  disabled: boolean
}) {
  const { autoPlayGif } = useReadingPreferences()
  const preview = m.previewUrl || m.url || ''
  const full = m.url || m.remoteUrl || preview

  switch (m.type) {
    case 'image':
      return <ImageItem m={m} onOpen={onOpen} disabled={disabled} />
    case 'gifv':
      // Hidden media does not play behind its cover, whatever the setting.
      // Keyed so that revealing it mounts a player that starts by itself.
      return (
        <GifvItem key={String(autoPlayGif && !disabled)} m={m}
          autoPlay={autoPlayGif && !disabled} />
      )
    case 'video':
      return (
        <video
          src={m.url ?? undefined}
          poster={m.previewUrl}
          controls
          preload="none"
          className="h-full w-full object-cover"
        />
      )
    case 'audio':
      return <audio src={m.url ?? undefined} controls className="w-full" />
    default:
      return (
        <a
          href={full ?? undefined}
          target="_blank"
          rel="noreferrer"
          className="text-accent block p-3 text-sm underline"
        >
          {m.description || t({ id: 'eunha.media_attachments.attachment', defaultMessage: 'Attachment' })}
        </a>
      )
  }
}

// One picture or video by itself is drawn in its own shape, from this tall to
// this wide, and cropped past either; several share a grid. A tall one is drawn
// narrower than the post rather than taller than this many rem, as X draws it.
const TALLEST = 3 / 4
const WIDEST = 3
const MAX_HEIGHT = 32

function ownShape(m: mastodon.v1.MediaAttachment): number {
  const size = m.meta?.original ?? m.meta?.small
  const aspect = size?.width && size.height ? size.width / size.height : 16 / 10
  return Math.min(WIDEST, Math.max(TALLEST, aspect))
}

export function MediaAttachments({
  attachments,
  sensitive = false,
  filteredBy = [],
  post,
}: {
  attachments: mastodon.v1.MediaAttachment[]
  sensitive?: boolean
  // The titles of the custom filters that blur this post's media here. They
  // hide it whatever the media display setting says.
  filteredBy?: string[]
  // The post they are attached to, for the viewer to draw beside them.
  post?: PostOfMedia
}) {
  // Whether the media starts shown follows the account's media display
  // setting, as Mastodon's `defaultMediaVisibility` does; the cover's button
  // and the Hide button then toggle it for this post. Hide is offered only
  // where there is a reason to: media that is sensitive or filtered, or that
  // starts hidden.
  const shownByDefault = mediaShownByDefault(
    useReadingPreferences(),
    sensitive,
    filteredBy.length > 0,
  )
  const [revealed, setRevealed] = useState(shownByDefault)
  // A change to the setting, or to the post, starts the media over from it,
  // as Mastodon's `useRevealedMedia` does when its inputs change.
  const [shownBefore, setShownBefore] = useState(shownByDefault)
  if (shownBefore !== shownByDefault) {
    setShownBefore(shownByDefault)
    setRevealed(shownByDefault)
  }
  const [selected, setSelected] = useState<number | null>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  // The post as it was left in the viewer, for when it is opened again; a card
  // around these keeps it as well (`onChange`), and a quoted post has none.
  const [status, setStatus] = useState(post?.status)
  const [statusBefore, setStatusBefore] = useState(post?.status)
  if (statusBefore !== post?.status) {
    setStatusBefore(post?.status)
    setStatus(post?.status)
  }
  const beside = post && status && {
    ...post,
    status,
    onChange: (next: mastodon.v1.Status) => {
      setStatus(next)
      post.onChange?.(next)
    },
  }
  const images = attachments.flatMap(m => {
    const image = m.type === 'image' && viewerImage(m)
    return image ? [{ ...image, post: beside }] : []
  })
  if (attachments.length === 0) return null

  const count = attachments.length
  const allVisual = attachments.every(
    (m) => m.type !== 'audio' && m.type !== 'unknown',
  )

  const shape = allVisual && count === 1 ? ownShape(attachments[0]) : null
  const hideable = sensitive || filteredBy.length > 0 || !shownByDefault

  return (
    <div className="relative mt-2" style={shape ? { maxWidth: `${MAX_HEIGHT * shape}rem` } : undefined}>
      <div
        style={shape ? { aspectRatio: shape } : undefined}
        className={cn(
          'gap-1 overflow-hidden rounded-xl',
          allVisual
            ? cn(
                'grid',
                count > 1 && 'aspect-[16/9]',
                count === 1 ? 'grid-cols-1' : 'grid-cols-2',
                count >= 3 && 'grid-rows-2',
              )
            : 'flex flex-col',
          !revealed && 'pointer-events-none',
        )}
      >
        {attachments.map((m, i) => {
          const visual = m.type !== 'audio' && m.type !== 'unknown'
          return (
            <div
              key={m.id}
              className={cn(
                'bg-muted overflow-hidden',
                allVisual && visual && 'h-full w-full',
                // 3-up layout: first image spans the full-height left column
                count === 3 && i === 0 && 'row-span-2',
                !revealed && 'relative',
              )}
            >
              {/* Mastodon draws hidden media as its blurhash and loads none
                  of it until it is shown. */}
              {revealed ? (
                <MediaItem m={m} disabled={false} onOpen={trigger => {
                  const index = images.findIndex(image => image.id === m.id)
                  if (index < 0) return
                  returnFocus.current = trigger
                  setSelected(index)
                }} />
              ) : m.blurhash && visual ? (
                <Blurhash hash={m.blurhash} className="absolute inset-0 h-full w-full" />
              ) : (
                <div className={cn(!allVisual && 'h-12')} />
              )}
            </div>
          )
        })}
      </div>
      <ImageViewer images={images} selected={revealed ? selected : null} onSelect={setSelected}
        onClose={() => setSelected(null)} returnFocus={returnFocus} />
      {revealed ? (
        hideable && (
          <Button
            variant="secondary"
            size="xs"
            onClick={() => setRevealed(false)}
            className="bg-background/85 absolute top-2 left-2"
          >
            {t({ id: 'media_gallery.hide', defaultMessage: 'Hide' })}
          </Button>
        )
      ) : (
        <MediaCover sensitive={sensitive} filteredBy={filteredBy} onShow={() => setRevealed(true)} />
      )}
    </div>
  )
}
