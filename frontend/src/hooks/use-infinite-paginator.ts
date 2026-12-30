import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type DependencyList } from 'react'
import { getToken } from '../auth.ts'
import { useRefreshFetch } from '@/lib/refresh.ts'
import { PeekContext } from '@/lib/resume.ts'
import { errorMessage } from '@/lib/utils.ts'

/**
 * Feed backed by a masto paginator, for endpoints whose cursor lives only in
 * the response's `Link` header.
 *
 * `useInfiniteFeed` pages by the last item's own id, which works when the items
 * *are* what is paginated. `favourited_by` and `reblogged_by` return accounts
 * but paginate by favourite id and reblog id, so the ids in the body are the
 * wrong cursor entirely — passing one as `max_id` would filter against an
 * unrelated sequence. masto's paginator follows the `Link` header instead, and
 * this walks it one page per `loadMore`.
 *
 * The paginator is reopened whenever `deps` change; a run that is superseded
 * (or unmounted) stops writing state. `whole` is `useInfiniteFeed`'s.
 */
/**
 * The newest items each restorable list showed last, as `useInfiniteFeed`
 * keeps them: shown at once on the next visit while the first page reloads.
 */
const recentLists = new Map<string, unknown[]>()
const RECENT_ITEMS = 40

/** Puts the first page of a list not shown yet where its first visit starts
 *  from. The arguments are those the list gives `useInfinitePaginator`. */
export async function preloadList<T>(open: () => AsyncIterable<T[]>, deps: DependencyList, restorationId: string) {
  const key = JSON.stringify([getToken(), restorationId, deps])
  if (recentLists.has(key)) return
  const { value, done } = await open()[Symbol.asyncIterator]().next()
  // Shown and left meanwhile, it has kept its own.
  if (!recentLists.has(key)) recentLists.set(key, done ? [] : value)
}

export function useInfinitePaginator<T>(
  open: () => AsyncIterable<T[]>,
  deps: DependencyList,
  restorationId?: string,
  whole?: (items: T[]) => Promise<void> | null,
) {
  const peek = useContext(PeekContext)
  const peeking = peek !== null
  const still = !!peek?.still
  const wasStill = useRef(still)
  const recentKey = restorationId ? JSON.stringify([getToken(), restorationId, deps]) : null
  // `reload` fetches the first page again, as reloading the page does.
  const [reloads, setReloads] = useState(0)
  const reload = useCallback(() => setReloads((n) => n + 1), [])
  const refresh = useRefreshFetch() + reloads
  const lastRefresh = useRef(refresh)
  const [items, setItems] = useState<T[] | null>(
    () => ((recentKey ? recentLists.get(recentKey) : undefined) as T[] | undefined) ?? null,
  )
  const latestItems = useRef(items)
  latestItems.current = items
  useEffect(() => () => {
    if (!recentKey || !latestItems.current) return
    recentLists.delete(recentKey)
    recentLists.set(recentKey, latestItems.current.slice(0, RECENT_ITEMS))
    if (recentLists.size > 30) recentLists.delete(recentLists.keys().next().value!)
  }, [recentKey])
  const [error, setError] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [done, setDone] = useState(false)
  // Goes up with each page that lands, and `loadMore` with it: see
  // `InfiniteScroll`.
  const [landed, setLanded] = useState(0)

  // One a finger brings in is taken over by a page drawn before it is taken
  // away, so it is kept as it goes.
  useLayoutEffect(() => {
    if (peeking && recentKey && items && landed > 0) recentLists.set(recentKey, items.slice(0, RECENT_ITEMS))
  }, [peeking, recentKey, items, landed])

  const openRef = useRef(open)
  openRef.current = open
  const wholeRef = useRef(whole)
  wholeRef.current = whole
  const iterRef = useRef<AsyncIterator<T[]> | null>(null)
  // How many pages the list holds, and whether the paginator failed on the
  // next: it has then ended, and another has to be walked back to that page.
  const pagesRef = useRef(0)
  const brokenRef = useRef(false)
  const busyRef = useRef(false)
  // Bumped on every reset so a page still in flight from a previous run is
  // discarded rather than appended to the new list.
  const runRef = useRef(0)

  useEffect(() => {
    // Only beside the page's own (`useBeside`), it asks for nothing while it
    // has something to show.
    if (still && latestItems.current) {
      wasStill.current = true
      return
    }
    const woken = wasStill.current && !still
    wasStill.current = still
    const run = ++runRef.current
    // What this list held last, if anything, until the first page replaces
    // it; on a reload of the page, what is on screen.
    const reloading = lastRefresh.current !== refresh
    lastRefresh.current = refresh
    if (!reloading && !(woken && latestItems.current)) {
      setItems(((recentKey ? recentLists.get(recentKey) : undefined) as T[] | undefined) ?? null)
    }
    setError(null)
    setDone(false)
    setLoadingMore(false)
    busyRef.current = true
    const iter = openRef.current()[Symbol.asyncIterator]()
    iterRef.current = iter
    pagesRef.current = 0
    brokenRef.current = false
    iter
      .next()
      .then(async ({ value, done: exhausted }) => {
        if (run !== runRef.current) return
        const page = exhausted ? [] : (value ?? [])
        if (!reloading && (peeking || latestItems.current)) {
          await wholeRef.current?.(page)
          if (run !== runRef.current) return
        }
        pagesRef.current = 1
        setItems(page)
        setLanded((n) => n + 1)
        setDone(exhausted === true || page.length === 0)
      })
      .catch((e) => {
        if (run === runRef.current) setError(errorMessage(e))
      })
      .finally(() => {
        if (run === runRef.current) busyRef.current = false
      })
    return () => {
      // Abandon this run: a late page resolves into a stale `run` and is
      // dropped by the guards above.
      runRef.current++
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, recentKey, refresh, still])

  /** `false` when the page could not be fetched, for the list to say so where
   *  it goes on (`InfiniteScroll`); `error` is the first page's. */
  const loadMore = useCallback(async (): Promise<boolean | void> => {
    if (busyRef.current || done || !iterRef.current) return
    const run = runRef.current
    busyRef.current = true
    setLoadingMore(true)
    try {
      if (brokenRef.current) {
        const again = openRef.current()[Symbol.asyncIterator]()
        for (let i = 0; i < pagesRef.current; i++) await again.next()
        if (run !== runRef.current) return
        iterRef.current = again
        brokenRef.current = false
      }
      const { value, done: exhausted } = await iterRef.current.next()
      if (run !== runRef.current) return
      const page = exhausted ? [] : (value ?? [])
      // The server stops sending a `next` link once a page comes back empty,
      // so an empty page and an exhausted iterator both mean the end.
      if (page.length === 0) setDone(true)
      else {
        pagesRef.current++
        setItems((prev) => [...(prev ?? []), ...page])
        setLanded((n) => n + 1)
      }
    } catch {
      if (run !== runRef.current) return
      brokenRef.current = true
      return false
    } finally {
      if (run === runRef.current) {
        busyRef.current = false
        setLoadingMore(false)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done, landed])

  // Lets a caller drop or replace rows without refetching — undoing a block
  // should take that account out of the list it was just acted on in.
  const mutate = useCallback((fn: (items: T[]) => T[]) => {
    setItems((prev) => (prev ? fn(prev) : prev))
  }, [])

  return { items, error, loadingMore, done, loadMore, mutate, reload }
}
