import type { mastodon } from '../masto.ts'

/**
 * Back-to-back notifications of the same kind, read as one: "A and B boosted
 * your post" in place of two lines. Only neighbours merge, so the list keeps
 * its order, and the notifications themselves stay as the server sent them:
 * paging, the read marker and the streaming updates all work on those, and
 * this is how they are drawn.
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

export function groupNotifications(items: mastodon.v1.Notification[]): NotificationGroup[] {
  const groups: (NotificationGroup & { merge: string | null })[] = []
  for (const n of items) {
    const merge = mergeKey(n)
    const last = groups.at(-1)
    if (merge && last?.merge === merge) {
      last.notifications.push(n)
      if (!last.accounts.some((a) => a.id === n.account.id)) last.accounts.push(n.account)
      continue
    }
    groups.push({ merge, notification: n, notifications: [n], accounts: [n.account], key: n.id })
  }
  // Keyed by the oldest, so one that streams in on top joins the entry rather
  // than drawing it anew. The key changes only when an older page carries the
  // run on, down where the reader is loading more.
  return groups.map(({ notification, notifications, accounts }) => ({
    notification,
    notifications,
    accounts,
    key: notifications.at(-1)!.id,
  }))
}
