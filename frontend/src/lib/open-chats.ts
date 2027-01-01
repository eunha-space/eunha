// What the page already knows of the chats it has shown or been told of, so
// that opening one draws it at once instead of finding out piece by piece that
// the post is a message, whom it is with and what was said. Kept until the
// page is reloaded, and always asked for again once drawn.
import type { mastodon } from '../masto.ts'
import { getChatMessages, getStatusContextWithRefresh } from '../api.ts'
import { getToken } from '../auth.ts'
import { kept } from './kept.ts'

/** The messages of a chat loaded so far, and the `maxId` of the page before. */
export type Chat = { messages: mastodon.v1.Status[]; next: string | null }

/** Each message once, as the last of `messages` has it. */
export const byId = (messages: mastodon.v1.Status[]) =>
  [...new Map(messages.map((m) => [m.id, m])).values()]

/**
 * `before` with the chat's newest page in it. The page says what is there from
 * its oldest message on, so one deleted since is gone; what was loaded further
 * back stays, unless more came meanwhile than a page holds, and there is a gap.
 */
export function withNewest(before: Chat | null, page: Chat): Chat {
  if (!before || !page.next) return page
  const oldest = BigInt(page.next)
  const older = before.messages.filter((m) => BigInt(m.id) < oldest)
  const joined = older.length > 0 && before.messages.some((m) => BigInt(m.id) >= oldest)
  return joined ? { messages: [...page.messages, ...older], next: before.next } : page
}

/** Everyone a message is between, the reader too, as the server is asked for its chat. */
export const accountIdsOf = (message: mastodon.v1.Status) =>
  [...new Set([message.account.id, ...message.mentions.map((m) => m.id)])]

type Known = { message: mastodon.v1.Status; people: mastodon.v1.Account[] }
type Kept = { chat: Chat; context: mastodon.v1.Context | null }
type Ahead = {
  id: string
  page: ReturnType<typeof getChatMessages>
  context: ReturnType<typeof getStatusContextWithRefresh>
}

const known = kept<Known>(200)
const chats = kept<Kept>(20)
const coming = new Map<string, Ahead>()

/** The names of group chats, by whom they are with (`audienceKey`). */
export const chatNames = kept<string | null>(200)

/** A message whose chat may be opened next, and who else is in it, if known. */
export function knowMessage(message: mastodon.v1.Status, people?: mastodon.v1.Account[]) {
  if (message.visibility !== 'direct') return
  known.set(message.id, { message, people: people ?? known.get(message.id)?.people ?? [] })
}

export const knownMessage = known.get

/** Keeps the chat with `people` (`audienceKey`) as it was last drawn. */
export const keepChat = chats.set

export const keptChat = chats.get

/**
 * Asks for the chat `message` is in as its row is pressed, which is a moment
 * before it opens. One kept with that message in it opens without.
 */
export function fetchAhead(people: string, message: mastodon.v1.Status) {
  const token = getToken()
  if (!token || coming.has(people) || keptChat(people)?.chat.messages.some((m) => m.id === message.id)) return
  const ahead: Ahead = {
    id: message.id,
    page: getChatMessages(token, accountIdsOf(message)),
    context: getStatusContextWithRefresh(message.id, token),
  }
  coming.set(people, ahead)
  Promise.all([ahead.page, ahead.context])
    .then(([page, { context }]) => {
      const chat = withNewest(chats.get(people)?.chat ?? null, { messages: page.items, next: page.next })
      chats.set(people, { chat, context })
    })
    // The chat asks again as it opens.
    .catch(() => {})
    .finally(() => coming.delete(people))
}

// The last message of each chat all of whose messages were deleted here, by
// whom it is with (`audienceKey`): the server may go on listing it for a moment.
const emptied = new Map<string, string>()

/** Nothing is left of the chat with `people`, `last` having been deleted. */
export const chatEmptied = (people: string, last: string) => emptied.set(people, last)

/** Whether a listed chat is one emptied here, with nothing said in it since. */
export function isChatEmptied(people: string, last: string | undefined) {
  const gone = emptied.get(people)
  return gone !== undefined && (last === undefined || last === gone)
}

/** What `fetchAhead` asked for and is still waiting on, for the chat opened at `id`. */
export function aheadOf(people: string, id: string): Ahead | undefined {
  const ahead = coming.get(people)
  return ahead?.id === id ? ahead : undefined
}

/** The page of the chat with `accounts`, whether or not there is one yet. */
export const chatPath = (accounts: mastodon.v1.Account[]) =>
  `/messages/${accounts.map((a) => `@${a.acct}`).join(',')}`
