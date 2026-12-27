import { useEffect, useState, type ReactNode } from 'react'
import { EyeOff, MoreHorizontal, X } from 'lucide-react'
import { toast } from 'sonner'

import { can } from '../admin-api.ts'
import type { mastodon } from '../masto.ts'
import { dismissSuggestion, getCachedInstance, getPeopleHere, getRelationships, getSuggestions, setFollow } from '../api.ts'
import { AccountRow } from '@/components/account-row.tsx'
import { FollowButton } from '@/components/follow-button.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Spinner } from '@/components/ui/spinner.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx'
import { AccountListSkeleton } from '@/components/skeletons.tsx'
import { useMyPermissions } from '@/hooks/use-my-permissions.ts'
import { t } from '@/i18n.tsx'
import { kept } from '@/lib/kept.ts'
import { setRecommended, useRecommendationChanges } from '@/lib/recommendations.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { directoryHasPeople } from '@/lib/server-meta.ts'
import { getMeId } from '../me.ts'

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

// The list as it was last drawn, for the next visit to start from.
const last = kept<{
  items: mastodon.v1.Suggestion[]
  suggested: boolean
  relationships: Record<string, mastodon.v1.Relationship>
}>(5)

// People to follow, for a member: Mastodon's Explore → People. On an instance
// too small for anything to trend this is the tab with something in it, since
// suggestions come from who is followed and active here rather than from a
// threshold. One page, as `/api/v2/suggestions` has no more.
//
// `onShowPosts` is for the page that shows the list in place of an empty
// timeline. A button above the list follows everyone in it at once, and once
// anyone is followed offers the posts they brought: one place for both, so that
// the list does not move under a finger on its way to the next person.
//
// A new or small server may have no suggestions; the people of its directory
// whom the member does not follow yet take their place. With nobody at all it
// draws `empty`, or nothing. `limit` shows only the first few, and `heading`
// comes above them, and only with them.
//
// To a moderator who may keep accounts out of the server's recommendations,
// the button that dismisses one offers that too.
export function FollowSuggestions({
  token,
  onShowPosts,
  limit,
  heading,
  empty = null,
  className,
}: {
  token: string
  onShowPosts?: () => void
  limit?: number
  heading?: ReactNode
  empty?: ReactNode
  className?: string
}) {
  const [before] = useState(() => last.get(''))
  const [items, setItems] = useState<mastodon.v1.Suggestion[] | null>(before?.items ?? null)
  // Whether they are suggestions, which can be dismissed, or the directory's.
  const [suggested, setSuggested] = useState(before?.suggested ?? true)
  const [relationships, setRelationships] = useState<Record<string, mastodon.v1.Relationship>>(before?.relationships ?? {})
  const [error, setError] = useState<string | null>(null)
  const [followed, setFollowed] = useState(false)
  const [followingAll, setFollowingAll] = useState(false)
  const mayHide = can(useMyPermissions(token).permissions, 'manage_taxonomies')
  const changes = useRecommendationChanges()
  const domain = getCachedInstance()?.domain ?? window.location.host
  const name = getCachedInstance()?.title || domain

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      const suggestions = await getSuggestions(token)
      if (cancelled) return
      if (suggestions.length) {
        setSuggested(true)
        setItems(suggestions)
        try {
          const found = await getRelationships(suggestions.map((s) => s.account.id), token)
          if (!cancelled) setRelationships(Object.fromEntries(found.map((r) => [r.id, r])))
        } catch {
          // No follow buttons, then; the people still show.
        }
        return
      }
      const people = directoryHasPeople(true)
        ? (await getPeopleHere(token)).filter((a) => a.id !== getMeId())
        : []
      const found = people.length ? await getRelationships(people.map((a) => a.id), token) : []
      if (cancelled) return
      const strangers = new Set(found.filter((r) => !r.following && !r.requested).map((r) => r.id))
      setSuggested(false)
      setRelationships(Object.fromEntries(found.map((r) => [r.id, r])))
      setItems(people.filter((a) => strangers.has(a.id)).map((account) => ({ account }) as mastodon.v1.Suggestion))
    }
    load()
      .catch((e: unknown) => {
        if (!cancelled) setError(errorMessage(e))
      })
    return () => {
      cancelled = true
    }
  }, [token])

  useEffect(() => {
    if (items) last.set('', { items, suggested, relationships })
  }, [items, suggested, relationships])

  // Dropped from the list at once, as upstream's card is; a failure to record
  // it only means the account may come back next time.
  const dismiss = (id: string) => {
    setItems((list) => list?.filter((s) => s.account.id !== id) ?? null)
    dismissSuggestion(id, token).catch(() => {})
  }

  // A short list beside something else says nothing while it loads or fails.
  const aside = limit !== undefined && !onShowPosts
  if (error) return aside ? null : <p className="text-destructive text-sm">{error}</p>
  if (items === null) return aside ? null : <AccountListSkeleton />
  const people = items.filter((s) => !changes.get(s.account.id))
  if (!people.length) return empty
  const dismissLabel = t({ id: 'follow_suggestions.dismiss', defaultMessage: "Don't show again" })
  const moreLabel = (acct: string) => t({ id: 'eunha.profile.more_actions_for', defaultMessage: 'More actions for @{acct}' }, { acct })
  // Grouped by reason, each reason said once above its group rather than
  // above every row: on a small instance nearly everyone is "Popular on …".
  // The sort is stable, so each group keeps the server's order.
  const why = (s: mastodon.v1.Suggestion) => reason(s.sources?.[0], domain, name)
  const shown = limit === undefined ? people : people.slice(0, limit)
  const reasons = [...new Set(shown.map(why))]
  const grouped = [...shown].sort((a, b) => reasons.indexOf(why(a)) - reasons.indexOf(why(b)))
  const strangers = shown.filter(({ account }) => {
    const r = relationships[account.id]
    return r && !r.following && !r.requested
  })
  // One at a time: a server limits how fast it is asked. Whoever cannot be
  // followed keeps their button, and the rest are followed all the same.
  const followAll = async () => {
    setFollowingAll(true)
    let failure: unknown = null
    for (const { account } of strangers) {
      try {
        const r = await setFollow(account.id, token, true)
        setRelationships((all) => ({ ...all, [r.id]: r }))
        setFollowed(true)
      } catch (e) {
        failure = e
      }
    }
    if (failure) toast.error(errorMessage(failure))
    setFollowingAll(false)
  }
  return (
    <div className={cn('space-y-1', className)}>
      {heading}
      {onShowPosts && (followed || strangers.length > 1) && (
        <div className="px-2 pb-1">
          {followed && !followingAll ? (
            <Button onClick={onShowPosts}>
              {t({ id: 'eunha.home_welcome.show_posts', defaultMessage: 'Show posts from the people you followed' })}
            </Button>
          ) : (
            <Button variant="outline" disabled={followingAll} onClick={() => void followAll()}>
              {followingAll && <Spinner />}
              {t({ id: 'eunha.follow_suggestions.follow_all', defaultMessage: 'Follow everyone below' })}
            </Button>
          )}
        </div>
      )}
      {grouped.map((suggestion, i) => {
        const { account } = suggestion
        const relationship = relationships[account.id]
        const because = why(suggestion)
        const first = i === 0 || why(grouped[i - 1]) !== because
        return (
          <div key={account.id}>
            {because && first && (
              <div className={`text-muted-foreground px-2 text-xs ${i === 0 ? 'pt-1' : 'pt-4'}`}>{because}</div>
            )}
            <AccountRow
              account={account}
              bio
              action={
                <div className="flex items-center gap-1">
                  {/* An account an administrator named is suggested even when
                      it is kept out of the recommendations. */}
                  {mayHide && !suggestion.sources?.includes('featured') ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={moreLabel(account.acct)}
                            title={moreLabel(account.acct)}
                          />
                        }
                      >
                        <MoreHorizontal aria-hidden />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-auto max-w-(--available-width)">
                        {suggested && (
                          <DropdownMenuItem onClick={() => dismiss(account.id)}>
                            <X /> {dismissLabel}
                          </DropdownMenuItem>
                        )}
                        {suggested && <DropdownMenuSeparator />}
                        <DropdownMenuGroup>
                          <DropdownMenuLabel>{t({ id: 'navigation_bar.moderation', defaultMessage: 'Moderation' })}</DropdownMenuLabel>
                          <DropdownMenuItem variant="destructive" onClick={() => void setRecommended(account, token, false)}>
                            <EyeOff /> {t({ id: 'eunha.recommendations.hide_for_everyone', defaultMessage: 'Hide from everyone’s recommendations' })}
                          </DropdownMenuItem>
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : suggested && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={dismissLabel}
                      title={dismissLabel}
                      onClick={() => dismiss(account.id)}
                    >
                      <X aria-hidden />
                    </Button>
                  )}
                  {relationship && (
                    <FollowButton
                      account={account}
                      relationship={relationship}
                      token={token}
                      onChange={(r) => {
                        if ((r.following || r.requested) && !(relationship.following || relationship.requested)) setFollowed(true)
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
