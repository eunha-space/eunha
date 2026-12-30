// The right sidebar on wide screens: a search box for members, what is
// trending here, people to follow, and last a sidebar ad where the staff
// placed one. A moderator allows and disallows trending hashtags here. The
// feeds are the rail's, which lists them at every size; see `.right-sidebar`
// in styles.css.
// Its display is the stylesheet's alone: a `flex` utility here would outrank
// the rule that hides it in the advanced layout.
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useIntl } from 'react-intl'
import { Check, MoreHorizontal, TrendingDown } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { getRelationships, getTrendingTags } from '../api.ts'
import { restClient } from '../masto.ts'
import { useMediaQuery } from '@/hooks/use-media-query.ts'
import { strangersHere } from '@/lib/people-to-follow.ts'
import { sharedRequest } from '@/lib/shared-request.ts'
import { reviewTag, useTagReview } from '@/lib/trend-review.ts'
import { cn } from '@/lib/utils.ts'
import { AdSlot, useSidebarAd } from '@/components/ad-card.tsx'
import { FollowButton } from '@/components/follow-button.tsx'
import { SearchField } from '@/components/search-field.tsx'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { Button } from '@/components/ui/button.tsx'
import { XButton } from '@/components/ui/x-button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx'
import { Skeleton } from '@/components/ui/skeleton.tsx'
import { trendsEnabled } from '@/lib/server-meta.ts'
import { DisplayName } from '@/components/emoji.tsx'
import { Handle } from '@/components/handle.tsx'

type Data = {
  trends: mastodon.v1.Tag[]
  suggestions: mastodon.v1.Account[]
  relationships: Record<string, mastodon.v1.Relationship>
}

const EMPTY: Data = { trends: [], suggestions: [], relationships: {} }
const SUGGESTIONS = 3
const TRENDS = 5
// Hashtags awaiting a moderator's review; the rest are on the page for them.
const PENDING = 3

// Every page draws its own sidebar; one answer serves them for five minutes.
const request = sharedRequest<Data>(5 * 60_000)
let cached: { key: string; data: Data } | null = null

// A paginator's first page; a failure reads as nothing, so one part that
// fails leaves the rest of the sidebar.
async function first<T>(paginator: PromiseLike<T[]>): Promise<T[]> {
  try {
    return await paginator
  } catch {
    return []
  }
}

async function load(token: string | null): Promise<Data> {
  const trends = first(getTrendingTags(token ?? undefined))
  if (!token) return { ...EMPTY, trends: await trends }
  const client = restClient(token)
  const suggested = await first(client.v2.suggestions.list({ limit: SUGGESTIONS }))
  let suggestions = suggested.map((s) => s.account)
  let relationships: mastodon.v1.Relationship[] = []
  try {
    if (suggestions.length) {
      relationships = await getRelationships(suggestions.map((a) => a.id), token)
    } else {
      const here = await strangersHere(token)
      suggestions = here.people.slice(0, SUGGESTIONS)
      relationships = here.relationships
    }
  } catch {
    // No buttons, then, or nobody from the directory.
  }
  return {
    trends: await trends,
    suggestions,
    relationships: Object.fromEntries(relationships.map((r) => [r.id, r])),
  }
}

// How many people used a tag over the days the server reports.
function people(tag: { history?: { accounts: string | number }[] | null }): { count: number; days: number } {
  const history = tag.history ?? []
  return {
    count: history.reduce((sum, day) => sum + Number(day.accounts), 0),
    days: history.length,
  }
}

const card = 'bg-card rounded-xl border'
const heading = 'text-muted-foreground px-3 pb-1 text-xs font-semibold'
const row = 'hover:bg-muted/60 flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm no-underline'

// Wide enough for the sidebar beside the reading column (see styles.css).
const WIDE = '(min-width: 83rem)'

/** Whether the window is wide enough for the right sidebar, so it is only
 *  mounted, and only asks the server for anything, where it shows. */
export const useRightSidebar = (): boolean => useMediaQuery(WIDE)

