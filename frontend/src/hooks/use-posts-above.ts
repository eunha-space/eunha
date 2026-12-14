import { useEffect, useRef, useState } from 'react'

import type { mastodon } from '../masto.ts'
import { getStatusContext, getStatuses } from '../api.ts'
import type { TimelineRow } from '../lib/statuses.ts'

/**
 * What the home timeline shows above a row that starts with a reply, as X
 * shows it: the post it answers, or, for a thread of its author's own whose
 * start is not loaded, the thread's first post and how many lie between.
 */
export type Above = { post: mastodon.v1.Status; skipped: number }

/** The post a row starts with, when that post is a reply. */
export function rowLead(row: TimelineRow): mastodon.v1.Status | undefined {
  const lead = row.kind === 'thread' ? row.posts[0] : row.status
  return !lead.reblog && lead.inReplyToId ? lead : undefined
}

const ownReply = (s: mastodon.v1.Status) => s.inReplyToAccountId === s.account.id

/**
 * Fetches, once each, what goes above the rows that start with a reply,
 * keyed by that reply's id. A reply to someone else needs only the post it
 * answers, and those come in batches of 20; a thread of one's own needs its
 * start, which only the reply's context gives. A post that cannot be fetched
 * leaves its reply on its own.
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

    const others = leads.filter((s) => !ownReply(s))
    for (let i = 0; i < others.length; i += 20) {
      const batch = others.slice(i, i + 20)
      getStatuses([...new Set(batch.map((s) => s.inReplyToId!))], token)
        .then((parents) => {
          const byId = new Map(parents.map((p) => [p.id, p]))
          add(
            batch.flatMap((s): [string, Above][] => {
              const post = byId.get(s.inReplyToId!)
              return post ? [[s.id, { post, skipped: 0 }]] : []
            }),
          )
        })
        .catch(() => {})
    }
    for (const s of leads.filter(ownReply)) {
      getStatusContext(s.id, token)
        .then(({ ancestors }) => {
          const root = ancestors[0]
          if (root) add([[s.id, { post: root, skipped: ancestors.length - 1 }]])
        })
        .catch(() => {})
    }
  }, [rows, token])

  return above
}
