// The addresses of the pictures that have loaded since the page was. One drawn
// again, or loaded before the post it is in was put on the page
// (`loadPostPictures`), is drawn at once: no letter, blurhash or fade first.
const loaded = new Set<string>()
// Those of them loaded ahead with a choice of files, and that choice.
type Files = { srcSet?: string; sizes?: string }
const choices = new Map<string, Files>()

export const pictureLoaded = (src: string | null | undefined): boolean => !!src && loaded.has(src)

export function notePictureLoaded(src: string | null | undefined, files?: Files) {
  if (!src) return
  loaded.add(src)
  if (files?.srcSet) choices.set(src, files)
}

/** What `src` was loaded with ahead of being drawn, so that the first time it
 *  is drawn is with the file that is here. */
export const loadedFiles = (src: string | null | undefined): Files | undefined => (src ? choices.get(src) : undefined)

/** For one that failed to load after all. */
export function forgetPicture(src: string | null | undefined) {
  if (src) loaded.delete(src)
}

// Every picture a page draws, those in a post's markup too, which has no
// component to hear of it. A `load` does not bubble.
document.addEventListener('load', ({ target }) => {
  if (target instanceof HTMLImageElement) notePictureLoaded(target.getAttribute('src'))
}, { capture: true })

/** How an `<img>` of `src` is to load: one that is here already with what is
 *  around it, and any other as it comes near the screen. */
export const loadingFor = (src: string | null | undefined) =>
  pictureLoaded(src) ? ({ loading: 'eager', decoding: 'sync' } as const) : ({ loading: 'lazy' } as const)
