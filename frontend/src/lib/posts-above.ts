import type { mastodon } from '../masto.ts'
import { getStatusesWithAbove } from '../api.ts'
import type { TimelineRow } from './statuses.ts'
import { isBeingRead } from './unread-posts.ts'

/**
 * What the home timeline shows above a row that starts with a reply, as X
 * shows it: the conversation's first post and the post the reply answers,
 * which may be the same one, and the ids of the posts between the two.
 *
 * The server sends it on the reply (`with_above`), so that a row is drawn
 * whole: posts put in above one already on screen would push down everything
 * under them. A reply without it is drawn on its own.
 */
export type Above = { posts: mastodon.v1.Status[]; skipped: string[] }
type WithAbove = mastodon.v1.Status & { above?: Above }

const NOTHING: Above = { posts: [], skipped: [] }

export const aboveOf = (status: mastodon.v1.Status) => (status as WithAbove).above

/** `status` with what `from`, an older copy of it, has above it. */
export function keepAbove(status: mastodon.v1.Status, from: mastodon.v1.Status): mastodon.v1.Status {
  const above = aboveOf(status) ?? aboveOf(from)
  return above ? ({ ...status, above } as WithAbove) : status
}

// How long a reply that has just come in waits for the posts above it before
// it is drawn without them.
const WAIT = 5000

/**
 * A post that came in by itself, from the stream or the composer, with the
 * posts above it: `null` when there is nothing to wait for. One that takes
 * too long or fails is as good as none, and stays so rather than have them
 * put in late.
 */
export function fetchAbove(
  status: mastodon.v1.Status,
  token: string,
): Promise<mastodon.v1.Status> | null {
  if (status.reblog || !status.inReplyToId || aboveOf(status)) return null
  const given = new Promise<undefined>((resolve) => window.setTimeout(resolve, WAIT))
  const asked = getStatusesWithAbove([status.id], token).then(
    (found) => found[0] && aboveOf(found[0]),
    () => undefined,
  )
  return Promise.race([asked, given]).then(
    (above) => ({ ...status, above: above ?? NOTHING }) as WithAbove,
  )
}

/** What goes above each row that starts with a reply, by that reply's id. */
export function postsAbove(rows: TimelineRow[]): ReadonlyMap<string, Above> {
  const above = new Map<string, Above>()
  for (const row of rows) {
    const lead = rowLead(row)
    const own = lead && aboveOf(lead)
    if (own) above.set(lead.id, own)
  }
  return above
}

/** The post a row starts with, when that post is a reply. */
export function rowLead(row: TimelineRow): mastodon.v1.Status | undefined {
  const lead = row.kind === 'thread' ? row.posts[0] : row.status
  return !lead.reblog && lead.inReplyToId ? lead : undefined
}

/**
 * Leaves out the rows whose posts are all in a conversation further up, as X
 * does: the newest row of a conversation is the one that shows it. Posts
 * behind a conversation's "Show more" link count as in it. A row with a post
 * of its own stays, even when what is above that post is shown already: X
 * drops it, and with it a reply nothing else on the timeline shows. A boost
 * goes too when a conversation further up has the post it boosts above its
 * newest, unless the reader does not have boosts grouped (`groupBoosts`).
 *
 * Posts that went in above others are gathered by themselves (`runsOf`), and
 * `shown` is what those further up have shown, which this adds to: a
 * conversation that has a new reply is not listed again where it was, unless it
 * is on screen there (`isBeingRead`).
 */
export function withoutRepeats(
  rows: TimelineRow[],
  above: ReadonlyMap<string, Above>,
  groupBoosts: boolean,
  shown = new Set<string>(),
): TimelineRow[] {
  const answered = new Set<string>()
  return rows.filter((row) => {
    const posts = row.kind === 'thread' ? row.posts : [row.status]
    if (posts[0].reblog) return !groupBoosts || !answered.has(posts[0].reblog.id)
    if (posts.every((p) => shown.has(p.id))) return posts.some(isBeingRead)
    const lead = rowLead(row)
    const before = lead && above.get(lead.id)
    const ids = [...(before?.skipped ?? []), ...[...(before?.posts ?? []), ...posts].map((p) => p.id)]
    for (const id of ids) shown.add(id)
    for (const id of ids.slice(0, -1)) answered.add(id)
    return true
  })
}
