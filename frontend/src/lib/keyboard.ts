/** Less than this out of sight is a browser's own bars, not a keyboard. */
const LEAST = 150

/**
 * Marks the page (`data-keyboard`) while a phone's keyboard lies over the foot
 * of it, and so over the tab bar and the home indicator, which the page then
 * need not keep clear of (`--tab-bar-height`, styles.css). Where the window
 * itself ends at the keyboard, nothing is covered and there is no mark.
 */
const view = window.visualViewport
if (view) {
  const root = document.documentElement
  const tell = () => root.toggleAttribute('data-keyboard', root.clientHeight - view.height * view.scale > LEAST)
  tell()
  view.addEventListener('resize', tell)
  // The window may come to end at the keyboard only after what is seen of it did.
  window.addEventListener('resize', tell)
}

/** Whether what is typed comes from a keyboard on the screen, which lies over
 *  the page for as long as a field has the focus. */
export const keyboardIsOnScreen = () => window.matchMedia('(pointer: coarse)').matches
