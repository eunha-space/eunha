import { lazy, type ComponentType } from 'react'

const RELOADED_KEY = 'eunha:reloaded-for-page'

/**
 * A page whose code is fetched when it is first opened. The files of the
 * version this tab runs are gone once the server has a newer one, so a page
 * that cannot be fetched loads the tab again, once, to run that.
 */
export function lazyPage(load: () => Promise<ComponentType>) {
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
