import { useEffect, useSyncExternalStore } from 'react'

// Clicking the rail's row for the page already open reloads that page, as
// it does on X and in Mastodon's web client, and shows a thin bar
// (`RefreshBar`) until the API requests that set off have all answered.
//
// A page with a feed on it reloads in place: the feed hooks fetch their first
// page again (`useRefreshFetch`) and keep showing what they hold until it
// arrives, so nothing blanks. A page without one is remounted
// (`useRefreshKey`), which is all it has to load again.

// `phase`: `active` while the requests are out; `finishing` while the bar
// fills the rest of the way and fades, so it never just vanishes; `idle`
// once it has gone.
//
// `edges`: headers on screen that draw the bar on their bottom line, between
// the header and what it heads. With none, the bar runs along the top of the
// reading column instead.
export type RefreshPhase = 'idle' | 'active' | 'finishing'
let state: { key: number; fetch: number; phase: RefreshPhase; edges: number } =
  { key: 0, fetch: 0, phase: 'idle', edges: 0 }
// Feed hooks mounted, which reload in place.
let feeds = 0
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
// The bar ends at the end of a sweep, not partway through one.
const SWEEP_MS = 1100
const MIN_MS = SWEEP_MS
const MAX_MS = 10_000
// How long the bar takes to fill and fade once the requests are in; kept in
// step with `.refresh-bar[data-finishing]` in styles.css.
export const FINISH_MS = 450
let run = 0

export function refreshPage() {
  const mine = ++run
  window.scrollTo({ top: 0, behavior: 'instant' })
  set(feeds > 0 ? { fetch: state.fetch + 1, phase: 'active' } : { key: state.key + 1, phase: 'active' })
  const started = Date.now()
  let finished = false
  const finish = () => {
    if (mine !== run || finished) return
    finished = true
    settled = null
    const elapsed = Math.max(MIN_MS, Date.now() - started)
    const end = Math.ceil(elapsed / SWEEP_MS) * SWEEP_MS
    window.setTimeout(() => {
      if (mine !== run) return
      set({ phase: 'finishing' })
      window.setTimeout(() => { if (mine === run) set({ phase: 'idle' }) }, FINISH_MS)
    }, end - (Date.now() - started))
  }
  // The page sends its requests as it renders; wait a frame for
  // them to start before asking whether any are out.
  window.setTimeout(() => {
    if (mine !== run) return
    if (inflight === 0) finish()
    else settled = finish
  }, 50)
  window.setTimeout(finish, MAX_MS)
}

export const useRefreshKey = () => useSyncExternalStore(subscribe, () => state.key)

/**
 * For feed hooks: a number that goes up on each in-place reload. While a feed
 * is mounted, refreshing fetches it again instead of remounting the page.
 */
export function useRefreshFetch() {
  useEffect(() => {
    feeds++
    return () => { feeds-- }
  }, [])
  return useSyncExternalStore(subscribe, () => state.fetch)
}
export const useRefreshPhase = () => useSyncExternalStore(subscribe, () => state.phase)

export const useRefreshEdges = () => useSyncExternalStore(subscribe, () => state.edges)

/** Marks a header as where the bar is drawn while it is mounted (and `on`). */
export function useRefreshEdge(on = true) {
  useEffect(() => {
    if (!on) return
    set({ edges: state.edges + 1 })
    return () => set({ edges: state.edges - 1 })
  }, [on])
}
