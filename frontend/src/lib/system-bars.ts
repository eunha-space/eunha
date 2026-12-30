// The installed app's system bars: Android colours its status bar from the
// page's `theme-color`, and the server's two tags (src/site/look.rs's
// `theme_color_tags`) follow only the system's colour scheme. This keeps one
// tag on the colour the page is drawn on now, so the bar runs into the page
// whichever theme the reader picked in eunha, whichever palette or contrast,
// and whatever ground the administrator or the custom stylesheet gave it. What
// dims the page, under a sheet, a window or the drawer, dims the bar with it.

const SELECTOR = 'meta[name="theme-color"]'

let canvas: CanvasRenderingContext2D | null | undefined

/** A CSS colour as `#rrggbb`, which every browser takes as a `theme-color`
    (the page's own is `oklch()`), or null when it cannot be read. `over`
    is painted on it. */
export function hexColour(colour: string, over?: string): string | null {
  if (canvas === undefined) {
    const element = document.createElement('canvas')
    element.width = element.height = 1
    canvas = element.getContext('2d', { willReadFrequently: true })
  }
  if (!canvas) return null
  canvas.clearRect(0, 0, 1, 1)
  canvas.fillStyle = '#000000'
  canvas.fillStyle = colour
  canvas.fillRect(0, 0, 1, 1)
  // Transparent: nothing is drawn there, and black would be wrong.
  if (canvas.getImageData(0, 0, 1, 1).data[3] === 0) return null
  if (over) {
    canvas.fillStyle = 'transparent'
    canvas.fillStyle = over
    canvas.fillRect(0, 0, 1, 1)
  }
  const [r, g, b] = canvas.getImageData(0, 0, 1, 1).data
  return `#${[r, g, b].map((part) => part.toString(16).padStart(2, '0')).join('')}`
}

// What dims the page (styles.css), while it is not on its way out.
const SHADE = '.phone-sheet-shade, .phone-sheet-dims'
const DIMMING = `:is(${SHADE}):not([data-closed], [data-ending-style])`

/** The page's ground now: the body's, which the window's canvas takes, as dim
    as what is open over it makes it. */
function ground(): string | null {
  if (!document.body) return null
  // One at most: another over it, as a question's, would leave a light page's
  // bar too dark for an app's dark letters. None while a finger brings the
  // drawer in, which dims the page as it goes (`useDrawerSwipe`).
  const shade = document.documentElement.hasAttribute('data-drawer-held')
    ? undefined
    : [...document.querySelectorAll(DIMMING)].map((el) => getComputedStyle(el)).find((style) => style.display !== 'none')
  return hexColour(getComputedStyle(document.body).backgroundColor, shade?.backgroundColor)
}

function apply() {
  const colour = ground()
  if (!colour) return
  const tags = document.head.querySelectorAll<HTMLMetaElement>(SELECTOR)
  let tag = tags[0]
  // One tag with no `media`: the theme is eunha's to say, not the system's.
  tags.forEach((other, index) => index > 0 && other.remove())
  if (!tag) {
    tag = document.createElement('meta')
    tag.name = 'theme-color'
    document.head.append(tag)
  }
  tag.removeAttribute('media')
  if (tag.content !== colour) tag.content = colour
}

let scheduled = false
function schedule() {
  if (scheduled) return
  scheduled = true
  requestAnimationFrame(() => {
    scheduled = false
    apply()
  })
}

/** Keeps the `theme-color` on the page's ground from now on. */
export function followPageGround() {
  apply()
  // The theme (`light`/`dark`), the contrast and the palette are on <html>;
  // the custom stylesheet and the site's own look arrive in the head.
  new MutationObserver(schedule).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-palette', 'data-contrast', 'data-drawer-held'],
  })
  new MutationObserver(schedule).observe(document.head, { childList: true })
  // What is opened over the page is put at the end of the body, and starts to
  // fade as it closes.
  new MutationObserver(schedule).observe(document.body, { childList: true })
  const fades = (event: Event) => {
    if (event.target instanceof Element && event.target.matches(SHADE)) schedule()
  }
  document.addEventListener('animationstart', fades)
  document.addEventListener('transitionrun', fades)
  // A stylesheet that was still loading when the app started.
  window.addEventListener('load', schedule)
}

if (typeof window !== 'undefined') followPageGround()
