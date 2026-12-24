import { useEffect, useRef, useState, type RefObject } from 'react'
import { useBackDismiss } from '@/hooks/use-back-dismiss.ts'
import { usePictureGestures, type ZoomSize } from '@/hooks/use-picture-gestures.ts'
import { ChevronLeft, ChevronRight, ExternalLink, Minimize, X, ZoomIn } from 'lucide-react'

import { Button } from '@/components/ui/button.tsx'
import { Skeleton } from '@/components/ui/skeleton.tsx'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog.tsx'
import { t } from '@/i18n.tsx'

export interface ViewerImage {
  id: string
  url: string
  description?: string | null
}

// `original` is the picture's own size, from its top left corner; a size is
// what two fingers or two taps left it at. Both scroll. Null fits the screen.
type Zoom = 'original' | ZoomSize | null

function ImageSlide({ image, zoom, stage, onSize, onClose }: {
  image: ViewerImage
  zoom: Zoom
  stage: RefObject<HTMLDivElement | null>
  onSize: (size: ZoomSize | null) => void
  onClose: () => void
}) {
  const picture = useRef<HTMLImageElement>(null)
  usePictureGestures(stage, picture, { fitted: zoom === null, onSize, onClose })
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  return (
    <div className={zoom === null || failed ? 'flex size-full items-center justify-center' : zoom === 'original' ? 'w-max' : 'm-auto shrink-0'}
      style={zoom === null || zoom === 'original' ? undefined : zoom}>
      {!loaded && !failed && (
        <Skeleton role="status" aria-label={t({ id: 'eunha.image_viewer.loading_image', defaultMessage: 'Loading image' })} className="pointer-events-none absolute aspect-[4/3] w-[min(80vw,40rem)] max-h-[70vh]" />
      )}
      {failed ? <p role="alert" className="p-6 text-center text-sm">{t({ id: 'eunha.image_viewer.could_not_load_this_image_you', defaultMessage: 'Could not load this image. You can try opening the original.' })}</p> : (
        <img ref={picture} src={image.url} alt={image.description || t({ id: 'eunha.image_viewer.image_attachment', defaultMessage: 'Image attachment' })}
          draggable={false} onLoad={() => setLoaded(true)} onError={() => setFailed(true)}
          className={`block origin-top-left will-change-transform ${zoom === null ? 'max-h-full max-w-full object-contain' : zoom === 'original' ? 'max-w-none' : 'size-full max-w-none'}`}
          style={{ opacity: loaded ? 1 : 0 }} />
      )}
    </div>
  )
}

