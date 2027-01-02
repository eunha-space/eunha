// The posts that went in above the reader by themselves (`useStatusStreaming`)
// and that they have not scrolled up to yet. Known by the posts, so that a
// timeline gone back to still has them.
import type { mastodon } from '../masto.ts'

type Status = mastodon.v1.Status

const unread = new WeakSet<Status>()
const groups = new WeakMap<Status, number>()
const cuts = new WeakMap<Status, number>()
let lastGroup = 0

export const isUnread = (status: Status) => unread.has(status)

/**
 * Which posts `status` is drawn among. Posts that went in above others leave
 * the rows of those as they are, for the reader who is looking at them: a
 * conversation or a thread is gathered within a group, not across them. What a
 * page of the timeline held is in group 0.
 */
export const groupOf = (status: Status) => groups.get(status) ?? 0

/** `to`, which stands in for `from`, being as unread and in the same group. */
export function carryUnread(to: Status, from: Status): Status {
  if (unread.has(from)) unread.add(to)
  const group = groups.get(from)
  if (group) groups.set(to, group)
  const cut = cuts.get(from)
  if (cut) cuts.set(to, cut)
  if (beingRead.has(from)) beingRead.add(to)
  return to
}

/**
 * How much of a timeline with `items`, from its top, is over the start of the
 * page, where it cannot be scrolled to yet (`useStatusStreaming`). Known by its
 * first post, as the page's place, kept with the posts, goes with it.
 */
export const cutOf = (items: Status[] | null) => (items?.length && cuts.get(items[0])) || 0

export function setCut(items: Status[], cut: number) {
  if (cut) cuts.set(items[0], cut)
  else cuts.delete(items[0])
}

export function markUnread(posts: Status[]) {
  for (const post of posts) unread.add(post)
}

/** Has `posts`, about to go in above `items`, be drawn among the ones on top
 *  while the reader has got to none of those, whose rows no one has seen, and
 *  otherwise by themselves. */
export function putAmong(posts: Status[], items: Status[]) {
  const top = items.length ? groupOf(items[0]) : 0
  const joins = top !== 0 && items.every((s) => groupOf(s) !== top || isUnread(s))
  const group = joins ? top : ++lastGroup
  for (const post of posts) groups.set(post, group)
}

// Those of the rows that were on screen when others last went in above: they
// stay there even if their conversations are among those.
const beingRead = new WeakSet<Status>()

export const isBeingRead = (status: Status) => beingRead.has(status)

/** Has the posts of `items` with these `ids` be the ones being read. */
export function setBeingRead(items: Status[], ids: string[]) {
  for (const item of items) {
    if (ids.includes(item.id)) beingRead.add(item)
    else beingRead.delete(item)
  }
}

/** `items` in the runs that are gathered apart (`groupOf`). */
export function runsOf(items: Status[]): Status[][] {
  const runs: Status[][] = []
  for (const item of items) {
    const run = runs.at(-1)
    if (run && groupOf(run[0]) === groupOf(item)) run.push(item)
    else runs.push([item])
  }
  return runs
}

/** One timeline's, newest first. Apart from its other state, as it changes
 *  while the reader scrolls and only the button shows it. */
export interface UnreadPosts {
  get: () => Status[]
  set: (posts: Status[]) => void
  subscribe: (listener: () => void) => () => void
}

export function unreadPosts(): UnreadPosts {
  let posts: Status[] = []
  const listeners = new Set<() => void>()
  return {
    get: () => posts,
    set: (next) => {
      for (const post of posts) if (!next.includes(post)) unread.delete(post)
      if (next.length === posts.length && next.every((post, i) => post === posts[i])) return
      posts = next
      listeners.forEach((listener) => listener())
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
