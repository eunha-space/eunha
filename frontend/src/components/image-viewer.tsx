import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type RefObject } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { afterOverlay, isOverlayEntry, useBackDismiss } from '@/hooks/use-back-dismiss.ts'
import { useMediaQuery } from '@/hooks/use-media-query.ts'
import { OverlayContext } from '@/hooks/use-open-page.ts'
import { usePictureGestures, type ZoomSize } from '@/hooks/use-picture-gestures.ts'
import { isClearOfEdges, useSwipe } from '@/hooks/use-swipe.ts'
import { ChevronLeft, ChevronRight, ExternalLink, MessageSquareText, Minimize, ZoomIn } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { Blurhash } from '@/components/blurhash.tsx'
import { ComposeModalAfter } from '@/components/compose-modal.tsx'
import { ConfirmProvider } from '@/components/confirm.tsx'
import { InteractionDialogProvider } from '@/components/interaction-dialog.tsx'
import { MediaCover } from '@/components/media-cover.tsx'
import { Button } from '@/components/ui/button.tsx'
import { XButton } from '@/components/ui/x-button.tsx'
import { Skeleton } from '@/components/ui/skeleton.tsx'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog.tsx'
import { ViewerPost, type PostOfMedia } from '@/components/viewer-post.tsx'
import { t } from '@/i18n.tsx'

export interface ViewerImage {
  id: string
  url: string
  description?: string | null
  /** What it is, where it is not a picture. */
  type?: 'image' | 'gifv' | 'video' | 'audio'
  previewUrl?: string | null
  blurhash?: string | null
  /** Its width over its height. */
  aspect?: number
  /** The post it is attached to, drawn beside it where there is room. */
  post?: PostOfMedia
  /** What hides it until the reader asks for it. */
  cover?: { sensitive: boolean; filteredBy: string[] }
}

/** An attachment as the viewer takes it, or null for one with nothing to show. */
export function viewerImage(m: mastodon.v1.MediaAttachment): ViewerImage | null {
  const url = m.url || m.remoteUrl || m.previewUrl
  if (!url || m.type === 'unknown') return null
  const size = m.meta?.original ?? m.meta?.small
  return {
    id: m.id,
    url,
    description: m.description,
    type: m.type,
    previewUrl: m.previewUrl,
    blurhash: m.blurhash,
    aspect: size?.width && size.height ? size.width / size.height : undefined,
  }
}

const isPicture = (image: ViewerImage) => (image.type ?? 'image') === 'image'

// The window has room for a picture with its post beside it.
const BESIDE = '(min-width: 64rem)'

// How far up a player its own controls go, where a finger going sideways moves
// through the video and not on to the next.
const CONTROLS = 64

// Let go this far across, the next one comes; or, flicked, at this speed in
// pixels a millisecond.
const ACROSS = 60
const FLICK = 0.3
// How much of the finger's way the media goes where there is no next one.
const GIVE = 0.3

/** Whether a finger here is on a player's own controls. */
function onControls(touch: Touch, target: Element | null) {
  const player = target?.closest('video, audio')
  return !!player && touch.clientY > player.getBoundingClientRect().bottom - CONTROLS
}

// The size the button, two fingers or two taps left the picture at, which
// scrolls where it is larger than the screen. Null fits the screen.
type Zoom = ZoomSize | null

