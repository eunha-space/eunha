import { useLayoutEffect, useRef, useState } from 'react'

import type { mastodon } from '../masto.ts'
import { loadedFiles } from '@/lib/loaded-pictures.ts'
import { responsiveSource } from '@/lib/responsive-source.ts'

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
 * would otherwise take the viewport's width and load the original anyway. One
 * loaded before its post was drawn has what it was loaded with.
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

  return { ref, src: preview, ...(box ? responsiveSource(m, box) : loadedFiles(preview)) }
}
