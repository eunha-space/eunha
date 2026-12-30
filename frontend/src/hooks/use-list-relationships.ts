import { useEffect, useState } from 'react'

import type { mastodon } from '../masto.ts'
import { getRelationships } from '../api.ts'
import { getMeId } from '../me.ts'
import { relationships as knownRelationships } from '@/lib/known.ts'

/**
 * Each person's relationship to the reader, so each row of a list can be
 * followed from it — Follow back, for a follower not followed yet — as on
 * Mastodon. Asked about a page at a time, as the pages come in.
 */
export function useListRelationships(accounts: mastodon.v1.Account[] | null, token: string | null) {
  const [relationships, setRelationships] = useState<Record<string, mastodon.v1.Relationship>>({})
  const meId = getMeId()
  const unknownKey = token
    ? (accounts ?? [])
        .filter((a) => a.id !== meId && !(a.id in relationships))
        .map((a) => a.id)
        .join(',')
    : ''
  useEffect(() => {
    if (!token || !unknownKey) return
    let cancelled = false
    getRelationships(unknownKey.split(','), token)
      .then((rels) => {
        for (const r of rels) knownRelationships.set(r.id, r)
        if (cancelled) return
        setRelationships((all) => ({ ...all, ...Object.fromEntries(rels.map((r) => [r.id, r])) }))
      })
      .catch(() => {
        if (!cancelled) setFailed(unknownKey)
      })
    return () => {
      cancelled = true
    }
  }, [unknownKey, token])
  // Those that have failed to come are waited for no longer.
  const [failed, setFailed] = useState('')
  const setRelationship = (r: mastodon.v1.Relationship) => {
    knownRelationships.set(r.id, r)
    setRelationships((all) => ({ ...all, [r.id]: r }))
  }
  const relationshipOf = (id: string) =>
    token && id !== meId ? (relationships[id] ?? knownRelationships.get(id)) : undefined
  /** Whether the answer about someone in the list is yet to come. */
  const isAsked = (id: string) =>
    !!token && id !== meId && !relationshipOf(id) && unknownKey !== failed && unknownKey.split(',').includes(id)
  return { relationshipOf, setRelationship, isAsked }
}