function ImageSlide({ image, active, zoom, stage, toggle, onSize, onClose }: {
  image: ViewerImage
  active: boolean
  zoom: Zoom
  stage: RefObject<HTMLDivElement | null>
  toggle: RefObject<(() => void) | null>
  onSize: (size: ZoomSize | null) => void
  onClose: () => void
}) {
  const picture = useRef<HTMLImageElement>(null)
  usePictureGestures(stage, picture, { fitted: zoom === null, onSize, onClose, toggle }, active)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  return (
    <div className={zoom === null || failed ? 'flex size-full items-center justify-center' : 'm-auto shrink-0'}
      style={zoom ?? undefined}>
      {!loaded && !failed && (
        <Skeleton role="status" aria-label={t({ id: 'eunha.image_viewer.loading_image', defaultMessage: 'Loading image' })} className="pointer-events-none absolute aspect-[4/3] w-[min(80%,40rem)] max-h-[70%]" />
      )}
      {failed ? <p role="alert" className="p-6 text-center text-sm">{t({ id: 'eunha.image_viewer.could_not_load_this_image_you', defaultMessage: 'Could not load this image. You can try opening the original.' })}</p> : (
        <img ref={picture} src={image.url} alt={image.description || t({ id: 'eunha.image_viewer.image_attachment', defaultMessage: 'Image attachment' })}
          data-viewer-media="" draggable={false} onLoad={() => setLoaded(true)} onError={() => setFailed(true)}
          className={`block origin-top-left will-change-transform ${zoom === null ? 'max-h-full max-w-full object-contain' : 'size-full max-w-none'}`}
          style={{ opacity: loaded ? 1 : 0 }} />
      )}
    </div>
  )
}

// As large as the stage takes in its own shape, before any of it has loaded.
const FITTER = 'flex size-full items-center justify-center [container-type:size]'
const fitted = (aspect = 16 / 9): CSSProperties => ({
  aspectRatio: aspect,
  // i18n-ignore
  width: `min(100cqw, ${aspect * 100}cqh)`,
})

/** A video, a GIF or a sound, with the browser's own controls. */
function PlayerSlide({ image, active }: { image: ViewerImage; active: boolean }) {
  const [failed, setFailed] = useState(false)
  const player = useRef<HTMLMediaElement | null>(null)
  const gif = image.type === 'gifv'
  // Beside the one shown it waits, and stops once it is left.
  useEffect(() => {
    if (!active) player.current?.pause()
    else if (gif) void player.current?.play().catch(() => {})
  }, [active, gif])
  if (failed) {
    return (
      <div className="flex size-full items-center justify-center">
        <p role="alert" className="p-6 text-center text-sm">{t({ id: 'eunha.image_viewer.could_not_load_media', defaultMessage: 'Could not load this. You can try opening the original.' })}</p>
      </div>
    )
  }
  const shared = {
    ref: (element: HTMLMediaElement | null) => { player.current = element },
    src: image.url,
    'data-viewer-media': '',
    'aria-label': image.description || undefined,
    onError: () => setFailed(true),
  }
  if (image.type === 'audio') {
    return (
      <div className="flex size-full items-center justify-center">
        <audio {...shared} controls preload={active ? 'metadata' : 'none'} className="w-full max-w-md" />
      </div>
    )
  }
  return (
    <div className={FITTER}>
      {gif ? (
        // Opened to be seen, so it plays whatever the setting for GIFs in a
        // timeline, as in Mastodon's viewer; a press stops it.
        <video {...shared} poster={image.previewUrl ?? undefined} autoPlay={active} loop muted playsInline
          onClick={event => {
            const video = event.currentTarget
            if (video.paused) void video.play().catch(() => {})
            else video.pause()
          }}
          className="object-contain" style={fitted(image.aspect)} />
      ) : (
        <video {...shared} poster={image.previewUrl ?? undefined} controls playsInline preload={active ? 'metadata' : 'none'}
          className="object-contain" style={fitted(image.aspect)} />
      )}
    </div>
  )
}

/** What stands for hidden media, none of which is loaded, until it is asked for. */
function CoveredSlide({ image, cover, onShow }: {
  image: ViewerImage
  cover: NonNullable<ViewerImage['cover']>
  onShow: () => void
}) {
  return (
    <div className={FITTER}>
      <div data-viewer-media="" className="bg-muted relative overflow-hidden rounded-xl" style={fitted(image.aspect)}>
        {image.blurhash && <Blurhash hash={image.blurhash} className="absolute inset-0 size-full" />}
        <MediaCover {...cover} onShow={onShow} />
      </div>
    </div>
  )
}

/**
 * One of the media in its place on the track. Those beside the one shown are
 * there for a swipe to bring in, and out of reach until it has.
 */
