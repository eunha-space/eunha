// What the pages behind this one looked like as they were left, for a finger
// going back to uncover (`useBackSwipe`): the document only ever holds the one
// page. Kept by their place in the history, the nearest few alone.
const KEPT = 6
// A timeline drawn beside the page's own (`useBeside`).
const BESIDE = '.timeline-rest, .timeline-peek'

type Left = { frame: HTMLElement; top: number; left: number; width: number; scrollTop: number; header: string; scrolled: [number[], number, number][] }
const pages = new Map<number, Left>()

/** Where `element` is within `root`, by the way down to it. */
function pathTo(element: Element, root: Element): number[] {
  const path: number[] = []
  for (let at = element; at !== root; at = at.parentElement!) {
    path.unshift(Array.prototype.indexOf.call(at.parentElement!.children, at))
  }
  return path
}

/** The page at `place` in the history is about to give way to one after it. */
export function keepPage(place: number) {
  const frame = document.querySelector<HTMLElement>('.page-frame')
  if (!frame) return
  const { top, left, width } = frame.getBoundingClientRect()
  // A copy is at its start, sideways and down, whatever the page's was at.
  const scrolled: Left['scrolled'] = []
  for (const element of frame.querySelectorAll('*')) {
    if ((element.scrollTop || element.scrollLeft) && !element.closest(BESIDE)) {
      scrolled.push([pathTo(element, frame), element.scrollLeft, element.scrollTop])
    }
  }
  const copy = frame.cloneNode(true) as HTMLElement
  for (const element of [copy, ...copy.querySelectorAll('[id]')]) element.removeAttribute('id')
  // What was beside it is not seen, and its place in the row is enough.
  for (const beside of copy.querySelectorAll(BESIDE)) beside.replaceChildren()
  // Only to look at: nothing in it loads or plays again.
  for (const media of copy.querySelectorAll('iframe, audio')) media.remove()
  for (const video of copy.querySelectorAll('video')) {
    video.autoplay = false
    video.preload = 'none'
  }
  // The header of the page over it may be another height: only some have tabs.
  const header = document.documentElement.style.getPropertyValue('--mobile-header-height')
  pages.set(place, { frame: copy, top: top + window.scrollY, left, width, scrollTop: window.scrollY, header, scrolled })
  pages.delete(place - KEPT)
}

/** The page at `place` is on show, and none after it is behind anything. */
export function forgetPagesFrom(place: number) {
  for (const at of pages.keys()) if (at >= place) pages.delete(at)
}

/** The page before the one at `place`, laid under `over`; null if it wasn't kept. */
export function showPageBefore(place: number, over: HTMLElement): HTMLElement | null {
  const page = pages.get(place - 1)
  // One kept before the window was turned would not fit it.
  if (!page || !over.parentElement || Math.abs(page.width - over.offsetWidth) > 1) return null
  const under = document.createElement('div')
  under.className = 'page-before'
  under.inert = true
  under.setAttribute('aria-hidden', 'true')
  // i18n-ignore: CSS
  page.frame.style.cssText = `margin: ${page.top}px 0 0 ${page.left}px; width: ${page.width}px`
  if (page.header) page.frame.style.setProperty('--mobile-header-height', page.header)
  under.append(page.frame)
  over.after(under)
  under.scrollTop = page.scrollTop
  for (const [path, left, top] of page.scrolled) {
    const element = path.reduce<Element | undefined>((at, index) => at?.children[index], page.frame)
    element?.scrollTo({ left, top, behavior: 'instant' })
  }
  return under
}
