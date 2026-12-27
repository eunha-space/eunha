import type { mastodon } from '../masto.ts'
import { getPeopleHere, getRelationships } from '../api.ts'
import { getMeId } from '../me.ts'
import { directoryHasPeople } from '@/lib/server-meta.ts'

/** Who takes the place of suggestions when a server has none for a member, as
 *  a small one often does: the people of its directory whom they do not follow
 *  yet, and how the member stands with them. */
export async function strangersHere(
  token: string,
): Promise<{ people: mastodon.v1.Account[]; relationships: mastodon.v1.Relationship[] }> {
  const all = directoryHasPeople(true) ? (await getPeopleHere(token)).filter((a) => a.id !== getMeId()) : []
  const relationships = all.length ? await getRelationships(all.map((a) => a.id), token) : []
  const strangers = new Set(relationships.filter((r) => !r.following && !r.requested).map((r) => r.id))
  return { people: all.filter((a) => strangers.has(a.id)), relationships }
}
