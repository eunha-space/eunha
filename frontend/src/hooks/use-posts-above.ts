import { useEffect, useRef, useState } from 'react'

import type { mastodon } from '../masto.ts'
import { getStatusContext, getStatuses } from '../api.ts'
import type { TimelineRow } from '../lib/statuses.ts'

/**
 * What the home timeline shows above a row that starts with a reply, as X
 * shows it: the conversation's first post and the post the reply answers,
 * which may be the same one, and the ids of the posts between the two.
 */
export type Above = { posts: mastodon.v1.Status[]; skipped: string[] }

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
 */
export function withoutRepeats(
  rows: TimelineRow[],
  above: ReadonlyMap<string, Above>,
  groupBoosts: boolean,
): TimelineRow[] {
  const shown = new Set<string>()
  const answered = new Set<string>()
  return rows.filter((row) => {
    const posts = row.kind === 'thread' ? row.posts : [row.status]
    if (posts[0].reblog) return !groupBoosts || !answered.has(posts[0].reblog.id)
    if (posts.every((p) => shown.has(p.id))) return false
    const lead = rowLead(row)
    const before = lead && above.get(lead.id)
    const ids = [...(before?.skipped ?? []), ...[...(before?.posts ?? []), ...posts].map((p) => p.id)]
    for (const id of ids) shown.add(id)
    for (const id of ids.slice(0, -1)) answered.add(id)
    return true
  })
}

let last: { token: string | null; above: ReadonlyMap<string, Above> } | null = null
const KEPT = 500

/**
 * Fetches, once each, what goes above the rows that start with a reply,
 * keyed by that reply's id. The posts they answer come in batches of 20, and
 * so do the posts those answer, which is the whole of most conversations.
 * Only a longer one asks for the reply's context, to find its first post:
 * asking has the server walk a remote thread for replies, so it is not done
 * for every reply. What cannot be fetched is left out, down to a reply on
 * its own.
 */
export function usePostsAbove(rows: TimelineRow[] | null, token: string | null) {
  // Drawn again, a timeline starts with what it last had, so its posts do not
  // move as the answers come in once more.
  const [above, setAbove] = useState<ReadonlyMap<string, Above>>(() =>
    last && last.token === token ? last.above : new Map(),
  )
  useEffect(() => {
    if (above.size > 0) last = { token, above: new Map([...above].slice(-KEPT)) }
  }, [above, token])
  const asked = useRef(new Set<string>())
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!rows || !token) return
    const leads = rows
      .map(rowLead)
      .filter((s): s is mastodon.v1.Status => !!s && !asked.current.has(s.id))
    if (!leads.length) return
    for (const s of leads) asked.current.add(s.id)

    // Each is asked for once; a new page or a streamed post asks only for its
    // own, and an answer still lands after the rows have changed again.
    const add = (entries: [string, Above][]) => {
      if (!mounted.current || !entries.length) return
      setAbove((m) => new Map([...m, ...entries]))
    }

    const byIds = async (ids: string[]) =>
      new Map(
        (ids.length ? await getStatuses([...new Set(ids)], token) : []).map((p) => [p.id, p]),
      )
    const fetchAbove = async (batch: mastodon.v1.Status[]) => {
      const parents = await byIds(batch.map((s) => s.inReplyToId!))
      const answered = batch.flatMap((s) => {
        const parent = parents.get(s.inReplyToId!)
        return parent ? [{ id: s.id, parent }] : []
      })
      const grandparents = await byIds(
        answered.flatMap(({ parent }) => parent.inReplyToId ?? []),
      ).catch(() => new Map<string, mastodon.v1.Status>())
      const entries: [string, Above][] = []
      for (const { id, parent } of answered) {
        const grandparent = parent.inReplyToId ? grandparents.get(parent.inReplyToId) : undefined
        if (!grandparent?.inReplyToId) {
          entries.push([id, { posts: grandparent ? [grandparent, parent] : [parent], skipped: [] }])
          continue
        }
        getStatusContext(id, token)
          .then(({ ancestors }) => {
            const between = ancestors.slice(1).filter((p) => p.id !== parent.id)
            const root = ancestors[0]
            add([[id, root && root.id !== parent.id
              ? { posts: [root, parent], skipped: between.map((p) => p.id) }
              : { posts: [parent], skipped: [] }]])
          })
          .catch(() => add([[id, { posts: [parent], skipped: [] }]]))
      }
      add(entries)
    }
    for (let i = 0; i < leads.length; i += 20) {
      fetchAbove(leads.slice(i, i + 20)).catch(() => {})
    }
  }, [rows, token])

  return above
}
