// The right sidebar on wide screens: a search box for members, the feeds
// besides home, what is trending here, people to follow, and the server's
// links. Where it shows, the rail's More menu (which holds the same feeds) is
// hidden; see `.right-sidebar` and `.rail-more` in styles.css.
// Its display is the stylesheet's alone: a `flex` utility here would outrank
// the rule that hides it in the advanced layout.
import { useEffect, useState, type FormEvent } from 'react'
import { Link, NavLink, useNavigate } from 'react-router-dom'
import { Globe, Hash, List, Search, Users } from 'lucide-react'
import { useIntl } from 'react-intl'

import type { mastodon } from '../masto.ts'
import { getRelationships, getTrendingTags } from '../api.ts'
import { restClient } from '../masto.ts'
import { sharedRequest } from '@/lib/shared-request.ts'
import { cn } from '@/lib/utils.ts'
import { FollowButton } from '@/components/follow-button.tsx'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { DisplayName } from '@/components/emoji.tsx'

type Data = {
  lists: mastodon.v1.List[]
  tags: mastodon.v1.Tag[]
  trends: mastodon.v1.Tag[]
  suggestions: mastodon.v1.Account[]
  relationships: Record<string, mastodon.v1.Relationship>
}

const EMPTY: Data = { lists: [], tags: [], trends: [], suggestions: [], relationships: {} }
const SUGGESTIONS = 3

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
  const [lists, tags, suggested] = await Promise.all([
    first(client.v1.lists.list()),
    first(client.v1.followedTags.list({ limit: 12 })),
    first(client.v2.suggestions.list({ limit: SUGGESTIONS })),
  ])
  const suggestions = suggested.map((s) => s.account)
  let relationships: mastodon.v1.Relationship[] = []
  if (suggestions.length) {
    try {
      relationships = await getRelationships(suggestions.map((a) => a.id), token)
    } catch {
      // No buttons, then; the people still show.
    }
  }
  return {
    lists,
    tags,
    trends: await trends,
    suggestions,
    relationships: Object.fromEntries(relationships.map((r) => [r.id, r])),
  }
}

// How many people used a tag over the days the server reports.
function people(tag: mastodon.v1.Tag): { count: number; days: number } {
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
export function useRightSidebar(): boolean {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches)
  useEffect(() => {
    const mql = window.matchMedia(WIDE)
    const change = () => setWide(mql.matches)
    mql.addEventListener('change', change)
    return () => mql.removeEventListener('change', change)
  }, [])
  return wide
}

