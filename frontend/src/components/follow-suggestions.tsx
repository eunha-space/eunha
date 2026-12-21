import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { X } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { dismissSuggestion, getCachedInstance, getRelationships, getSuggestions } from '../api.ts'
import { AccountRow } from '@/components/account-row.tsx'
import { FollowButton } from '@/components/follow-button.tsx'
import { Button } from '@/components/ui/button.tsx'
import { AccountListSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'
import { errorMessage } from '@/lib/utils.ts'
import { directoryHasPeople } from '@/lib/server-meta.ts'

// Why an account is suggested, in the words Mastodon's Explore uses: the
// first of its reasons, as upstream's card shows only that one. Shown once
// above each group of accounts suggested for the same reason.
function reason(source: mastodon.v1.SuggestionSource | undefined, domain: string, name: string) {
  switch (source) {
    case 'friends_of_friends':
      return t({ id: 'follow_suggestions.friends_of_friends_longer', defaultMessage: 'Popular among people you follow' })
    case 'similar_to_recently_followed':
      return t({ id: 'follow_suggestions.similar_to_recently_followed_longer', defaultMessage: 'Similar to profiles you recently followed' })
    case 'featured':
      // Mastodon names the team by the domain; the server's name reads better.
      return t({ id: 'eunha.follow_suggestions.hand_picked_by_the_team', defaultMessage: 'Hand-picked by the {name} team' }, { name })
    case 'most_followed':
    case 'most_interactions':
      return t({ id: 'follow_suggestions.popular_suggestion_longer', defaultMessage: 'Popular on {domain}' }, { domain })
    default:
      return null
  }
}

// People to follow, for a member: Mastodon's Explore → People. On an instance
// too small for anything to trend this is the tab with something in it, since
// suggestions come from who is followed and active here rather than from a
// threshold. One page, as `/api/v2/suggestions` has no more.
//
// `onFollow` hears of each follow or request made from the list, so a page
// that shows it in place of an empty timeline can offer the new posts.
export function FollowSuggestions({ token, onFollow }: { token: string; onFollow?: () => void }) {
  const [items, setItems] = useState<mastodon.v1.Suggestion[] | null>(null)
  const [relationships, setRelationships] = useState<Record<string, mastodon.v1.Relationship>>({})
  const [error, setError] = useState<string | null>(null)
  const domain = getCachedInstance()?.domain ?? window.location.host
  const name = getCachedInstance()?.title || domain

  useEffect(() => {
    let cancelled = false
    getSuggestions(token)
      .then(async (suggestions) => {
        if (cancelled) return
        setItems(suggestions)
        if (!suggestions.length) return
        try {
          const found = await getRelationships(suggestions.map((s) => s.account.id), token)
          if (!cancelled) setRelationships(Object.fromEntries(found.map((r) => [r.id, r])))
        } catch {
          // No follow buttons, then; the people still show.
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorMessage(e))
      })
    return () => {
      cancelled = true
    }
  }, [token])

  // Dropped from the list at once, as upstream's card is; a failure to record
  // it only means the account may come back next time.
  const dismiss = (id: string) => {
    setItems((list) => list?.filter((s) => s.account.id !== id) ?? null)
    dismissSuggestion(id, token).catch(() => {})
  }

  if (error) return <p className="text-destructive text-sm">{error}</p>
  if (items === null) return <AccountListSkeleton />
  if (!items.length) {
    // A new member follows no one yet, so there may be no suggestions at all;
    // the directory is where to find someone to start with.
    return directoryHasPeople(true) ? (
      <p className="text-muted-foreground text-sm">
        {t({ id: 'eunha.explore.no_suggestions_yet_directory', defaultMessage: 'No one to suggest yet.' })}{' '}
        <Link to="/explore/directory" className="text-foreground underline">
          {t({ id: 'eunha.explore.browse_the_directory', defaultMessage: 'Browse the directory' })}
        </Link>
      </p>
    ) : (
      <p className="text-muted-foreground text-sm">
        {t({ id: 'eunha.explore.no_suggestions_yet', defaultMessage: 'No one to suggest yet. Follow a few people, and suggestions will appear here.' })}
      </p>
    )
  }
  const dismissLabel = t({ id: 'follow_suggestions.dismiss', defaultMessage: "Don't show again" })
  // Grouped by reason, each reason said once above its group rather than
  // above every row: on a small instance nearly everyone is "Popular on …".
  // The sort is stable, so each group keeps the server's order.
  const why = (s: mastodon.v1.Suggestion) => reason(s.sources?.[0], domain, name)
  const reasons = [...new Set(items.map(why))]
  const grouped = [...items].sort((a, b) => reasons.indexOf(why(a)) - reasons.indexOf(why(b)))
  return (
    <div className="space-y-1">
      {grouped.map((suggestion, i) => {
        const { account } = suggestion
        const relationship = relationships[account.id]
        const heading = why(suggestion)
        const first = i === 0 || why(grouped[i - 1]) !== heading
        return (
          <div key={account.id}>
            {heading && first && (
              <div className={`text-muted-foreground px-2 text-xs ${i === 0 ? 'pt-1' : 'pt-4'}`}>{heading}</div>
            )}
            <AccountRow
              account={account}
              action={
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={dismissLabel}
                    title={dismissLabel}
                    onClick={() => dismiss(account.id)}
                  >
                    <X aria-hidden />
                  </Button>
                  {relationship && (
                    <FollowButton
                      account={account}
                      relationship={relationship}
                      token={token}
                      onChange={(r) => {
                        if ((r.following || r.requested) && !(relationship.following || relationship.requested)) onFollow?.()
                        setRelationships((all) => ({ ...all, [r.id]: r }))
                      }}
                    />
                  )}
                </div>
              }
            />
          </div>
        )
      })}
    </div>
  )
}
