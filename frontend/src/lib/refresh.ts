import { useEffect, useSyncExternalStore } from 'react'

// Clicking the rail's row for the page already open reloads that page, as
// it does on X and in Mastodon's web client. `refreshPage` remounts the
// routed page (`useRefreshKey`) and shows a thin bar (`RefreshBar`) until
// the API requests that set off have all answered.

// `edges`: column headers on screen, which draw the bar on their bottom
// border, between the header and what it heads. With none, the bar runs
// along the top of the reading column instead.
let state = { key: 0, active: false, edges: 0 }
const listeners = new Set<() => void>()
const set = (next: Partial<typeof state>) => {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// API requests in flight, counted so the bar knows when the page is in.
let inflight = 0
let settled: (() => void) | null = null
const original = window.fetch.bind(window)
window.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!new URL(url, location.href).pathname.startsWith('/api/')) return original(input, init)
  inflight++
  return original(input, init).finally(() => {
    inflight--
    if (inflight === 0) settled?.()
  })
}

// Shown at least this long, so a quick answer still reads as a refresh;
// at most the cap, so a request that hangs does not leave it running.
const MIN_MS = 450
const MAX_MS = 10_000
let run = 0

export function refreshPage() {
  const mine = ++run
  window.scrollTo({ top: 0, behavior: 'instant' })
  set({ key: state.key + 1, active: true })
  const started = Date.now()
  const finish = () => {
    if (mine !== run) return
    settled = null
    window.setTimeout(() => { if (mine === run) set({ active: false }) }, Math.max(0, MIN_MS - (Date.now() - started)))
  }
  // The remounted page sends its requests as it renders; wait a frame for
  // them to start before asking whether any are out.
  window.setTimeout(() => {
    if (mine !== run) return
    if (inflight === 0) finish()
    else settled = finish
  }, 50)
  window.setTimeout(finish, MAX_MS)
}

export const useRefreshKey = () => useSyncExternalStore(subscribe, () => state.key)
export const useRefreshing = () => useSyncExternalStore(subscribe, () => state.active)

export const useRefreshEdges = () => useSyncExternalStore(subscribe, () => state.edges)

/** Marks a column header as where the bar is drawn while it is mounted. */
export function useRefreshEdge() {
  useEffect(() => {
    set({ edges: state.edges + 1 })
    return () => set({ edges: state.edges - 1 })
  }, [])
}
