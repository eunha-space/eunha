/**
 * Calls `load` every `ms` while the page is in sight, and returns what stops
 * it. A hidden tab asks nothing: nobody sees its badges, and its requests
 * would keep an instance nobody is using awake. One that missed a turn asks
 * as soon as it is looked at again.
 */
export function pollWhileVisible(load: () => void, ms: number): () => void {
  let missed = false
  const timer = window.setInterval(() => {
    if (document.hidden) missed = true
    else load()
  }, ms)
  const shown = () => {
    if (document.hidden || !missed) return
    missed = false
    load()
  }
  document.addEventListener('visibilitychange', shown)
  return () => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', shown)
  }
}
