import { useEffect, useState, type RefObject } from 'react'

import type { mastodon } from '../masto.ts'
import { getNewPeopleHere, getRelationships } from '../api.ts'
import { getMeId } from '../me.ts'
import { AMONG_POSTS, PersonRow } from '@/components/account-row.tsx'
import { FollowButton } from '@/components/follow-button.tsx'
import { t } from '@/i18n.tsx'
import { kept } from '@/lib/kept.ts'
import { lateRow } from '@/lib/late-row.ts'
import { directoryHasPeople } from '@/lib/server-meta.ts'
import { cn } from '@/lib/utils.ts'

const NEW_FOR = 7 * 24 * 60 * 60_000
const SHOWN = 3

interface Newcomers {
  people: mastodon.v1.Account[]
  relationships: Record<string, mastodon.v1.Relationship>
  /** The row of the timeline they come after. */
  after: number
}

// As they were last drawn, for the next visit to start from.
const last = kept<Newcomers | null>(5)

/**
 * Who joined this server in the last week and has posted, among the local
 * timeline's first posts, or null while nobody has. A new member's posts reach
 * nobody's home timeline, and only the staff are told of a sign-up, so this is
 * where the people here find out there is someone to welcome. Those already
 * followed are left out. Not asked without a token.
 *
 * Asked for with the posts of `list` rather than after them, to go in after
 * row `from`, or further down if the posts were there first (`lateRow`).
 */
export function useNewHere(token: string | null, list: RefObject<HTMLElement | null>, from: number) {
  const [found, setFound] = useState<Newcomers | null>(() => (token && last.get('')) || null)
  const keep = (now: Newcomers | null) => {
    last.set('', now)
    setFound(now)
  }
  useEffect(() => {
    if (!token || !directoryHasPeople(true)) return
    let cancelled = false
    const load = async () => {
      const since = Date.now() - NEW_FOR
      const recent = (await getNewPeopleHere(token)).filter(
        (account) => account.id !== getMeId() && Date.parse(account.createdAt) >= since,
      )
      const known = recent.length ? await getRelationships(recent.map((account) => account.id), token) : []
      if (cancelled) return
      const strangers = new Set(known.filter((r) => !r.following && !r.requested).map((r) => r.id))
      const people = recent.filter((account) => strangers.has(account.id)).slice(0, SHOWN)
      keep(
        people.length
          ? {
              people,
              relationships: Object.fromEntries(known.map((r) => [r.id, r])),
              after: last.get('')?.after ?? lateRow(list.current, from),
            }
          : null,
      )
    }
    // Something beside the posts: without it, the timeline is as it was.
    load().catch(() => {})
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, list, from])
  if (!token || !found) return null
  const setRelationship = (r: mastodon.v1.Relationship) =>
    keep({ ...found, relationships: { ...found.relationships, [r.id]: r } })
  return { ...found, setRelationship }
}

export function NewHere({
  token,
  newcomers: { people, relationships, setRelationship },
}: {
  token: string
  newcomers: NonNullable<ReturnType<typeof useNewHere>>
}) {
  return (
    <section aria-labelledby="new-here" className={cn('pt-3', AMONG_POSTS)}>
      <h2 id="new-here" className="px-2 font-semibold">
        {t({ id: 'eunha.new_here.heading', defaultMessage: 'New here, say hello' })}
      </h2>
      {people.map((account, i) => (
        <PersonRow
          key={account.id}
          account={account}
          line={i > 0}
          action={
            relationships[account.id] && (
              <FollowButton
                account={account}
                relationship={relationships[account.id]}
                token={token}
                onChange={setRelationship}
              />
            )
          }
        />
      ))}
    </section>
  )
}
