import { useContext, useRef, useState } from 'react'
import { EyeOff, Play } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { mediaShownByDefault, useReadingPreferences } from '../reading-preferences.ts'
import { Blurhash } from '@/components/blurhash.tsx'
import { useResponsiveImage } from '@/hooks/use-responsive-image.ts'
import { Button } from '@/components/ui/button.tsx'
import { ImageViewer, viewerImage } from '@/components/image-viewer.tsx'
import { MediaCover } from '@/components/media-cover.tsx'
import type { PostOfMedia } from '@/components/viewer-post.tsx'
import { loadingFor, notePictureLoaded, pictureLoaded } from '@/lib/loaded-pictures.ts'
import { MAX_HEIGHT, ownShape } from '@/lib/media-shape.ts'
import { motionReduced } from '@/lib/motion.ts'
import { PeekContext } from '@/lib/resume.ts'
import { cn } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

function ImageItem({ m, onOpen, disabled }: {
  m: mastodon.v1.MediaAttachment
  onOpen: (trigger: HTMLButtonElement) => void
  disabled: boolean
}) {
  const picture = m.previewUrl || m.url || m.remoteUrl
  // Then it shows as it arrives instead of fading in.
  const [loadedBefore] = useState(() => pictureLoaded(picture))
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
        loading={loadedBefore ? 'eager' : 'lazy'}
        // Safari would otherwise draw it a moment after what is around it.
        decoding={loadedBefore ? 'sync' : undefined}
        onLoad={() => {
          setLoaded(true)
          notePictureLoaded(picture)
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
// the top each time. Its still is a picture of its own under it, there from
// the first frame, which a video's poster is not; in a timeline that is only
// beside the page's (`useBeside`) it is all there is.
function GifvItem({ m, autoPlay }: { m: mastodon.v1.MediaAttachment; autoPlay: boolean }) {
  const still = !!useContext(PeekContext)?.still
  const [loading] = useState(() => loadingFor(m.previewUrl))
  return (
    <div className="relative h-full w-full">
      {m.previewUrl && (
        <img src={m.previewUrl} alt="" aria-hidden draggable={false} {...loading}
          className="absolute inset-0 h-full w-full object-cover" />
      )}
      {!still && (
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
          className="relative h-full w-full object-cover"
        />
      )}
    </div>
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

// A video or GIF as a thumbnail: a still of it, which the viewer plays.
function VideoThumbnail({ m, onOpen }: {
  m: mastodon.v1.MediaAttachment
  onOpen: (trigger: HTMLButtonElement) => void
}) {
  const [loading] = useState(() => loadingFor(m.previewUrl))
  return (
    <Button variant="ghost" aria-label={t({ id: 'video.play', defaultMessage: 'Play' })}
      title={m.description ?? undefined}
      data-media-open=""
      onClick={event => onOpen(event.currentTarget)}
      className="relative block h-full w-full overflow-hidden rounded-none p-0">
      {m.blurhash && <Blurhash hash={m.blurhash} className="absolute inset-0 h-full w-full" />}
      {m.previewUrl && (
        <img src={m.previewUrl} alt={m.description ?? ''} {...loading}
          className="relative h-full w-full object-cover" />
      )}
      <span className="absolute inset-0 flex items-center justify-center">
        <span className="bg-background/85 text-foreground rounded-full p-1.5">
          <Play className="size-4 fill-current" />
        </span>
      </span>
    </Button>
  )
}

/** Whether all of a post's media can be seen, and so drawn as a thumbnail:
 *  sound needs its player, and an unknown file its link. */
export function hasThumbnail(attachments: mastodon.v1.MediaAttachment[]): boolean {
  return attachments.length > 0 &&
    attachments.every((m) => m.type !== 'audio' && m.type !== 'unknown')
}

export function MediaAttachments({
  attachments,
  sensitive = false,
  filteredBy = [],
  post,
  thumbnail = false,
}: {
  attachments: mastodon.v1.MediaAttachment[]
  sensitive?: boolean
  // The titles of the custom filters that blur this post's media here. They
  // hide it whatever the media display setting says.
  filteredBy?: string[]
  // The post they are attached to, for the viewer to draw beside them.
  post?: PostOfMedia
  // Only a small square of the first, with how many more there are, for where
  // the post is not what the reader came to look at. Media with something that
  // cannot be seen (`hasThumbnail`) is drawn in full all the same.
  thumbnail?: boolean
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
    // A thumbnail has no player of its own, so the viewer plays its videos.
    const image = (m.type === 'image' || thumbnail) && viewerImage(m)
    return image ? [{ ...image, post: beside }] : []
  })
  if (attachments.length === 0) return null

  const count = attachments.length
  const allVisual = hasThumbnail(attachments)

  const shape = allVisual && count === 1 ? ownShape(attachments[0]) : null
  const hideable = sensitive || filteredBy.length > 0 || !shownByDefault
  const open = (m: mastodon.v1.MediaAttachment, trigger: HTMLButtonElement) => {
    const index = images.findIndex(image => image.id === m.id)
    if (index < 0) return
    returnFocus.current = trigger
    setSelected(index)
  }
  const viewer = (
    <ImageViewer images={images} selected={revealed ? selected : null} onSelect={setSelected}
      onClose={() => setSelected(null)} returnFocus={returnFocus} />
  )

  if (thumbnail && allVisual) {
    const first = attachments[0]
    return (
      <div data-testid="media-thumbnail" className="bg-muted relative size-20 shrink-0 overflow-hidden rounded-xl">
        {!revealed ? (
          first.blurhash && <Blurhash hash={first.blurhash} className="absolute inset-0 h-full w-full" />
        ) : first.type === 'image' ? (
          <ImageItem m={first} disabled={false} onOpen={trigger => open(first, trigger)} />
        ) : (
          <VideoThumbnail m={first} onOpen={trigger => open(first, trigger)} />
        )}
        {viewer}
        {!revealed && (
          <MediaCover compact sensitive={sensitive} filteredBy={filteredBy} onShow={() => setRevealed(true)} />
        )}
        {revealed && hideable && (
          <Button
            variant="secondary"
            size="icon-xs"
            onClick={() => setRevealed(false)}
            aria-label={t({ id: 'media_gallery.hide', defaultMessage: 'Hide' })}
            title={t({ id: 'media_gallery.hide', defaultMessage: 'Hide' })}
            className="bg-background/85 absolute top-1 left-1"
          >
            <EyeOff />
          </Button>
        )}
        {count > 1 && (
          <span className="bg-background/85 pointer-events-none absolute right-1 bottom-1 rounded-md px-1.5 text-xs font-medium">
            +{count - 1}
          </span>
        )}
      </div>
    )
  }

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
                <MediaItem m={m} disabled={false} onOpen={trigger => open(m, trigger)} />
              ) : m.blurhash && visual ? (
                <Blurhash hash={m.blurhash} className="absolute inset-0 h-full w-full" />
              ) : (
                <div className={cn(!allVisual && 'h-12')} />
              )}
            </div>
          )
        })}
      </div>
      {viewer}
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
