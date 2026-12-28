import { useSyncExternalStore } from 'react'

/** A set of account ids that components can watch. */
function accountSet() {
  let ids: ReadonlySet<string> = new Set()
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
  return {
    set(id: string, on: boolean) {
      if (ids.has(id) === on) return
      const next = new Set(ids)
      if (on) next.add(id)
      else next.delete(id)
      ids = next
      listeners.forEach((listener) => listener())
    },
    useHasAny: (...asked: (string | undefined)[]) =>
      useSyncExternalStore(subscribe, () => asked.some((id) => id !== undefined && ids.has(id))),
  }
}

// The accounts muted or blocked from here since the page was loaded. The
// server leaves their posts out of what it is asked for next, but a feed
// already holds some, and so do the feeds kept for going back: their cards
// ask here, so that the posts go as the message saying so appears.
const hidden = accountSet()

/** Notes whether an account's posts belong in the reader's timelines now. */
export const setAccountHidden = hidden.set

/** Whether any of these accounts was muted or blocked here. */
export const useIsAccountHidden = hidden.useHasAny

// The followed accounts whose reposts were muted from here since the page was
// loaded: those reposts go from the home and list timelines the same way.
const repostsHidden = accountSet()

/** Notes whether an account's reposts belong in the reader's timelines now. */
export const setRepostsHidden = repostsHidden.set

/** Whether this account's reposts were muted here. */
export const useAreRepostsHidden = repostsHidden.useHasAny

// The accounts suspended from here since the page was loaded, whose posts the
// server no longer answers with anywhere, a thread or a profile included.
const suspended = accountSet()

/** Notes whether an account was suspended. */
export const setAccountSuspended = suspended.set

/** Whether any of these accounts was suspended here. */
export const useIsAccountSuspended = suspended.useHasAny
