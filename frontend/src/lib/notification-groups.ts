import type { mastodon } from '../masto.ts'

/**
 * Notifications of the same kind close together in time, read as one: "A and
 * B boosted your post" in place of two lines, even with a reply or a follow
 * in between. The entry stands where its newest is. The notifications
 * themselves stay as the server sent them: paging, the read marker and the
 * streaming updates all work on those, and this is how they are drawn.
 */
export interface NotificationGroup {
  /** The newest of them, which the entry shows for its post and its kind. */
  notification: mastodon.v1.Notification
  /** All of them, newest first. */
  notifications: mastodon.v1.Notification[]
  /** Who they are from, newest first, each once. */
  accounts: mastodon.v1.Account[]
  /** Stays put as newer ones join at the top, which they do as they arrive. */
  key: string
}

/**
 * What two neighbours must share to merge, or `null` for a kind that never
 * does. Boosts and favourites merge when they are of the same post, as
 * Mastodon groups them; follows and sign-ups merge whoever they are from.
 * Mentions, replies, quotes, edits and follow requests stay apart: each has
 * its own post or its own buttons.
 */
function mergeKey(n: mastodon.v1.Notification): string | null {
  switch (n.type) {
    case 'reblog':
    case 'favourite':
      return n.status ? `${n.type}:${(n.status.reblog ?? n.status).id}` : null
    case 'follow':
    case 'admin.sign_up':
      return n.type
    default:
      return null
  }
}

/**
 * How far apart in time a group may run, as Mastodon's grouped notifications
 * do (`Notification::Groups::MAXIMUM_GROUP_SPAN_HOURS`): a favourite this
 * morning and another last week are two pieces of news, not one.
 */
const MAXIMUM_GROUP_SPAN_MS = 12 * 60 * 60 * 1000

/**
 * Whether `older` is read as one with `newest`, the newest of its group:
 * `past` once it is too old for that, as all those before it are too.
 */
export function joins(newest: mastodon.v1.Notification, older: mastodon.v1.Notification): boolean | 'past' {
  if (Date.parse(newest.createdAt) - Date.parse(older.createdAt) >= MAXIMUM_GROUP_SPAN_MS) return 'past'
  const merge = mergeKey(newest)
  return merge !== null && merge === mergeKey(older)
}

export function groupNotifications(items: mastodon.v1.Notification[]): NotificationGroup[] {
  const groups: NotificationGroup[] = []
  // The newest group for each merge key, which an older notification of the
  // same key joins while it is within the span.
  const open = new Map<string, NotificationGroup>()
  for (const n of items) {
    const merge = mergeKey(n)
    const group = merge ? open.get(merge) : undefined
    if (group && joins(group.notification, n) === true) {
      group.notifications.push(n)
      if (!group.accounts.some((a) => a.id === n.account.id)) group.accounts.push(n.account)
      continue
    }
    const created = { notification: n, notifications: [n], accounts: [n.account], key: n.id }
    groups.push(created)
    if (merge) open.set(merge, created)
  }
  // Keyed by the oldest, so one that streams in on top joins the entry, which
  // moves up to it, rather than drawing it anew. The key changes only when an
  // older page carries the group on, down where the reader is loading more.
  return groups.map(({ notification, notifications, accounts }) => ({
    notification,
    notifications,
    accounts,
    key: notifications.at(-1)!.id,
  }))
}
