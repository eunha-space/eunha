import { useEffect, useSyncExternalStore } from 'react'

import { scrollToTop } from '@/lib/scroll-to-top.ts'

// Clicking the rail's row, or the timeline's tab, for the page already open
// reloads that page, as it does on X and in Mastodon's web client, and shows a
// thin bar (`RefreshBar`) until the API requests that set off have all
// answered.
//
// A page with a feed on it reloads in place: the feed hooks fetch their first
// page again (`useRefreshFetch`) and keep showing what they hold until it
// arrives, so nothing blanks. A page without one is remounted
// (`useRefreshKey`), which is all it has to load again.
//
// The first page of a visit shows the same bar while it loads (`loadPage`);
// going from page to page does not.

// `phase`: `active` while the requests are out; `finishing` while the bar
// fills the rest of the way and fades, so it never just vanishes; `idle`
// once it has gone.
//
// `edges`: headers on screen that draw the bar on their bottom line, between
// the header and what it heads. With none, the bar runs along the top of the
// reading column instead.
//
// `reason`: what the bar is for, so it is announced as refreshing or loading.
export type RefreshPhase = 'idle' | 'active' | 'finishing'
let state: { key: number; fetch: number; phase: RefreshPhase; reason: 'refresh' | 'load'; edges: number } =
  { key: 0, fetch: 0, phase: 'idle', reason: 'refresh', edges: 0 }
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

// Shown for at least one whole sweep, so a quick answer still reads as a
// refresh; at most the cap, so a request that hangs does not leave it
// running. Past the first sweep it ends as soon as the requests are in,
// filling on from wherever the sweep has got to (`RefreshBar`), rather than
// going round again to finish the sweep it is in.
const SWEEP_MS = 1100
const MIN_MS = SWEEP_MS
const MAX_MS = 10_000
// How long the bar takes to fade once the requests are in, sweeping on as it
// goes; kept in step with `.refresh-bar[data-finishing]` in styles.css.
export const FINISH_MS = 250
let run = 0

// Waits for the API requests a page sends as it renders, then fades the bar.
// It is never filled: it sweeps until it has gone.
function track(started: number, mine: number) {
  let finished = false
  const finish = () => {
    if (mine !== run || finished) return
    finished = true
    settled = null
    window.setTimeout(() => {
      if (mine !== run) return
      set({ phase: 'finishing' })
      window.setTimeout(() => { if (mine === run) set({ phase: 'idle' }) }, FINISH_MS)
    }, Math.max(0, MIN_MS - (Date.now() - started)))
  }
  if (inflight === 0) finish()
  else settled = finish
  window.setTimeout(finish, MAX_MS)
}

/**
 * Home's timelines, tabs beside one another: its button, on any of them, is for
 * the one open, not a way back to the first.
 */
export const isHomeTimeline = (pathname: string) => ['/', '/local', '/public'].includes(pathname)

/** `floor`: how far down the page its list starts, if not at the top (a profile's tabs). */
export function refreshPage(floor = 0) {
  const mine = ++run
  // Glides up while the page loads again. Not when already there: an
  // iPhone's page in a browser's tab can have been pulled above its top, and a
  // scroll would cut short its spring back (`scrollToTop` leaves it). On a touch
  // screen it goes the whole way, as iOS does when the status bar is tapped.
  scrollToTop(window, undefined, floor, matchMedia('(pointer: coarse)').matches)
  set(feeds > 0
    ? { fetch: state.fetch + 1, phase: 'active', reason: 'refresh' }
    : { key: state.key + 1, phase: 'active', reason: 'refresh' })
  const started = Date.now()
  // The page sends its requests as it renders; wait a frame for
  // them to start before asking whether any are out.
  window.setTimeout(() => { if (mine === run) track(started, mine) }, 50)
}

/**
 * The first page of a visit: the same bar, labelled as loading, while the
 * requests the page sent as it rendered are out. Only once: going from one
 * page to another shows what the client already holds, and the bar would say
 * something is being reloaded when nothing is. A page with nothing to fetch
 * shows none, so there is no flash.
 */
let loaded = false
export function loadPage() {
  if (loaded) return
  loaded = true
  const mine = ++run
  window.setTimeout(() => {
    if (mine !== run || inflight === 0) return
    set({ phase: 'active', reason: 'load' })
    track(Date.now(), mine)
  }, 50)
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

/** Whether the page open is being loaded again now. */
export const refreshing = () => state.phase === 'active' && state.reason === 'refresh'

export const useRefreshReason = () => useSyncExternalStore(subscribe, () => state.reason)

export const useRefreshEdges = () => useSyncExternalStore(subscribe, () => state.edges)

/** Marks a header as where the bar is drawn while it is mounted (and `on`). */
export function useRefreshEdge(on = true) {
  useEffect(() => {
    if (!on) return
    set({ edges: state.edges + 1 })
    return () => set({ edges: state.edges - 1 })
  }, [on])
}