// A trending hashtag, with a moderator's buttons beside its link.
function TrendRow({ tag, children }: { tag: Parameters<typeof people>[0] & { name: string }; children?: ReactNode }) {
  const intl = useIntl()
  const { count, days } = people(tag)
  return (
    <div className="flex items-center">
      <Link to={`/tags/${encodeURIComponent(tag.name)}`} className={cn(row, 'min-w-0 flex-1 flex-col items-start gap-0')}>
        <span className="max-w-full truncate font-semibold">#{tag.name}</span>
        {days > 0 && (
          <span className="text-muted-foreground text-xs">
            {intl.formatMessage(
              { id: 'trends.counter_by_accounts', defaultMessage: '{count, plural, one {{counter} person} other {{counter} people}} in the past {days, plural, one {day} other {# days}}' },
              { count, counter: intl.formatNumber(count), days },
            )}
          </span>
        )}
      </Link>
      {children}
    </div>
  )
}

// What a moderator may do about a hashtag that trends. A menu rather than a ×,
// which reads as hiding it for oneself, when this is for everyone.
function TrendMenu({ tag, token }: { tag: { id: string; name: string }; token: string }) {
  const intl = useIntl()
  const [busy, setBusy] = useState(false)
  const label = intl.formatMessage({ id: 'eunha.trend_review.more_actions_for', defaultMessage: 'More actions for #{name}' }, { name: tag.name })
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={label} title={label} disabled={busy} />}>
        <MoreHorizontal aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto max-w-(--available-width)">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{intl.formatMessage({ id: 'navigation_bar.moderation', defaultMessage: 'Moderation' })}</DropdownMenuLabel>
          <DropdownMenuItem
            variant="destructive"
            onClick={() => {
              setBusy(true)
              void reviewTag(tag, token, false).finally(() => setBusy(false))
            }}
          >
            <TrendingDown /> {intl.formatMessage({ id: 'eunha.trend_review.disallow', defaultMessage: 'Keep #{name} from trending' }, { name: tag.name })}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// One of the two decisions about a hashtag awaiting review: the check drawn as
// the X beside it is.
function ReviewButton({ tag, token, allow }: { tag: { id: string; name: string }; token: string; allow: boolean }) {
  const intl = useIntl()
  const [busy, setBusy] = useState(false)
  const label = allow
    ? intl.formatMessage({ id: 'eunha.trend_review.allow', defaultMessage: 'Allow #{name} to trend' }, { name: tag.name })
    : intl.formatMessage({ id: 'eunha.trend_review.disallow', defaultMessage: 'Keep #{name} from trending' }, { name: tag.name })
  return (
    <XButton
      size="row"
      className="pointer-coarse:after:-inset-x-1"
      aria-label={label}
      title={label}
      disabled={busy}
      onClick={() => {
        setBusy(true)
        void reviewTag(tag, token, allow).finally(() => setBusy(false))
      }}
    >
      {allow ? <Check aria-hidden /> : undefined}
    </XButton>
  )
}

// A card whose rows are on their way. Not announced, as the page itself is.
function CardSkeleton({ rows, pictures = false }: { rows: number; pictures?: boolean }) {
  return (
    <div aria-hidden className={cn(card, 'p-2')}>
      <div className="flex h-6 items-center px-3">
        <Skeleton className="h-3 w-24" />
      </div>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-13 items-center gap-2.5 px-3">
          {pictures && <Skeleton className="size-8 shrink-0 rounded-full" />}
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className={cn('h-3', ['w-24', 'w-32', 'w-20'][i % 3])} />
            <Skeleton className="h-2.5 w-28" />
          </div>
          {pictures && <Skeleton className="h-7 w-16 shrink-0" />}
        </div>
      ))}
    </div>
  )
}