function Slide({ image, at, active, zoom, cover, toggle, onSize, onShow, onClose }: {
  image: ViewerImage
  /** Its place in the gallery. */
  at: number
  active: boolean
  zoom: Zoom
  cover: ViewerImage['cover'] | null
  toggle: RefObject<(() => void) | null>
  onSize: (size: ZoomSize | null) => void
  onShow: () => void
  onClose: () => void
}) {
  const stage = useRef<HTMLDivElement>(null)
  return (
    // The browser never zooms the page from here: two fingers zoom the picture
    // (`usePictureGestures`), and one scrolls it once it is zoomed.
    <div ref={stage} inert={!active} aria-hidden={!active || undefined}
      className={`absolute inset-y-0 flex w-full overscroll-contain p-2 sm:p-4 ${zoom ? 'touch-pan-x touch-pan-y overflow-auto' : 'touch-none overflow-hidden'}`}
      style={{ left: `${at * 100}%` }}
      onClick={event => {
        // The picture fills the screen, so the space around it stands in for a backdrop.
        if (!(event.target as Element).closest('[data-viewer-media]')) onClose()
      }}>
      {cover ? (
        <CoveredSlide image={image} cover={cover} onShow={onShow} />
      ) : isPicture(image) ? (
        <ImageSlide image={image} active={active} zoom={zoom} stage={stage} toggle={toggle} onSize={onSize} onClose={onClose} />
      ) : (
        <PlayerSlide image={image} active={active} />
      )}
    </div>
  )
}

// Where the arrow keys are something else's than the viewer's.
const TAKES_ARROWS = 'input, textarea, select, video, audio, iframe, [contenteditable], [role="radio"], [role="slider"], [role="tab"]'

/**
 * Accessible, full-screen gallery shared by timelines, profiles and
 * moderation. Media that comes with its post has it beside it, as on X, where
 * the window is wide enough.
 */