/** Accessible, full-screen image gallery shared by timelines and moderation. */
export function ImageViewer({ images, selected, onSelect, onClose, returnFocus }: {
  images: ViewerImage[]
  selected: number | null
  onSelect: (index: number) => void
  onClose: () => void
  returnFocus: RefObject<HTMLElement | null>
}) {
  const [zoomed, setZoomed] = useState<{ id: string; zoom: Zoom } | null>(null)
  const touch = useRef<{ x: number; y: number } | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  // The picture stays the one it was while the viewer fades away.
  const shown = useRef(0)
  if (selected !== null) shown.current = selected
  const index = Math.min(shown.current, images.length - 1)
  const image = images[index]
  useEffect(() => {
    if (selected === null) return
    const navigate = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      event.stopPropagation()
      const next = selected + (event.key === 'ArrowRight' ? 1 : -1)
      if (next < 0 || next >= images.length) return
      setZoomed(null)
      stage.current?.scrollTo(0, 0)
      onSelect(next)
    }
    document.addEventListener('keydown', navigate, true)
    return () => document.removeEventListener('keydown', navigate, true)
  }, [selected, images.length, onSelect])
  // A back swipe closes the viewer, not the page under it.
  useBackDismiss(selected !== null, () => { setZoomed(null); onClose() })
  if (!image) return null
  const zoom = zoomed?.id === image.id ? zoomed.zoom : null
  const dismiss = () => { setZoomed(null); onClose() }
  const change = (next: number) => {
    if (next < 0 || next >= images.length) return
    setZoomed(null)
    if (stage.current) stage.current.scrollTo(0, 0)
    onSelect(next)
  }

  return (
    <Dialog open={selected !== null} onOpenChange={open => {
      if (!open) dismiss()
    }}>
      <DialogContent showCloseButton={false} initialFocus={close} finalFocus={returnFocus}
        className="dark flex h-dvh w-screen max-w-none flex-col gap-0 rounded-none bg-background p-0 text-foreground ring-0 sm:max-w-none"
        onClick={event => event.stopPropagation()}>
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
          <DialogTitle className="text-sm">
            {t({ id: 'eunha.image_viewer.position', defaultMessage: 'Image {number} of {total}' }, { number: index + 1, total: images.length })}
          </DialogTitle>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon"
              aria-label={zoom ? t({ id: 'eunha.image_viewer.fit_image_to_screen', defaultMessage: 'Fit image to screen' }) : t({ id: 'eunha.image_viewer.view_image_at_original_size', defaultMessage: 'View image at original size' })}
              onClick={() => {
                setZoomed(zoom ? null : { id: image.id, zoom: 'original' })
                stage.current?.scrollTo(0, 0)
              }}>{zoom ? <Minimize /> : <ZoomIn />}</Button>
            <Button variant="ghost" size="icon"
              aria-label={t({ id: 'eunha.image_viewer.open_original_image_in_a_new', defaultMessage: 'Open original image in a new tab' })}
              render={<a href={image.url} target="_blank" rel="noopener noreferrer" />}><ExternalLink /></Button>
            <DialogClose render={<Button ref={close} variant="ghost" size="icon" aria-label={t({ id: 'eunha.image_viewer.close_image_viewer', defaultMessage: 'Close image viewer' })} />}><X /></DialogClose>
          </div>
        </header>
        <div className="relative min-h-0 flex-1">
          {/* The browser never zooms the page from here: two fingers zoom the
              picture (`usePictureGestures`), and one scrolls it once it is zoomed. */}
          <div ref={stage} className={`absolute inset-0 overscroll-contain ${zoom ? 'touch-pan-x touch-pan-y overflow-auto' : 'touch-none overflow-hidden'} ${zoom === 'original' ? '' : 'flex p-2 sm:p-4'}`}
            onClick={event => {
              // The picture fills the screen, so the space around it stands in for a backdrop.
              if (!(event.target instanceof HTMLImageElement)) dismiss()
            }}
            onTouchStart={event => {
              const point = event.touches[0]
              touch.current = event.touches.length === 1 && point ? { x: point.clientX, y: point.clientY } : null
            }}
            onTouchCancel={() => { touch.current = null }}
            onTouchEnd={event => {
              const point = event.changedTouches[0]
              const start = touch.current
              touch.current = null
              if (zoom || !point || !start) return
              const dx = point.clientX - start.x
              if (Math.abs(dx) > 60 && Math.abs(point.clientY - start.y) < Math.abs(dx) / 2) change(index + (dx < 0 ? 1 : -1))
            }}>
            <ImageSlide key={image.id} image={image} zoom={zoom} stage={stage}
              onSize={size => setZoomed(size && { id: image.id, zoom: size })} onClose={dismiss} />
          </div>
        </div>
        <footer className="shrink-0 border-t border-border p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {images.length > 1 && <div className="mb-2 flex items-center justify-center gap-4">
            <Button size="sm" variant="ghost" aria-label={t({ id: 'eunha.image_viewer.previous_image', defaultMessage: 'Previous image' })} disabled={index === 0} onClick={() => change(index - 1)}><ChevronLeft /> {t({ id: 'lightbox.previous', defaultMessage: 'Previous' })}</Button>
            <span aria-live="polite" className="text-xs tabular-nums">{index + 1} / {images.length}</span>
            <Button size="sm" variant="ghost" aria-label={t({ id: 'eunha.image_viewer.next_image', defaultMessage: 'Next image' })} disabled={index === images.length - 1} onClick={() => change(index + 1)}>{t({ id: 'lightbox.next', defaultMessage: 'Next' })} <ChevronRight /></Button>
          </div>}
          <DialogDescription className="max-h-[20dvh] overflow-auto whitespace-pre-wrap text-center text-sm">
            {image.description || t({ id: 'eunha.image_viewer.no_image_description_provided', defaultMessage: 'No image description provided.' })}
          </DialogDescription>
        </footer>
      </DialogContent>
    </Dialog>
  )
}
