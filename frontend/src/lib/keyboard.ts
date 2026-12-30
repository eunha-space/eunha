/** Less than this out of sight is a browser's own bars, not a keyboard. */
const LEAST = 150

/**
 * Marks the page (`data-keyboard`) while a phone's keyboard lies over the foot
 * of it, and so over the tab bar and the home indicator, which the page then
 * need not keep clear of (`--tab-bar-height`, styles.css). Where the window
 * itself ends at the keyboard, nothing is covered and there is no mark.
 */
const view = window.visualViewport
const isUp = () => !!view && document.documentElement.clientHeight - view.height * view.scale > LEAST

/** How much of the foot was the system's bar, over the page, before a keyboard
 *  was up. With one up, a browser says there is none. */
let bar = 0
if (/Android/.test(navigator.userAgent)) {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;bottom:0;visibility:hidden;pointer-events:none;height:env(safe-area-inset-bottom)'
  // The keyboard comes up for a field only after the field has the focus.
  document.addEventListener('focusin', () => {
    if (isUp()) return
    document.body.append(probe)
    bar = probe.offsetHeight
    probe.remove()
  })
}

/**
 * How tall the part of the page that is seen is, above the keyboard. Chrome on
 * Android, where the page runs under the system's bar, takes the keyboard from
 * it without the bar's height, and says so much more is seen than is.
 */
export const seenHeight = (view: VisualViewport) => view.height * view.scale - (isUp() ? bar : 0)

if (view) {
  const root = document.documentElement
  const tell = () => root.toggleAttribute('data-keyboard', isUp())
  tell()
  view.addEventListener('resize', tell)
  // The window may come to end at the keyboard only after what is seen of it did.
  window.addEventListener('resize', tell)
}

/** Whether what is typed comes from a keyboard on the screen, which lies over
 *  the page for as long as a field has the focus. */
export const keyboardIsOnScreen = () => window.matchMedia('(pointer: coarse)').matches
