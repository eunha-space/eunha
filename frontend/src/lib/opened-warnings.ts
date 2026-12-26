import { useState, useSyncExternalStore } from 'react'

import type { mastodon } from '../masto.ts'
import { useReadingPreferences } from '../reading-preferences.ts'

// The content warnings opened or folded by hand since the page was loaded. A
// post is drawn again on every page one goes to and comes back to, and each of
// its cards asks here, as Mastodon keeps `hidden` with the post itself.
const choices = new Map<string, boolean>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Whether what is under a post's content warning is shown, and what shows or
 * folds it. It starts folded, unless the reader always expands them
 * (Mastodon's `expandSpoilers`). A choice is for the warning it was made on,
 * under the setting of the time: an edited warning, or a changed setting,
 * starts over.
 *
 * `apart` is for a card drawn over the post's own, whose folding would take
 * away what is under it: it starts from `opened` and keeps to itself.
 */
export function useOpenedWarning(
  status: mastodon.v1.Status,
  apart?: { opened: boolean },
): [boolean, (opened: boolean) => void] {
  const { expandSpoilers } = useReadingPreferences()
  const key = JSON.stringify([status.id, status.spoilerText, expandSpoilers])
  const shared = useSyncExternalStore(subscribe, () => choices.get(key))
  const [own, setOwn] = useState(apart?.opened ? { key, opened: true } : null)
  const choice = apart ? (own?.key === key ? own.opened : undefined) : shared

  const choose = (opened: boolean) => {
    if (apart) return setOwn({ key, opened })
    choices.set(key, opened)
    listeners.forEach((listener) => listener())
  }
  return [choice ?? (expandSpoilers || !status.spoilerText), choose]
}
