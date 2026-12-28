// The posts and people drawn since the page was loaded. A post or a profile is
// mostly opened from where it is on screen already, so its page starts from
// that, not from a placeholder, and puts in what the server says as it comes.
import type { mastodon } from '../masto.ts'
import { kept } from './kept.ts'
import { knowMessage } from './open-chats.ts'

const posts = kept<mastodon.v1.Status>(500)
const accounts = kept<mastodon.v1.Account>(500)

export function knowAccount(account: mastodon.v1.Account) {
  accounts.set(account.acct.toLowerCase(), account)
}

/** By the handle in its address, without the `@` it starts with. */
export const knownAccount = (handle: string) => accounts.get(handle.toLowerCase())

export function knowPost(post: mastodon.v1.Status) {
  knowAccount(post.account)
  if (post.visibility === 'direct') knowMessage(post)
  else posts.set(post.id, post)
}

export const knownPost = (id: string) => posts.get(id)

/** Notifications whose group was opened, by id. */
export const openedNotifications = kept<mastodon.v1.Notification>(20)

/** How the reader and an account stand, by the account's id. */
export const relationships = kept<mastodon.v1.Relationship>(500)

/** The posts around one that was opened, by its id. */
export const threads = kept<mastodon.v1.Context>(20)
