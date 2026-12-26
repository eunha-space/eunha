// What the reader did to a post, for the copies of it that do not know: the
// timeline it is in is brought back as it was loaded, before the like or the
// vote, whichever page that was made on.
import type { mastodon } from '../masto.ts'
import { kept } from './kept.ts'

type Entity = mastodon.v1.Status | mastodon.v1.Poll

const posts = kept<{ now: mastodon.v1.Status; at: number }>(500)
const polls = kept<{ now: mastodon.v1.Poll; at: number }>(500)

// When each copy was first drawn. One drawn first after the reader's act came
// from the server after it, and knows better.
let clock = 0
const drawn = new WeakMap<Entity, number>()

function drawnAt(copy: Entity): number {
  const at = drawn.get(copy) ?? ++clock
  drawn.set(copy, at)
  return at
}

/** Notes a post as the server gave it back for something done to it. */
export function actedOn(post: mastodon.v1.Status) {
  const at = ++clock
  drawn.set(post, at)
  if (post.poll && !drawn.has(post.poll)) drawn.set(post.poll, at)
  posts.set(post.id, { now: post, at })
}

/** The same of a poll voted in. */
export function votedIn(poll: mastodon.v1.Poll) {
  const at = ++clock
  drawn.set(poll, at)
  polls.set(poll.id, { now: poll, at })
}

/** The post as the reader last left it, should this copy be older. */
export function currentPost(copy: mastodon.v1.Status): mastodon.v1.Status {
  const at = drawnAt(copy)
  const acted = posts.get(copy.id)
  return acted && acted.at > at ? acted.now : copy
}

export function currentPoll(copy: mastodon.v1.Poll): mastodon.v1.Poll {
  const at = drawnAt(copy)
  const voted = polls.get(copy.id)
  return voted && voted.at > at ? voted.now : copy
}
