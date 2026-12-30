import type { mastodon } from '../masto.ts'

// One picture or video by itself is drawn in its own shape, from this tall to
// this wide, and cropped past either; several share a grid. A tall one is drawn
// narrower than the post rather than taller than this many rem, as X draws it.
const TALLEST = 3 / 4
const WIDEST = 3
export const MAX_HEIGHT = 32

/** The shape of a profile's header image, whatever the shape of the picture: it
 *  is not told, and the page would move down as it came in. */
export const PROFILE_HEADER = 'aspect-3/1 max-h-80'

export function ownShape(m: mastodon.v1.MediaAttachment): number {
  const size = m.meta?.original ?? m.meta?.small
  const aspect = size?.width && size.height ? size.width / size.height : 16 / 10
  return Math.min(WIDEST, Math.max(TALLEST, aspect))
}

/** About how large `MediaAttachments` draws one of a post's attachments in
 *  `width` pixels, for what has to know before it is drawn. */
export function mediaBox(attachments: mastodon.v1.MediaAttachment[], index: number, width: number) {
  const count = attachments.length
  if (count === 1) {
    const shape = ownShape(attachments[0])
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    const drawn = Math.min(width, MAX_HEIGHT * rem * shape)
    return { width: drawn, height: drawn / shape }
  }
  const height = (width * 9) / 16
  const tall = count === 2 || (count === 3 && index === 0)
  return { width: width / 2, height: tall ? height : height / 2 }
}
