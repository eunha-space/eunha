/**
 * A light tap under the finger, for a reaction made, a switch turned, a post
 * sent, a hold that was long enough, or a pull far enough to refresh. An app that shows the page plays its phone's own (`onHaptic`,
 * docs/operating/app-web-views.md); a browser has it only on Android, as
 * Safari gives a page no way to.
 */
export function tapFeedback() {
  const host = window.eunhaHost
  if (host?.onHaptic) host.onHaptic()
  else navigator.vibrate?.(8)
}
