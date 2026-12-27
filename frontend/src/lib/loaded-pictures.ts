// The addresses of the pictures that have loaded since the page was. One drawn
// again, or loaded before the post it is in was put on the page
// (`loadPostPictures`), is drawn at once: no letter, blurhash or fade first.
const loaded = new Set<string>()

export const pictureLoaded = (src: string | null | undefined): boolean => !!src && loaded.has(src)

export function notePictureLoaded(src: string | null | undefined) {
  if (src) loaded.add(src)
}

/** For one that failed to load after all. */
export function forgetPicture(src: string | null | undefined) {
  if (src) loaded.delete(src)
}
