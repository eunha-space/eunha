import { useLayoutEffect, useRef, useState } from 'react'

import type { mastodon } from '../masto.ts'

/**
 * Mastodon's `MediaGalleryItem` offers the browser an image's original
 * beside its small style, each with its width, and says how wide it is
 * drawn, so a high-density screen gets the original rather than the small
 * style stretched. The small style is at most 230,400 pixels (640×360 at
 * 16:9), too few for a column-wide image on a 2× or 3× screen.
 *
 * Unlike Mastodon, which gives the box's width, `sizes` here is the width
 * the image is drawn at after `object-cover`: a wide image in a square or
 * tall box is scaled to the box's height and drawn wider than the box.
 *
 * Until the element has been measured there is no `srcSet`, as the browser
 * would otherwise take the viewport's width and load the original anyway.
 */
export function useResponsiveImage<T extends HTMLElement>(
  m: mastodon.v1.MediaAttachment,
) {
  const ref = useRef<T>(null)
  const [box, setBox] = useState<{ width: number; height: number } | null>(null)

  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const measure = () => {
      const { width, height } = node.getBoundingClientRect()
      setBox(old =>
        old && old.width === width && old.height === height ? old : { width, height },
      )
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const preview = m.previewUrl || m.url || ''
  const original = m.url
  const originalWidth = m.meta?.original?.width
  const previewWidth = m.meta?.small?.width
  // A video's or GIF's `url` is the video, which an `<img>` cannot draw.
  const hasSizes = m.type === 'image' && !!original && !!m.previewUrl && original !== m.previewUrl &&
    typeof originalWidth === 'number' && originalWidth > 0 &&
    typeof previewWidth === 'number' && previewWidth > 0

  let srcSet: string | undefined
  let sizes: string | undefined
  if (hasSizes && box && box.width > 0) {
    const aspect = m.meta?.original?.aspect ||
      (m.meta?.original?.height ? originalWidth / m.meta.original.height : 0)
    const drawn = aspect > 0 ? Math.max(box.width, box.height * aspect) : box.width
    srcSet = `${original} ${originalWidth}w, ${m.previewUrl} ${previewWidth}w`
    sizes = `${Math.ceil(drawn)}px`
  }

  return { ref, src: preview, srcSet, sizes }
}
