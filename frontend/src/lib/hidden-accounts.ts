import { useSyncExternalStore } from 'react'

// The accounts muted or blocked from here since the page was loaded. The
// server leaves their posts out of what it is asked for next, but a feed
// already holds some, and so do the feeds kept for going back: their cards
// ask here, so that the posts go as the message saying so appears.
let hidden: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Notes whether an account's posts belong in the reader's timelines now. */
export function setAccountHidden(id: string, on: boolean) {
  if (hidden.has(id) === on) return
  const next = new Set(hidden)
  if (on) next.add(id)
  else next.delete(id)
  hidden = next
  listeners.forEach((listener) => listener())
}

/** Whether any of these accounts was muted or blocked here. */
export const useIsAccountHidden = (...ids: (string | undefined)[]) =>
  useSyncExternalStore(subscribe, () => ids.some((id) => id !== undefined && hidden.has(id)))
