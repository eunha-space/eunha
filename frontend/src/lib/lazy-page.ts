import { lazy, type ComponentType } from 'react'

const RELOADED_KEY = 'eunha:reloaded-for-page'

/**
 * A page, or a part of one, whose code is fetched when it is first drawn. The
 * files of the version this tab runs are gone once the server has a newer one,
 * so code that cannot be fetched loads the tab again, once, to run that.
 */
export function lazyPage<Props = object>(load: () => Promise<ComponentType<Props>>) {
  return lazy(async () => {
    try {
      const page = await load()
      sessionStorage.removeItem(RELOADED_KEY)
      return { default: page }
    } catch (error) {
      if (sessionStorage.getItem(RELOADED_KEY)) throw error
      sessionStorage.setItem(RELOADED_KEY, '1')
      window.location.reload()
      // Nothing more is drawn until it has.
      return new Promise<never>(() => {})
    }
  })
}

/** Whether the reader asked the browser to use less data. Safari does not say. */
export const savesData = () =>
  !!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData

/**
 * Fetches code before it is needed, so that a page opened later is there at
 * once: when the page and its pictures are in and nothing is going on. Not for
 * somebody saving data. One that fails is fetched again when it is drawn.
 */
export function fetchLater(load: () => Promise<unknown>) {
  if (savesData()) return
  const start = () => void load().catch(() => {})
  const whenIdle = () => {
    // Safari has no `requestIdleCallback`.
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(start, { timeout: 10_000 })
    else window.setTimeout(start, 2000)
  }
  if (document.readyState === 'complete') whenIdle()
  else window.addEventListener('load', whenIdle, { once: true })
}
