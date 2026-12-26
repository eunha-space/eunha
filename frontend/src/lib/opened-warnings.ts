import { useState } from 'react'

import type { mastodon } from '../masto.ts'
import { useReadingPreferences } from '../reading-preferences.ts'
import { useKeptState } from './kept-state.ts'

/**
 * Whether what is under a post's content warning is shown, and what shows or
 * folds it. It starts folded, unless the reader always expands them
 * (Mastodon's `expandSpoilers`), and is then as the reader left it wherever
 * the post is drawn, as Mastodon keeps `hidden` with the post itself. A
 * choice is for the warning it was made on, under the setting of the time: an
 * edited warning, or a changed setting, starts over.
 *
 * `apart` is for a card drawn over the post's own, whose folding would take
 * away what is under it: it starts from `opened` and keeps to itself.
 */
export function useOpenedWarning(
  status: mastodon.v1.Status,
  apart?: { opened: boolean },
): [boolean, (opened: boolean) => void] {
  const { expandSpoilers } = useReadingPreferences()
  const key = JSON.stringify(['warning', status.id, status.spoilerText, expandSpoilers])
  const [shared, setShared] = useKeptState<boolean | null>(key, null)
  const [own, setOwn] = useState(apart?.opened ? { key, opened: true } : null)
  const choice = apart ? (own?.key === key ? own.opened : null) : shared
  return [
    choice ?? (expandSpoilers || !status.spoilerText),
    (opened) => (apart ? setOwn({ key, opened }) : setShared(opened)),
  ]
}