export function ImageViewer({ images, selected, onSelect, onClose, returnFocus }: {
  images: ViewerImage[]
  selected: number | null
  onSelect: (index: number) => void
  onClose: () => void
  returnFocus: RefObject<HTMLElement | null>
}) {
  const [zoomed, setZoomed] = useState<{ id: string; zoom: Zoom } | null>(null)
  // The posts whose hidden media the reader has asked for here.
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set())
  const root = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  // How far off its place the track was as a finger took it, or null while
  // none has it.
  const caught = useRef<number | null>(null)
  const toggle = useRef<(() => void) | null>(null)
  const close = useRef<HTMLButtonElement>(null)
  const navigate = useNavigate()
  const beside = useMediaQuery(BESIDE)
  // The picture stays the one it was while the viewer fades away.
  const shown = useRef(0)
  if (selected !== null) shown.current = selected
  const index = Math.min(shown.current, images.length - 1)
  const image = images[index]
  useEffect(() => {
    if (selected === null) return
    const move = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      // With Alt or Command they are the browser's Back and Forward.
      if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
      const target = event.target
      if (target instanceof Element && target !== document.body) {
        // A menu or another window over the viewer, or someone writing a reply.
        if (!root.current?.contains(target) || target.closest(TAKES_ARROWS)) return
      }
      event.preventDefault()
      event.stopPropagation()
      const next = selected + (event.key === 'ArrowRight' ? 1 : -1)
      if (next < 0 || next >= images.length) return
      setZoomed(null)
      onSelect(next)
    }
    document.addEventListener('keydown', move, true)
    return () => document.removeEventListener('keydown', move, true)
  }, [selected, images.length, onSelect])
  // A back swipe closes the viewer, not the page under it.
  useBackDismiss(selected !== null, () => { setZoomed(null); onClose() })
  const zoom = image && zoomed?.id === image.id ? zoomed.zoom : null
  const change = (next: number) => {
    if (next < 0 || next >= images.length) return
    setZoomed(null)
    onSelect(next)
  }
  // The track rests with the one shown in the frame (`transform`), and a finger
  // moves it from there (`translate`). Let go, both glide to where it rests next.
  const letGo = () => {
    caught.current = null
    track.current?.style.removeProperty('transition')
    track.current?.style.removeProperty('translate')
  }
  useSwipe(selected !== null && images.length > 1 && !zoom, {
    onMove: moved => {
      const moving = track.current
      if (!moving || !frame.current) return
      if (caught.current === null) {
        // Taken from where it is, which may be still on its way.
        caught.current = moving.getBoundingClientRect().left - frame.current.getBoundingClientRect().left + index * frame.current.clientWidth
        moving.style.transition = 'none'
      }
      const dx = caught.current + moved
      moving.style.translate = `${images[index + (dx < 0 ? 1 : -1)] ? dx : dx * GIVE}px`
    },
    onEnd: (moved, velocity) => {
      letGo()
      const way = Math.sign(moved)
      const along = velocity * way
      if (along > FLICK || (along > -FLICK && Math.abs(moved) > ACROSS)) change(index - way)
    },
    onCancel: letGo,
  }, frame, { from: (touch, target) => isClearOfEdges(touch) && !onControls(touch, target) })
  if (!image) return null
  const dismiss = () => { setZoomed(null); onClose() }
  const { post } = image
  const picture = isPicture(image)
  // Numbered within its post: an account's media goes on for as long as there
  // is more of it.
  const siblings = images.filter(other => other.post?.status.id === post?.status.id)
  const position = { number: siblings.indexOf(image) + 1, total: siblings.length }
  const coverOf = (one: ViewerImage) => one.cover && !revealed.has(one.post?.status.id ?? one.id) ? one.cover : null
  const cover = coverOf(image)
  const caption = cover ? null : image.description
  const link = post?.linked && !beside ? `/@${post.status.account.acct}/${post.status.id}` : null
  // A link to a page of the web client goes in place of the viewer's history
  // entry, so that going back lands on the page the viewer was opened on. Taken
  // on its way down, ahead of the link's own handler, which would add an entry.
  const follow = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const anchor = (event.target as Element).closest<HTMLAnchorElement>('a[href]')
    if (!anchor || (anchor.target && anchor.target !== '_self') || anchor.origin !== window.location.origin) return
    event.preventDefault()
    void navigate(anchor.pathname + anchor.search + anchor.hash, { replace: isOverlayEntry() })
    dismiss()
  }

  return (
    // Fills the window, so the only presses outside it are on a notice over it.
    <Dialog open={selected !== null} back={false} disablePointerDismissal onOpenChange={open => {
      if (!open) dismiss()
    }}>
      <DialogContent sheet={false} showCloseButton={false} initialFocus={close} finalFocus={returnFocus}
        // Not w-screen, which counts the page's scrollbar gutter and so sets the
        // viewer off to the left, its edge out of the window.
        className="covers-page flex h-dvh w-full max-w-none gap-0 rounded-none bg-background p-0 text-foreground ring-0 sm:max-w-none"
        onClick={event => event.stopPropagation()}>
        <div ref={root} className="flex min-h-0 min-w-0 flex-1">
          <div data-slot="viewer-media" className="flex min-w-0 flex-1 flex-col bg-background text-foreground">
            <header className="flex shrink-0 items-center justify-end gap-2 border-b border-border p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
              {/* Read out and not drawn: the count between the arrows says it. */}
              <DialogTitle className="sr-only">
                {position.total > 1
                  ? picture
                    ? t({ id: 'eunha.image_viewer.position', defaultMessage: 'Image {number} of {total}' }, position)
                    : t({ id: 'eunha.image_viewer.media_position', defaultMessage: 'Media {number} of {total}' }, position)
                  : picture
                    ? t({ id: 'eunha.image_viewer.image', defaultMessage: 'Image' })
                    : t({ id: 'eunha.image_viewer.media', defaultMessage: 'Media' })}
              </DialogTitle>
              <div className="flex items-center gap-1">
                {picture && !cover && <Button variant="ghost" size="icon"
                  aria-label={zoom ? t({ id: 'eunha.image_viewer.fit_image_to_screen', defaultMessage: 'Fit image to screen' }) : t({ id: 'eunha.image_viewer.zoom_in', defaultMessage: 'Zoom in' })}
                  onClick={() => toggle.current?.()}>{zoom ? <Minimize /> : <ZoomIn />}</Button>}
                {!cover && <Button variant="ghost" size="icon"
                  aria-label={picture
                    ? t({ id: 'eunha.image_viewer.open_original_image_in_a_new', defaultMessage: 'Open original image in a new tab' })
                    : t({ id: 'eunha.image_viewer.open_original', defaultMessage: 'Open original in a new tab' })}
                  render={<a href={image.url} target="_blank" rel="noopener noreferrer" />}><ExternalLink /></Button>}
                <DialogClose render={<XButton ref={close} className="max-md:-my-0.5 pointer-coarse:after:-left-0.5" aria-label={t({ id: 'eunha.image_viewer.close_image_viewer', defaultMessage: 'Close image viewer' })} />} />
              </div>
            </header>
            <div ref={frame} className={`relative min-h-0 flex-1 overflow-clip ${zoom ? '' : 'touch-none'}`}>
              <div ref={track} className="absolute inset-0 transition-transform duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]"
                style={{ transform: `translateX(${-index * 100}%)` }}>
                {images.slice(Math.max(0, index - 1), index + 2).map(one => (
                  <Slide key={one.id} image={one} at={images.indexOf(one)} active={one === image}
                    zoom={one === image ? zoom : null} cover={coverOf(one)} toggle={toggle}
                    onSize={size => setZoomed(size && { id: one.id, zoom: size })}
                    onShow={() => {
                      setRevealed(held => new Set(held).add(one.post?.status.id ?? one.id))
                      // The button pressed is gone with the cover.
                      close.current?.focus()
                    }}
                    onClose={dismiss} />
                ))}
              </div>
            </div>
            {(images.length > 1 || caption || link) && <footer className="flex shrink-0 flex-col gap-2 border-t border-border p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]" onClickCapture={follow}>
              {images.length > 1 && <div className="flex items-center justify-center gap-4">
                <Button size="sm" variant="ghost" aria-label={t({ id: 'eunha.image_viewer.previous_image', defaultMessage: 'Previous image' })} disabled={index === 0} onClick={() => change(index - 1)}><ChevronLeft /> {t({ id: 'lightbox.previous', defaultMessage: 'Previous' })}</Button>
                {position.total > 1 && <span aria-live="polite" className="text-xs tabular-nums">{position.number} / {position.total}</span>}
                <Button size="sm" variant="ghost" aria-label={t({ id: 'eunha.image_viewer.next_image', defaultMessage: 'Next image' })} disabled={index === images.length - 1} onClick={() => change(index + 1)}>{t({ id: 'lightbox.next', defaultMessage: 'Next' })} <ChevronRight /></Button>
              </div>}
              {caption && <DialogDescription className="max-h-[20dvh] overflow-auto whitespace-pre-wrap text-center text-sm">
                {caption}
              </DialogDescription>}
              {link && <Button variant="secondary" size="sm" className="self-center no-underline" render={<Link to={link} />}>
                <MessageSquareText /> {t({ id: 'eunha.image_viewer.view_post', defaultMessage: 'View post' })}
              </Button>}
            </footer>}
          </div>
          {post && beside && (
            // Keyed, so that each post starts at its top.
            <aside key={post.status.id} aria-label={t({ id: 'eunha.status_thread.post', defaultMessage: 'Post' })}
              className="w-88 shrink-0 overflow-y-auto overscroll-contain border-l border-border xl:w-96"
              onClickCapture={follow}>
              {/* What the post opens over the page opens from in here, or once
                  the viewer has closed: a press or Escape in a window from
                  elsewhere would be the viewer's too. */}
              <OverlayContext.Provider value={dismiss}>
                <ConfirmProvider>
                  <InteractionDialogProvider>
                    <ComposeModalAfter leave={then => { afterOverlay(then); dismiss() }}>
                      <ViewerPost post={{
                        ...post,
                        onDeleted: () => {
                          const { onDeleted } = post
                          if (onDeleted) afterOverlay(onDeleted)
                        },
                      }} />
                    </ComposeModalAfter>
                  </InteractionDialogProvider>
                </ConfirmProvider>
              </OverlayContext.Provider>
            </aside>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
