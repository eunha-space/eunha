import { startTransition, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type DependencyList } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'
import { getToken } from '../auth.ts'
import { useRefreshFetch } from '@/lib/refresh.ts'
import { PeekContext, resumedEntry } from '@/lib/resume.ts'
import { errorMessage } from '@/lib/utils.ts'

/**
 * A page whose next one is not asked for by its last item's id, as for lists
 * ordered by when something was done to a post: `next` is the `max_id` that
 * the server gave for it, or null where there is none.
 */
export type CursorPage<T> = { items: T[]; next: string | null }

// `next` is left out where the last item's id is the cursor.
type Page<T> = { items: T[]; next?: string | null }
const toPage = <T,>(page: T[] | CursorPage<T>): Page<T> => (Array.isArray(page) ? { items: page } : page)

/** Where a feed's newest page outlasts the tab, to be shown on the next visit. */
export type KeptFeed<T> = { read: () => T[] | null; write: (items: T[]) => void }

const savedFeeds = new Map<string, Page<{ id: string }> & { done: boolean }>()

// The first page of each feed a finger brought in, on its way or here. The
// page that takes over from the feed waits for it rather than asking again.
const broughtIn = new Map<string, Promise<Page<{ id: string }>>>()

/**
 * The newest page each feed showed last, whatever history entry showed it.
 * `savedFeeds` brings a feed back exactly on Back and Forward, and on going
 * from one timeline to another and back; this lets a
 * fresh visit — clicking Home in the sidebar — show what was there a moment ago
 * at once and swap in the server's answer when it arrives, instead of
 * blanking the column to "Loading…" for the length of a request.
 */
const recentFeeds = new Map<string, { id: string }[]>()
const RECENT_ITEMS = 40

// How long what a feed fetched while it was only beside the page's own is new
// enough for a finger that brings it in.
const FRESH = 30_000

/** Puts the first page of a feed not shown yet where its first visit starts
 *  from. The arguments are those the feed gives `useInfiniteFeed`. */
export async function preloadFeed<T extends { id: string }>(
  fetchPage: () => Promise<T[] | CursorPage<T>>,
  deps: DependencyList,
  restorationId: string,
) {
  const key = JSON.stringify([getToken(), restorationId, deps])
  if (recentFeeds.has(key)) return
  const { items } = toPage<T>(await fetchPage())
  // Shown and left meanwhile, it has kept its own.
  if (!recentFeeds.has(key)) recentFeeds.set(key, items)
}

/**
 * Cursor-paginated feed backed by Mastodon's `max_id` pagination. `fetchPage`
 * returns one page; passing the last item's id, or the `next` the page before
 * came with (`CursorPage`), fetches older items. The feed resets and reloads
 * whenever `deps` change.
 *
 * `whole` loads what the first page is drawn with, such as pictures, where the
 * page takes the place of one on screen or is brought in by a finger: it lands
 * once that is here, rather than fill in as it is looked at.
 */