export function RightSidebar({
  token,
  domain,
  local,
  federated,
}: {
  token: string | null
  domain: string
  /** Whether this viewer may read the local and federated feeds. */
  local: boolean
  federated: boolean
}) {
  const intl = useIntl()
  const t = intl.formatMessage
  const navigate = useNavigate()
  const key = token ?? ''
  const [data, setData] = useState<Data>(() => (cached?.key === key ? cached.data : EMPTY))
  const [query, setQuery] = useState('')

  useEffect(() => {
    let cancelled = false
    request
      .get(key, () => load(token))
      .then((loaded) => {
        cached = { key, data: loaded }
        if (!cancelled) setData(loaded)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [key, token])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const q = query.trim()
    navigate(q ? `/search?q=${encodeURIComponent(q)}` : '/search')
  }

  const setRelationship = (relationship: mastodon.v1.Relationship) => {
    setData((d) => {
      const next = { ...d, relationships: { ...d.relationships, [relationship.id]: relationship } }
      cached = { key, data: next }
      return next
    })
  }

  const feeds = [
    ...(local ? [{ to: '/local', icon: Users, label: t({ id: 'mastodon.admin.accounts.location.local', defaultMessage: 'Local' }) }] : []),
    ...(federated ? [{ to: '/public', icon: Globe, label: t({ id: 'eunha.navigation.federated', defaultMessage: 'Federated' }) }] : []),
    ...data.lists.slice(0, 6).map((list) => ({ to: `/lists/${list.id}`, icon: List, label: list.title })),
  ]
  const trends = data.trends.slice(0, 5)

  return (
    <aside
      aria-label={t({ id: 'eunha.right_sidebar.label', defaultMessage: 'Sidebar' })}
      className="right-sidebar flex-col gap-4"
    >
      {/* Search is a member's, as in the rail (`no-search-for-visitors`). */}
      {token && <form role="search" onSubmit={submit}>
        <label className="bg-muted text-muted-foreground focus-within:ring-ring flex h-11 items-center gap-2.5 rounded-full px-4 focus-within:ring-2">
          <Search className="size-4 shrink-0" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t({ id: 'search.search_or_paste', defaultMessage: 'Search or paste link…' })}
            aria-label={t({ id: 'search.placeholder', defaultMessage: 'Search' })}
            className="text-foreground placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-sm outline-none"
          />
        </label>
      </form>}

      {token && (feeds.length > 0 || data.tags.length > 0) && (
        <nav aria-label={t({ id: 'eunha.navigation.feeds', defaultMessage: 'Feeds' })} className={cn(card, 'p-2')}>
          <h2 className={cn(heading, 'pt-1')}>{t({ id: 'eunha.navigation.feeds', defaultMessage: 'Feeds' })}</h2>
          {feeds.map((feed) => (
            <NavLink
              key={feed.to}
              to={feed.to}
              className={({ isActive }) => cn(row, isActive && 'bg-muted font-semibold')}
            >
              <feed.icon className="text-muted-foreground size-4 shrink-0" aria-hidden />
              <span className="truncate">{feed.label}</span>
            </NavLink>
          ))}
          {data.lists.length > 6 && (
            <Link to="/lists" className={cn(row, 'text-primary')}>
              {t({ id: 'follow_suggestions.view_all', defaultMessage: 'View all' })}
            </Link>
          )}
          {data.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-3 pt-2 pb-1">
              {data.tags.slice(0, 8).map((tag) => (
                <Link
                  key={tag.name}
                  to={`/tags/${encodeURIComponent(tag.name)}`}
                  className="bg-muted hover:bg-accent rounded-full px-2.5 py-1 text-xs no-underline"
                >
                  #{tag.name}
                </Link>
              ))}
              <Link to="/followed_tags" className="text-primary inline-flex items-center gap-1 px-1 py-1 text-xs no-underline hover:underline">
                <Hash className="size-3" aria-hidden />
                {t({ id: 'follow_suggestions.view_all', defaultMessage: 'View all' })}
              </Link>
            </div>
          )}
        </nav>
      )}

      {trends.length > 0 && (
        <section aria-labelledby="right-sidebar-trends" className={cn(card, 'p-2')}>
          <h2 id="right-sidebar-trends" className={cn(heading, 'pt-1')}>
            {t({ id: 'trends.trending_now', defaultMessage: 'Trending now' })}
          </h2>
          {trends.map((tag) => {
            const { count, days } = people(tag)
            return (
              <Link key={tag.name} to={`/tags/${encodeURIComponent(tag.name)}`} className={cn(row, 'flex-col items-start gap-0')}>
                <span className="font-semibold">#{tag.name}</span>
                {days > 0 && (
                  <span className="text-muted-foreground text-xs">
                    {t(
                      { id: 'trends.counter_by_accounts', defaultMessage: '{count, plural, one {{counter} person} other {{counter} people}} in the past {days, plural, one {day} other {# days}}' },
                      { count, counter: intl.formatNumber(count), days },
                    )}
                  </span>
                )}
              </Link>
            )
          })}
        </section>
      )}

      {token && data.suggestions.length > 0 && (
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
                    <AvatarFallback>{(account.displayName || account.username).slice(0, 1).toUpperCase()}</AvatarFallback>
                  </Avatar>
                  <span className="min-w-0 text-sm">
                    <DisplayName account={account} className="block truncate font-medium" />
                    <span className="text-muted-foreground block truncate text-xs">@{account.acct}</span>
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

      <p className="right-sidebar-footer text-muted-foreground flex flex-wrap gap-x-3 gap-y-1 px-3 text-xs">
        <span>{domain}</span>
        <Link to="/about" className="no-underline hover:underline">
          {t({ id: 'footer.about', defaultMessage: 'About' })}
        </Link>
        <Link to="/privacy-policy" className="no-underline hover:underline">
          {t({ id: 'footer.privacy_policy', defaultMessage: 'Privacy policy' })}
        </Link>
      </p>
    </aside>
  )
}