export function RightSidebar({ token }: { token: string | null }) {
  const intl = useIntl()
  const t = intl.formatMessage
  const key = token ?? ''
  const [data, setData] = useState<Data>(() => (cached?.key === key ? cached.data : EMPTY))
  const [waiting, setWaiting] = useState(cached?.key !== key)

  useEffect(() => {
    let cancelled = false
    request
      .get(key, () => load(token))
      .then((loaded) => {
        cached = { key, data: loaded }
        if (!cancelled) setData(loaded)
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setWaiting(false)
      })
    return () => {
      cancelled = true
    }
  }, [key, token])

  const setRelationship = (relationship: mastodon.v1.Relationship) => {
    setData((d) => {
      const next = { ...d, relationships: { ...d.relationships, [relationship.id]: relationship } }
      cached = { key, data: next }
      return next
    })
  }

  const review = useTagReview(token)
  const trends = data.trends.filter((tag) => !review.rejected(tag.id)).slice(0, TRENDS)
  const pending = review.pending.slice(0, PENDING)
  const ad = useSidebarAd(token)

  return (
    <aside
      aria-label={t({ id: 'eunha.right_sidebar.label', defaultMessage: 'Sidebar' })}
      className="right-sidebar flex-col gap-4"
    >
      {/* Search is a member's, as in the rail (`no-search-for-visitors`). */}
      {token && <SearchField />}

      {waiting && (
        <>
          {trendsEnabled() && <CardSkeleton rows={TRENDS} />}
          {token && <CardSkeleton rows={SUGGESTIONS} pictures />}
        </>
      )}
      {!waiting && (trends.length > 0 || pending.length > 0) && (
        <section aria-labelledby="right-sidebar-trends" className={cn(card, 'p-2')}>
          <h2 id="right-sidebar-trends" className={cn(heading, 'pt-1')}>
            {t({ id: 'trends.trending_now', defaultMessage: 'Trending now' })}
          </h2>
          {trends.map((tag) => (
            <TrendRow key={tag.name} tag={tag}>
              {review.may && token && <TrendMenu tag={tag} token={token} />}
            </TrendRow>
          ))}
          {pending.length > 0 && token && (
            <div role="group" aria-labelledby="right-sidebar-pending">
              <div className={cn(heading, 'flex items-baseline justify-between pt-2')}>
                <h3 id="right-sidebar-pending">
                  {t({ id: 'mastodon.admin.trends.pending_review', defaultMessage: 'Pending review' })}
                </h3>
                <Link to="/admin/trends/tags" className="text-primary font-normal hover:underline">
                  {t({ id: 'follow_suggestions.view_all', defaultMessage: 'View all' })}
                </Link>
              </div>
              {pending.map((tag) => (
                <TrendRow key={tag.id} tag={tag}>
                  {/* Ending where the text above them does. */}
                  <div className="mr-3 flex items-center gap-2">
                    <ReviewButton tag={tag} token={token} allow />
                    <ReviewButton tag={tag} token={token} allow={false} />
                  </div>
                </TrendRow>
              ))}
            </div>
          )}
        </section>
      )}

      {!waiting && token && data.suggestions.length > 0 && (
        <section aria-labelledby="right-sidebar-follow" className={cn(card, 'flex flex-col gap-1 p-2')}>
          <h2 id="right-sidebar-follow" className={cn(heading, 'pt-1')}>
            {t({ id: 'follow_suggestions.who_to_follow', defaultMessage: 'Who to follow' })}
          </h2>
          {data.suggestions.map((account) => {
            const relationship = data.relationships[account.id]
            return (
              <div key={account.id} className="flex items-center gap-2.5 px-3 py-1.5">
                <Link to={`/@${account.acct}`} className="flex min-w-0 flex-1 items-center gap-2.5 no-underline">
                  <Avatar className="size-8">
                    <AvatarImage src={account.avatarStatic} alt="" />
                    <AvatarFallback acct={account.acct} />
                  </Avatar>
                  <span className="min-w-0 text-sm">
                    <DisplayName account={account} className="block truncate font-medium" />
                    <Handle acct={account.acct} className="text-muted-foreground block text-xs" />
                  </span>
                </Link>
                {relationship && (
                  <FollowButton account={account} relationship={relationship} token={token} onChange={setRelationship} />
                )}
              </div>
            )
          })}
          {/* As Mastodon's suggestions do: the rest are on Explore's People
              tab, which this reaches even while the rail offers no Explore. */}
          <Link to="/explore/suggestions" className={cn(row, 'text-primary')}>
            {t({ id: 'follow_suggestions.view_all', defaultMessage: 'View all' })}
          </Link>
        </section>
      )}

      {/* Under everything the reader came for. */}
      {ad && <AdSlot key={ad.ad.id} placement="sidebar" placed={ad} token={token} className={cn(card, 'shrink-0')} />}
    </aside>
  )
}
