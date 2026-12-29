// The newest posts of the home timeline, kept in this browser so that opening
// the app draws them at once, in place of a placeholder, while the newest are
// fetched. Per account, as others' posts to their followers are among them,
// and forgotten as it signs out. Messages are left out: the timeline does not
// draw them.
import type { mastodon } from '../masto.ts'
import { getSavedAccounts } from '../auth.ts'

const LAST_HOME_KEY = 'eunha:last-home'
/** Posts older than this say nothing of what is going on. */
const KEPT_FOR_MS = 3 * 24 * 60 * 60 * 1000
const MOST_KEPT = 20

type Stored = Record<string, { at: number; posts: mastodon.v1.Status[] }>

function read(): Stored {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(LAST_HOME_KEY) ?? '{}')
    return all && typeof all === 'object' ? (all as Stored) : {}
  } catch {
    return {}
  }
}

function write(all: Stored) {
  const kept = Object.entries(all).filter(([, { at }]) => Date.now() - at < KEPT_FOR_MS)
  try {
    if (kept.length) localStorage.setItem(LAST_HOME_KEY, JSON.stringify(Object.fromEntries(kept)))
    else localStorage.removeItem(LAST_HOME_KEY)
  } catch {
    // No room left, which drafts need more than this does.
    localStorage.removeItem(LAST_HOME_KEY)
  }
}

/**
 * The home timeline of the account `token` signs in, as `useInfiniteFeed`
 * keeps it. By token rather than by the active account: a page keeps its posts
 * as it goes away, and when it goes because of a switch, the active account is
 * the next one already. A token signed out since keeps nothing.
 */
export function lastHomeOf(token: string) {
  const accountId = () => getSavedAccounts().find((entry) => entry.token === token)?.account.id
  return {
    read(): mastodon.v1.Status[] | null {
      const own = read()[accountId() ?? '']
      return own && Array.isArray(own.posts) && own.posts.length && Date.now() - own.at < KEPT_FOR_MS ? own.posts : null
    },
    write(posts: mastodon.v1.Status[]) {
      const id = accountId()
      if (!id) return
      const kept = posts.filter((post) => (post.reblog ?? post).visibility !== 'direct').slice(0, MOST_KEPT)
      write({ ...read(), [id]: { at: Date.now(), posts: kept } })
    },
  }
}

/** Forgets an account's, as it signs out. */
export function forgetLastHome(accountId: string) {
  const all = read()
  if (!(accountId in all)) return
  delete all[accountId]
  write(all)
}