export function useInfiniteFeed<T extends { id: string }>(
  fetchPage: (maxId?: string) => Promise<T[] | CursorPage<T>>,
  deps: DependencyList,
  restorationId?: string,
  kept?: KeptFeed<T>,
  whole?: (items: T[]) => Promise<void> | null,
) {
  const location = useLocation()
  const navigationType = useNavigationType()
  const keyFor = (entry: string | null) =>
    restorationId && entry !== null ? JSON.stringify([entry, getToken(), restorationId, deps]) : null
  const peek = useContext(PeekContext)
  const cacheKey = keyFor(peek ? peek.entry : location.key)
  // What this visit starts from: its own entry on Back and Forward, or the
  // timeline's last one on going to it from another.
  const resumeKey = keyFor(peek ? peek.resume : resumedEntry(location, navigationType))
  const recentKey = restorationId ? JSON.stringify([getToken(), restorationId, deps]) : null
  const restored = resumeKey ? savedFeeds.get(resumeKey) : undefined
  const recent = recentKey ? recentFeeds.get(recentKey) : undefined
  const refresh = useRefreshFetch()
  // `reload` fetches the first page again, as reloading the page does.
  const [reloads, setReloads] = useState(0)
  const reload = useCallback(() => setReloads((n) => n + 1), [])
  const readyRef = useRef<((items: T[], land: () => void) => void) | null>(null)
  /** The same, but the page is given to `ready` once it is here, to be drawn
   *  with `land` when that suits. Not called if the page does not come. */
  const reloadThen = useCallback((ready: (items: T[], land: () => void) => void) => {
    readyRef.current = ready
    setReloads((n) => n + 1)
  }, [])
  const refreshes = refresh + reloads
  const lastRefresh = useRef(refreshes)
  const keptRef = useRef(kept)
  keptRef.current = kept
  const wholeRef = useRef(whole)
  wholeRef.current = whole
  // Read once, for the feed's first moments in this tab.
  const startKey = useRef(recentKey)
  const [atStart] = useState(() => (restored || recent ? null : kept?.read() ?? null))
  const [items, setItems] = useState<T[] | null>(
    () => (restored?.items as T[] | undefined) ?? (recent as T[] | undefined) ?? atStart,
  )
  const [error, setError] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [done, setDone] = useState(restored?.done ?? false)
  // Goes up with each page that lands, and `loadMore` with it: see
  // `InfiniteScroll`.
  const [landed, setLanded] = useState(0)
  // Goes up with each first page alone.
  const [loads, setLoads] = useState(0)

  const fetchRef = useRef<(maxId?: string) => Promise<Page<T>>>(null!)
  fetchRef.current = (maxId) => fetchPage(maxId).then((page) => toPage<T>(page))
  // Where the page after the last one held starts, for a `CursorPage`.
  const nextRef = useRef(restored?.next)
  const itemsRef = useRef<T[] | null>(null)
  itemsRef.current = items
  const busyRef = useRef(false)
  const runRef = useRef(0)
  // The run whose page landed last. The feed is busy until that page is drawn:
  // asked for more before, it would go on from the end of the list it had
  // held, and could take there being nothing after that for its own end.
  const landedRun = useRef(0)
  useLayoutEffect(() => {
    if (landed > 0 && landedRun.current === runRef.current) busyRef.current = false
  }, [landed])

  const peeking = peek !== null
  const still = !!peek?.still
  const wasStill = useRef(still)
  // When this feed asked for its first page.
  const askedAt = useRef(0)
  const latest = useRef({ items, done })
  latest.current = { items, done }
  useEffect(() => () => {
    if (recentKey && latest.current.items) {
      recentFeeds.delete(recentKey)
      recentFeeds.set(recentKey, latest.current.items.slice(0, RECENT_ITEMS))
      if (recentFeeds.size > 30) recentFeeds.delete(recentFeeds.keys().next().value!)
    }
    if (peeking || !cacheKey || !latest.current.items) return
    savedFeeds.delete(cacheKey)
    savedFeeds.set(cacheKey, { items: latest.current.items, done: latest.current.done, next: nextRef.current })
    if (savedFeeds.size > 30) savedFeeds.delete(savedFeeds.keys().next().value!)
  }, [cacheKey, recentKey, peeking])

  // Kept again as the reader leaves, with what has come in since.
  const keeps = kept !== undefined && !peeking && landed > 0
  useEffect(() => {
    if (!keeps) return
    const keep = () => {
      if (document.visibilityState === 'hidden' && latest.current.items) keptRef.current?.write(latest.current.items)
    }
    document.addEventListener('visibilitychange', keep)
    return () => document.removeEventListener('visibilitychange', keep)
  }, [keeps])

  // What the feed it takes over from landed while this page was being drawn, so
  // that it is not drawn without that for a frame.
  useLayoutEffect(() => {
    const now = resumeKey ? savedFeeds.get(resumeKey) : undefined
    if (now && !restored) setItems(now.items as T[])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A feed brought in by a finger is taken over by a page drawn before this
  // one is taken away, so it is kept as it goes, once it has loaded.
  useLayoutEffect(() => {
    if (peeking && cacheKey && items && landed > 0) savedFeeds.set(cacheKey, { items, done, next: nextRef.current })
    if (savedFeeds.size > 30) savedFeeds.delete(savedFeeds.keys().next().value!)
  }, [peeking, cacheKey, items, done, landed])

  useEffect(() => {
    // Only beside the page's own, it asks for nothing while it has something
    // to show, and does so as a finger brings it in.
    if (still && latest.current.items) {
      wasStill.current = true
      return
    }
    const woken = wasStill.current && !still
    wasStill.current = still
    const run = ++runRef.current
    setLoadingMore(false)
    const reloading = lastRefresh.current !== refreshes
    lastRefresh.current = refreshes
    const saved = !reloading && resumeKey ? savedFeeds.get(resumeKey) : undefined
    if (saved) {
      setItems(saved.items as T[])
      setError(null)
      setDone(saved.done)
      nextRef.current = saved.next
      busyRef.current = false
      return () => { runRef.current++ }
    }
    let cancelled = false
    // Show what this feed held last while the request is out; the first page
    // that comes back replaces it. A reload of the page keeps what is on
    // screen as it is.
    if (!reloading && !woken) {
      const recentItems = recentKey ? recentFeeds.get(recentKey) : undefined
      setItems((recentItems as T[] | undefined) ?? (recentKey === startKey.current ? atStart : null))
    }
    setError(null)
    setDone(false)
    busyRef.current = true
    const own = woken && Date.now() - askedAt.current < FRESH ? cacheKey : null
    const from = own ?? resumeKey
    const pending = !reloading && from ? broughtIn.get(from) : undefined
    if (!own) askedAt.current = Date.now()
    const first = pending
      ? (pending as Promise<Page<T>>).catch(() => fetchRef.current())
      : fetchRef.current()
    if (peeking && cacheKey) {
      broughtIn.set(cacheKey, first)
      if (broughtIn.size > 4) broughtIn.delete(broughtIn.keys().next().value!)
    }
    first
      .then((page) => {
        if (cancelled) return
        const land = () => {
          if (cancelled) return
          nextRef.current = page.next
          landedRun.current = run
          setItems(page.items)
          setLoads((n) => n + 1)
          setLanded((n) => n + 1)
          setDone(page.items.length === 0 || page.next === null)
        }
        // Drawn between frames while a finger is bringing the feed in, which
        // a page of posts drawn at one go would hold up.
        const ready = readyRef.current
        readyRef.current = null
        // On the page itself, what takes a placeholder's place does not wait.
        const pictures = !ready && !reloading && (peeking || latest.current.items || pending)
          ? wholeRef.current?.(page.items)
          : null
        const draw = () => {
          if (peeking) startTransition(land)
          else if (ready) ready(page.items, land)
          else land()
        }
        if (pictures) void pictures.then(draw)
        else draw()
        keptRef.current?.write(page.items)
      })
      .catch((e) => {
        if (cancelled) return
        readyRef.current = null
        setError(errorMessage(e))
        busyRef.current = false
      })
    return () => {
      if (run === runRef.current) runRef.current++
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, cacheKey, recentKey, refreshes, still])

  /** `false` when the page could not be fetched, for the list to say so where
   *  it goes on (`InfiniteScroll`); `error` is the first page's. */
  const loadMore = useCallback(async (): Promise<boolean | void> => {
    const cur = itemsRef.current
    if (busyRef.current || done || !cur || cur.length === 0) return
    const run = runRef.current
    busyRef.current = true
    setLoadingMore(true)
    let landing = false
    try {
      const page = await fetchRef.current(nextRef.current ?? cur[cur.length - 1].id)
      if (run !== runRef.current) return
      // An item the feed already holds is not drawn twice: a server should
      // not send one below `max_id`, but a post drawn twice is wrong whoever
      // is at fault. A page of nothing new ends the feed, as asking again
      // from the same last item would only bring the same page; one with a
      // cursor of its own has another after it.
      nextRef.current = page.next
      const held = new Set(cur.map((item) => item.id))
      const fresh = page.items.filter((item) => !held.has(item.id))
      if (page.items.length === 0 || page.next === null || (fresh.length === 0 && page.next === undefined)) setDone(true)
      if (fresh.length > 0 || page.next) {
        landing = true
        landedRun.current = run
        setLanded((n) => n + 1)
        setItems((prev) => {
          const shown = new Set((prev ?? []).map((item) => item.id))
          return [...(prev ?? []), ...fresh.filter((item) => !shown.has(item.id))]
        })
      }
    } catch {
      if (run === runRef.current) return false
    } finally {
      if (run === runRef.current) {
        if (!landing) busyRef.current = false
        setLoadingMore(false)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done, landed])

  const mutate = useCallback((fn: (items: T[]) => T[]) => {
    setItems((prev) => (prev ? fn(prev) : prev))
  }, [])

  /** A page by itself, which the feed does not take in. */
  const peekPage = useCallback((maxId?: string) => fetchRef.current(maxId).then((page) => page.items), [])

  // `restored`: brought back as it was left, so it lacks whatever came since.
  return { items, error, loadingMore, done, loadMore, mutate, reload, reloadThen, loads, peek: peekPage, restored: !!restored }
}
