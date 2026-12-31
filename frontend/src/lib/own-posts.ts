import { useMemo, useSyncExternalStore } from 'react'

import type { mastodon } from '../masto.ts'
import { fetchAbove } from './posts-above.ts'
import { isUnread } from './unread-posts.ts'

// What the reader has just posted from here. A timeline draws it as soon as
// the server has taken it, as Mastodon's web client does (`submitCompose`'s
// `insertIfOnline`), rather than once the stream brings it: the server sends
// it there only after it has gone to every follower, and not at all while the
// connection is down. Kept for a while, since a timeline loaded just after
// may not have it yet.
const KEPT_FOR_MS = 5 * 60 * 1000

interface OwnPost {
  status: mastodon.v1.Status
  token: string
  // The account may leave its own posts out of its home timeline
  // (`display_own_posts`).
  atHome: boolean
  at: number
}

let posts: readonly OwnPost[] = []
const listeners = new Set<() => void>()

function set(next: readonly OwnPost[]) {
  posts = next
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Puts a post just made on the timelines it belongs to. */
export function addOwnPost(status: mastodon.v1.Status, token: string, atHome: boolean) {
  // Direct messages are on no timeline.
  if (status.visibility === 'direct') return
  const add = (status: mastodon.v1.Status) => {
    const at = Date.now()
    set([{ status, token, atHome, at }, ...posts.filter((p) => at - p.at < KEPT_FOR_MS)])
  }
  // Home draws a reply under the posts above it, so it waits for them.
  const ready = fetchAbove(status, token)
  if (ready) void ready.then(add)
  else add(status)
}

/** For a post deleted since, so that no timeline puts it back. */
export function forgetOwnPost(id: string) {
  if (posts.some((p) => p.status.id === id)) set(posts.filter((p) => p.status.id !== id))
}

/**
 * The reader's own posts of the last few minutes that belong on a timeline.
 * One that names somebody is left to the stream on the local timeline, which
 * leaves out a post that opens by addressing someone.
 */
export function useOwnPosts(kind: 'home' | 'local' | 'public', token: string | null): mastodon.v1.Status[] {
  const all = useSyncExternalStore(subscribe, () => posts)
  return useMemo(
    () =>
      all
        .filter(({ status, token: by, atHome, at }) =>
          by === token &&
          Date.now() - at < KEPT_FOR_MS &&
          (kind === 'home'
            ? atHome
            : kind === 'local' &&
              status.visibility === 'public' &&
              status.mentions.length === 0 &&
              (!status.inReplyToId || status.inReplyToAccountId === status.account.id)))
        .map(({ status }) => status),
    [all, kind, token],
  )
}

/** `items`, a timeline's posts, with those of `own` it lacks in their place, or
 *  under those the reader has yet to scroll up to. */
export function withOwnPosts(items: mastodon.v1.Status[], own: mastodon.v1.Status[]): mastodon.v1.Status[] {
  const known = new Set(items.map((s) => s.id))
  let next = items
  for (const status of own) {
    if (known.has(status.id)) continue
    const at = next.findIndex((other) => !isUnread(other) && BigInt(other.id) < BigInt(status.id))
    // Older than all it holds, it is on the next page, unless there is none.
    if (at < 0 && items.length) continue
    next = at < 0 ? [...next, status] : [...next.slice(0, at), status, ...next.slice(at)]
  }
  return next
}
