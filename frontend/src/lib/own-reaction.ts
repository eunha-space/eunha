import type { mastodon } from '../masto.ts'
import { reactedBy } from '../eunha-api.ts'

// A plain like is a red heart in a chat, and so counts with those who reacted
// with one: the two would look the same.
export const LIKE = '\u2764\ufe0f'

/** What the account `me` reacted to a message with, a plain like being
 *  `LIKE`; null when it did not. */
export function ownReaction(message: mastodon.v1.Status, me: string | null): string | null {
  const own = reactedBy(message).find((r) => r.account.id === me)
  if (own) return own.name ?? LIKE
  return message.favourited ? LIKE : null
}
