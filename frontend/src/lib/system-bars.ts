// The installed app's system bars: Android colours its status bar from the
// page's `theme-color`, and the server's two tags (src/site_look.rs's
// `theme_color_tags`) follow only the system's colour scheme. This keeps one
// tag on the colour the page is drawn on now, so the bar runs into the page
// whichever theme the reader picked in eunha, whichever palette or contrast,
// and whatever ground the administrator or the custom stylesheet gave it.

const SELECTOR = 'meta[name="theme-color"]'

let canvas: CanvasRenderingContext2D | null | undefined

/** A CSS colour as `#rrggbb`, which every browser takes as a `theme-color`
    (the page's own is `oklch()`), or null when it cannot be read. */
export function hexColour(colour: string): string | null {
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
  const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data
  // Transparent: nothing is drawn there, and black would be wrong.
  if (a === 0) return null
  return `#${[r, g, b].map((part) => part.toString(16).padStart(2, '0')).join('')}`
}

/** The page's ground now: the body's, which the window's canvas takes. */
function ground(): string | null {
  if (!document.body) return null
  return hexColour(getComputedStyle(document.body).backgroundColor)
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
    attributeFilter: ['class', 'data-palette', 'data-contrast'],
  })
  new MutationObserver(schedule).observe(document.head, { childList: true })
  // A stylesheet that was still loading when the app started.
  window.addEventListener('load', schedule)
}

if (typeof window !== 'undefined') followPageGround()
