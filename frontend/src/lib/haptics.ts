/**
 * A light tap under the finger, for a reaction made, a switch turned, a post
 * sent, a hold that was long enough, or a pull far enough to refresh. Android's
 * browsers have it; Safari gives a page no way to.
 */
export const tapFeedback = () => void navigator.vibrate?.(8)
