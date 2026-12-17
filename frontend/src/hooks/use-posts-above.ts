import { useEffect, useRef, useState } from 'react'

import type { mastodon } from '../masto.ts'
import { getStatusContext, getStatuses } from '../api.ts'
import type { TimelineRow } from '../lib/statuses.ts'

/**
 * What the home timeline shows above a row that starts with a reply, as X
 * shows it: the conversation's first post and the post the reply answers,
 * which may be the same one, and how many posts lie between the two.
 */
export type Above = { posts: mastodon.v1.Status[]; skipped: number }

/** The post a row starts with, when that post is a reply. */
export function rowLead(row: TimelineRow): mastodon.v1.Status | undefined {
  const lead = row.kind === 'thread' ? row.posts[0] : row.status
  return !lead.reblog && lead.inReplyToId ? lead : undefined
}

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
  const [above, setAbove] = useState<ReadonlyMap<string, Above>>(new Map())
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
          entries.push([id, { posts: grandparent ? [grandparent, parent] : [parent], skipped: 0 }])
          continue
        }
        getStatusContext(id, token)
          .then(({ ancestors }) => {
            const between = ancestors.slice(1).filter((p) => p.id !== parent.id)
            const root = ancestors[0]
            add([[id, root && root.id !== parent.id
              ? { posts: [root, parent], skipped: between.length }
              : { posts: [parent], skipped: 0 }]])
          })
          .catch(() => add([[id, { posts: [parent], skipped: 0 }]]))
      }
      add(entries)
    }
    for (let i = 0; i < leads.length; i += 20) {
      fetchAbove(leads.slice(i, i + 20)).catch(() => {})
    }
  }, [rows, token])

  return above
}
