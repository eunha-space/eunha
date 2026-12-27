import type { mastodon } from '../masto.ts'

/** The `srcSet` and `sizes` of an image drawn to fill `box`: see
 *  `useResponsiveImage`. Neither when it has only one file to offer. */
export function responsiveSource(
  m: mastodon.v1.MediaAttachment,
  box: { width: number; height: number } | null,
): { srcSet?: string; sizes?: string } {
  const original = m.url
  const originalWidth = m.meta?.original?.width
  const previewWidth = m.meta?.small?.width
  // A video's or GIF's `url` is the video, which an `<img>` cannot draw.
  const hasSizes = m.type === 'image' && !!original && !!m.previewUrl && original !== m.previewUrl &&
    typeof originalWidth === 'number' && originalWidth > 0 &&
    typeof previewWidth === 'number' && previewWidth > 0
  if (!hasSizes || !box || box.width <= 0) return {}

  const aspect = m.meta?.original?.aspect ||
    (m.meta?.original?.height ? originalWidth / m.meta.original.height : 0)
  const drawn = aspect > 0 ? Math.max(box.width, box.height * aspect) : box.width
  return {
    srcSet: `${original} ${originalWidth}w, ${m.previewUrl} ${previewWidth}w`,
    sizes: `${Math.ceil(drawn)}px`,
  }
}
