import { useSyncExternalStore } from 'react'
import { MastoHttpError } from 'masto'

import { getNotificationsUnreadCount } from '../api.ts'
import { getActiveAccountId, getSavedAccounts } from '../auth.ts'

const POLL_MS = 60_000
const FRESH_MS = 10_000

// Kept for the page's life, as every navigation remounts the rail and the
// phone's bar: switching accounts and signing out load the page again.
let counts: ReadonlyMap<string, number> = new Map()
let askedAt = -Infinity
let polling = false
const listeners = new Set<() => void>()

/**
 * Asks how many notifications each of the other accounts in the switcher has
 * unread, each with its own token, unless they were asked within `freshMs`.
 * An account whose sign-in the server no longer takes has no count. It stays
 * in the switcher, as `forgetToken` would load every other tab again:
 * switching to it says that it was signed out.
 */
export function refreshOtherUnread(freshMs = FRESH_MS) {
  if (document.hidden || Date.now() - askedAt < freshMs) return
  const active = getActiveAccountId()
  const others = getSavedAccounts().filter(({ account }) => account.id !== active)
  if (others.length === 0) return
  askedAt = Date.now()
  for (const { account, token } of others) {
    getNotificationsUnreadCount(token)
      .then((count) => keep(account.id, count))
      .catch((error: unknown) => {
        // Any other failure keeps the last count, as the account in use's does.
        if (error instanceof MastoHttpError && (error.statusCode === 401 || error.statusCode === 403)) {
          keep(account.id, 0)
        }
      })
  }
}

function keep(id: string, count: number) {
  if ((counts.get(id) ?? 0) === count) return
  counts = new Map(counts).set(id, count)
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  refreshOtherUnread(POLL_MS)
  if (!polling) {
    polling = true
    const poll = () => {
      if (listeners.size > 0) refreshOtherUnread()
    }
    window.setInterval(poll, POLL_MS)
    // A page out of sight does not ask, and catches up when it is back.
    document.addEventListener('visibilitychange', poll)
  }
  return () => {
    listeners.delete(listener)
  }
}

/**
 * How many notifications each of the other accounts in the switcher has
 * unread, by account id, for the dot on the switcher and the counts in it.
 * Only notifications, as on Notifications itself: direct messages are left
 * out.
 */
export function useOtherUnread(): ReadonlyMap<string, number> {
  return useSyncExternalStore(subscribe, () => counts)
}

/** Whether any of them has some. */
export function useHasOtherUnread(): boolean {
  return [...useOtherUnread().values()].some((count) => count > 0)
}
