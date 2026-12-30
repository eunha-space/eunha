import { useLayoutEffect, useReducer, useSyncExternalStore } from 'react'

import type { mastodon } from '../masto.ts'

// Whom a new post is to mention on their profile, by the first part of its
// path (`@acct`), which the profile's tabs share. By path, as a page left may
// still be drawn beside the one on show.
const profiles = new Map<string, mastodon.v1.Account>()
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((listener) => listener())

const profileOf = (pathname: string) => pathname.split('/')[1] ?? ''

/** For a profile's page: a post the button to write starts there mentions `account`, or nobody where null. */
export function useMentionedOnProfile(pathname: string, account: mastodon.v1.Account | null) {
  const profile = profileOf(pathname)
  useLayoutEffect(() => {
    if (!account) return
    profiles.set(profile, account)
    changed()
    return () => {
      if (profiles.get(profile) !== account) return
      profiles.delete(profile)
      changed()
    }
  }, [profile, account])
}

/** What the button to write starts on a page: the page's own, or an app's. */
export type Composes = 'post' | 'message' | 'mention'

/** What it starts at `pathname`, and whom a mention is of. */
export function composedAt(pathname: string): { composes: Composes; mention?: mastodon.v1.Account } {
  if (pathname === '/messages') return { composes: 'message' }
  const mention = profiles.get(profileOf(pathname))
  return mention ? { composes: 'mention', mention } : { composes: 'post' }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export const useComposes = (pathname: string): Composes =>
  useSyncExternalStore(subscribe, () => composedAt(pathname).composes)

/** `composedAt` for the page's own button. It listens before the page around it
    says whose profile it is, so the button is never painted as another. */
export function useComposedAt(pathname: string): ReturnType<typeof composedAt> {
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  useLayoutEffect(() => subscribe(redraw), [])
  return composedAt(pathname)
}
