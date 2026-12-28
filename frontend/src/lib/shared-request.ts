// One request for many callers.
//
// Every page draws its own navigation, so each in-app navigation remounts the
// rail, the mobile drawer and whatever else asks after the signed-in account,
// the server and the unread count. Asked separately, those questions added up
// to several requests per click, against Mastodon's 300 requests per five
// minutes per token (`throttle_per_token_api`), and a reader clicking through
// profiles ran into it. A shared request answers everyone who asks while it
// is in flight, and its answer is reused for `freshMs` afterwards.

//
// Named, it also answers the other tabs. Each page opened in a tab of its own
// asked all of these again, and a dozen profiles opened from a list used up
// the token's requests between them. The account and its preferences are not
// named: a change to them made elsewhere shows in the next tab opened.

type Entry<T> = { key: string; at: number; promise: Promise<T> }
type Kept<T> = { key: string; at: number; value: T }

const PREFIX = 'eunha:shared:'

/** How old another tab's answer may be for a new tab to start from it. Those
 *  that change sooner are asked for again as they do, by the tabs open. */
const ACROSS_TABS_MS = 60_000

// Reloading a page is asking for what is there now.
const reloaded = () =>
  (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload'

function readKept<T>(name: string, key: string): Kept<T> | null {
  try {
    const kept = JSON.parse(localStorage.getItem(PREFIX + name) ?? 'null') as Kept<T> | null
    const age = Date.now() - (kept?.at ?? 0)
    return kept?.key === key && age >= 0 && age < ACROSS_TABS_MS ? kept : null
  } catch {
    return null
  }
}

function keep<T>(name: string, kept: Kept<T>) {
  try {
    // Not for an account signed out of while the answer was on its way.
    if (!localStorage.getItem('eunha:accounts')?.includes(JSON.stringify(kept.key))) return
    localStorage.setItem(PREFIX + name, JSON.stringify(kept))
  } catch {
    // Storage is full or refused: the other tabs ask for themselves.
  }
}

/** Forgets every answer kept for the other tabs, as on signing out. */
export function forgetShared() {
  for (const name of Object.keys(localStorage)) {
    if (name.startsWith(PREFIX)) localStorage.removeItem(name)
  }
}

/** `name` shares the answer, which must survive JSON, with the browser's other
 *  tabs; `key` is then the token it was asked with. */
export function sharedRequest<T>(freshMs: number, name?: string) {
  let entry: Entry<T> | null = null
  // Only a tab's first question is answered by another tab: from then on it
  // keeps to `freshMs`.
  let asked = false
  return {
    /** The answer for `key`: the one in flight, or one fetched within
     *  `freshMs`, or else a new one. `fresh` asks again regardless. */
    get(key: string, fetch: () => Promise<T>, fresh = false): Promise<T> {
      const now = Date.now()
      if (!fresh && entry && entry.key === key && now - entry.at < freshMs) {
        return entry.promise
      }
      const kept = name && !asked && !fresh && !reloaded() ? readKept<T>(name, key) : null
      asked = true
      if (kept) {
        entry = { key, at: kept.at, promise: Promise.resolve(kept.value) }
        return entry.promise
      }
      const promise = fetch()
      const mine: Entry<T> = { key, at: now, promise }
      entry = mine
      promise.then(
        (value) => {
          if (name && entry === mine) keep(name, { key, at: now, value })
        },
        // A failure is not an answer to keep: the next caller asks again.
        () => {
          if (entry === mine) entry = null
        },
      )
      return promise
    },
    /** Forget the answer, so that the next caller asks again. */
    clear() {
      entry = null
      asked = true
      if (name) localStorage.removeItem(PREFIX + name)
    },
  }
}
