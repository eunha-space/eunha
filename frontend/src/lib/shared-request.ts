// One request for many callers.
//
// Every page draws its own navigation, so each in-app navigation remounts the
// rail, the mobile drawer and whatever else asks after the signed-in account,
// the server and the unread count. Asked separately, those questions added up
// to several requests per click, against Mastodon's 300 requests per five
// minutes per token (`throttle_per_token_api`), and a reader clicking through
// profiles ran into it. A shared request answers everyone who asks while it
// is in flight, and its answer is reused for `freshMs` afterwards.

type Entry<T> = { key: string; at: number; promise: Promise<T> }

export function sharedRequest<T>(freshMs: number) {
  let entry: Entry<T> | null = null
  return {
    /** The answer for `key`: the one in flight, or one fetched within
     *  `freshMs`, or else a new one. `fresh` asks again regardless. */
    get(key: string, fetch: () => Promise<T>, fresh = false): Promise<T> {
      const now = Date.now()
      if (!fresh && entry && entry.key === key && now - entry.at < freshMs) {
        return entry.promise
      }
      const promise = fetch()
      const mine: Entry<T> = { key, at: now, promise }
      entry = mine
      // A failure is not an answer to keep: the next caller asks again.
      promise.catch(() => {
        if (entry === mine) entry = null
      })
      return promise
    },
    /** Forget the answer, so that the next caller asks again. */
    clear() {
      entry = null
    },
  }
}
