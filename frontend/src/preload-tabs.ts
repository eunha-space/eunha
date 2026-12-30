// What the tabs open on, fetched before they are first opened, so that they are
// drawn at once rather than as placeholders; each asks again as it opens, as on
// any later visit. Their code comes with the app. An app's web view gains the
// most: its tabs are there before the page is (docs/operating/app-web-views.md).
import { preloadExplore } from './pages/Explore.tsx'
import { preloadMessages } from './pages/Messages.tsx'
import { preloadNotifications } from './pages/Notifications.tsx'
import { fetchLater } from '@/lib/lazy-page.ts'

const PRELOADS: [string, (token: string) => Promise<unknown>][] = [
  ['/notifications', preloadNotifications],
  ['/messages', preloadMessages],
  ['/explore', preloadExplore],
]
const TIMELINES = ['/', '/local', '/public']

/**
 * Only in a browser tab that starts on one of them: a post or a profile opened
 * in a tab of its own is mostly read and closed, and a dozen of those would
 * use up the requests a token has (lib/shared-request.ts). One after another,
 * out of the way of what the reader does meanwhile.
 */
export function preloadTabs(token: string) {
  const path = window.location.pathname.replace(/\/+$/, '') || '/'
  const isAt = (tab: string) => path === tab || path.startsWith(`${tab}/`)
  if (!TIMELINES.includes(path) && !PRELOADS.some(([tab]) => isAt(tab))) return
  fetchLater(async () => {
    for (const [tab, preload] of PRELOADS) {
      // The one it starts on fetches its own. One that fails is fetched as it opens.
      if (!isAt(tab)) await preload(token).catch(() => {})
    }
  })
}
