import { useEffect, useState } from 'react'

import type { mastodon } from '../masto.ts'
import { getNewPeopleHere, getRelationships } from '../api.ts'
import { getMeId } from '../me.ts'
import { AccountRow, AMONG_POSTS } from '@/components/account-row.tsx'
import { FollowButton } from '@/components/follow-button.tsx'
import { t } from '@/i18n.tsx'
import { directoryHasPeople } from '@/lib/server-meta.ts'
import { cn } from '@/lib/utils.ts'

const NEW_FOR = 7 * 24 * 60 * 60_000
const SHOWN = 3

/**
 * Who joined this server in the last week and has posted, among the local
 * timeline's first posts. A new member's posts reach nobody's home timeline,
 * and only the staff are told of a sign-up, so this is where the people here
 * find out there is someone to welcome. Those already followed are left out.
 */
export function NewHere({ token }: { token: string }) {
  const [people, setPeople] = useState<mastodon.v1.Account[]>([])
  const [relationships, setRelationships] = useState<Record<string, mastodon.v1.Relationship>>({})
  useEffect(() => {
    if (!directoryHasPeople(true)) return
    let cancelled = false
    const load = async () => {
      const since = Date.now() - NEW_FOR
      const recent = (await getNewPeopleHere(token)).filter(
        (account) => account.id !== getMeId() && Date.parse(account.createdAt) >= since,
      )
      if (!recent.length || cancelled) return
      const found = await getRelationships(recent.map((account) => account.id), token)
      if (cancelled) return
      const strangers = new Set(found.filter((r) => !r.following && !r.requested).map((r) => r.id))
      setRelationships(Object.fromEntries(found.map((r) => [r.id, r])))
      setPeople(recent.filter((account) => strangers.has(account.id)).slice(0, SHOWN))
    }
    // Something beside the posts: without it, the timeline is as it was.
    load().catch(() => {})
    return () => {
      cancelled = true
    }
  }, [token])

  if (!people.length) return null
  return (
    <section aria-labelledby="new-here" className={cn('space-y-1 pt-3 pb-1', AMONG_POSTS)}>
      <h2 id="new-here" className="px-2 font-semibold">
        {t({ id: 'eunha.new_here.heading', defaultMessage: 'New here, say hello' })}
      </h2>
      {people.map((account) => (
        <AccountRow
          key={account.id}
          account={account}
          bio
          action={
            relationships[account.id] && (
              <FollowButton
                account={account}
                relationship={relationships[account.id]}
                token={token}
                onChange={(r) => setRelationships((all) => ({ ...all, [r.id]: r }))}
              />
            )
          }
        />
      ))}
    </section>
  )
}
