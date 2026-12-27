import { EmptyNote, FeedError } from '@/components/page-notes.tsx'
import { PageHeader, PageTabs } from '@/components/page-header.tsx'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'

import { restClient, type mastodon } from '../masto.ts'
import {
  getRelationships,
  getTrendingLinks,
  getTrendingStatuses,
  getTrendingTags,
} from '../api.ts'
import { getToken } from '../auth.ts'
import { getMeId } from '../me.ts'
import { useInfinitePaginator } from '../hooks/use-infinite-paginator.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { SearchField } from '@/components/search-field.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { cn } from '@/lib/utils.ts'
import { AccountRow } from '@/components/account-row.tsx'
import { FollowSuggestions } from '@/components/follow-suggestions.tsx'
import { FollowButton } from '@/components/follow-button.tsx'
import { AccountListSkeleton, FeedSkeleton, RowsSkeleton, TagsSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'
import { kept } from '@/lib/kept.ts'
import { relationships as knownRelationships } from '@/lib/known.ts'
import { directoryHasPeople } from '@/lib/server-meta.ts'

const tab =
  'border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground no-underline hover:text-foreground'
const cls = ({ isActive }: { isActive: boolean }) =>
  cn(tab, isActive && 'border-primary text-foreground')

// Each pane owns its own paginator, and only the one on screen is mounted —
// so switching tabs fetches that tab rather than all of them on arrival. One
// gone back to shows what it had until its first page is in.
function Pane<T>({
  open,
  deps,
  empty,
  skeleton,
  children,
}: {
  open: () => AsyncIterable<T[]>
  deps: unknown[]
  empty: string
  skeleton: ReactNode
  children: (items: T[]) => ReactNode
}) {
  const feed = useInfinitePaginator<T>(open, deps, 'explore')
  return (
    <div className="space-y-2">
      {feed.error && <FeedError onRetry={feed.reload}>{feed.error}</FeedError>}
      {feed.items === null && !feed.error && skeleton}
      {!!feed.items?.length && children(feed.items)}
      {feed.items?.length === 0 && (
        <EmptyNote>{empty}</EmptyNote>
      )}
      <InfiniteScroll
        onLoadMore={feed.loadMore}
        loading={feed.loadingMore}
        done={feed.done}
        hasItems={!!feed.items?.length}
      />
    </div>
  )
}

// A tag's `history` is the last seven days, newest first, with its counts as
// strings. Summing it is what "this week" means on the row.
function weekly(history: mastodon.v1.Tag['history']) {
  if (!history?.length) return null
  const uses = history.reduce((n, d) => n + Number(d.uses ?? 0), 0)
  const people = history.reduce((n, d) => Math.max(n, Number(d.accounts ?? 0)), 0)
  return uses > 0 ? { uses, people } : null
}

function TagRow({ tag }: { tag: mastodon.v1.Tag }) {
  const week = weekly(tag.history)
  return (
    <Link
      to={`/tags/${tag.name}`}
      className="hover:bg-muted/50 block rounded-lg p-2 no-underline"
    >
      <div className="font-medium">#{tag.name}</div>
      {week && (
        <div className="text-muted-foreground text-sm">
          {week.people > 1
            ? t({ id: 'eunha.explore.posts_this_week_from_people', defaultMessage: '{count, plural, one {# post} other {# posts}} this week from {people} people' }, { count: week.uses, people: week.people })
            : t({ id: 'eunha.explore.posts_this_week', defaultMessage: '{count, plural, one {# post} other {# posts}} this week' }, { count: week.uses })}
        </div>
      )}
    </Link>
  )
}

// A trending link carries a preview card's fields, but most of them arrive
// empty: `trending_links` selects `NULL` for the image outright, and an
// instance that has not scraped a card has no provider or author either. So
// the host stands in for the provider, and every other field renders only when
// it is actually there — including the image, which is here for the entity's
// sake rather than because this server has ever sent one.
function LinkRow({ card }: { card: mastodon.v1.TrendLink }) {
  let host: string
  try {
    host = new URL(card.url).host.replace(/^www\./, '')
  } catch {
    host = card.url
  }
  return (
    <a
      href={card.url}
      target="_blank"
      rel="noopener noreferrer"
      className="hover:bg-muted/50 flex gap-3 rounded-lg border p-3 no-underline"
    >
      {/* The image is decorative: the title beside it is the accessible name. */}
      {card.image && (
        <img
          src={card.image}
          alt=""
          className="size-20 shrink-0 rounded object-cover"
          loading="lazy"
        />
      )}
      <div className="min-w-0">
        <div className="text-muted-foreground text-xs">
          {card.providerName || host}
        </div>
        <div className="font-medium">{card.title || card.url}</div>
        {card.description && (
          <p className="text-muted-foreground line-clamp-2 text-sm">
            {card.description}
          </p>
        )}
      </div>
    </a>
  )
}

// Where a bare `/explore` opens: the first of these with enough in it to be
// worth opening on, rather than Posts whatever it holds. People come before
// hashtags, unlike in the tabs: on a small server one hashtag may trend for
// days, while a growing one has posts enough to open there by itself. With
// enough nowhere it is the first with anything, and with nothing at all it is
// Posts, as in Mastodon (`explore-opens-on-a-tab-with-content`). Each is asked
// for only as many as are enough, at once; one that fails counts as empty.
const ENOUGH_POSTS = 5
const ENOUGH = 3
async function landingTab(token: string | null): Promise<string> {
  const client = restClient(token ?? undefined)
  const tab = (path: string, enough: number, ask: (limit: number) => PromiseLike<unknown[]>) =>
    Promise.resolve(ask(enough)).then((items) => ({ path, enough, count: items.length }), () => ({ path, enough, count: 0 }))
  const tabs = await Promise.all([
    tab('/explore/posts', ENOUGH_POSTS, (limit) => client.v1.trends.statuses.list({ limit })),
    ...(token ? [tab('/explore/suggestions', ENOUGH, (limit) => client.v2.suggestions.list({ limit }))] : []),
    ...(directoryHasPeople(!!token)
      ? [tab('/explore/directory', ENOUGH, (limit) => client.v1.directory.list({ local: true, order: 'active', limit }).then(havePosted))]
      : []),
    tab('/explore/tags', ENOUGH, (limit) => client.v1.trends.tags.list({ limit })),
    tab('/explore/links', ENOUGH, (limit) => client.v1.trends.links.list({ limit })),
  ])
  const to = tabs.find((t) => t.count >= t.enough) ?? tabs.find((t) => t.count > 0)
  return to?.path ?? '/explore/posts'
}

// Those of a directory page who have ever posted. The API lists the others
// too, as Mastodon's does, but a new account is discoverable without having
// asked to be, and one that never posted has nothing to show.
const havePosted = (page: mastodon.v1.Account[]) => page.filter((a) => a.lastStatusAt)

// The local profile directory, the most recently active first: a visitor's
// People tab, and a member's People → Directory. A member's leaves out whom
// they block or mute, as `/api/v1/directory` does for a token. Mastodon's
// directory pages by offset and says nothing of a next page, so a short page
// is the last. Those who never posted sort after everyone else, so the first
// of them ends it too.
const DIRECTORY_PAGE = 40
async function* directoryPages(token: string | null): AsyncIterable<mastodon.v1.Account[]> {
  const client = restClient(token ?? undefined)
  for (let offset = 0; ; ) {
    const page = await client.v1.directory.list({ local: true, order: 'active', limit: DIRECTORY_PAGE, offset })
    const posted = havePosted(page)
    yield posted
    if (posted.length < DIRECTORY_PAGE) return
    offset += page.length
  }
}

// People's two halves for a member, the suggestions and the directory, as
// chips under the tab like a profile's featured hashtags.
function PeopleChips({ on }: { on: 'suggestions' | 'directory' }) {
  const chip = (active: boolean) =>
    cn(
      'inline-flex min-h-8 shrink-0 items-center rounded-full border px-3 text-[13px] whitespace-nowrap no-underline',
      active
        ? 'border-foreground bg-foreground text-background font-semibold'
        : 'bg-card text-foreground hover:border-primary',
    )
  return (
    <nav
      className="frame-bleed -mt-2 mb-2 flex gap-2 border-b px-3 py-2.5"
      aria-label={t({ id: 'explore.suggested_follows', defaultMessage: 'People' })}
    >
      <Link to="/explore/suggestions" aria-current={on === 'suggestions' ? 'page' : undefined} className={chip(on === 'suggestions')}>
        {t({ id: 'eunha.explore.suggested', defaultMessage: 'Suggested' })}
      </Link>
      <Link to="/explore/directory" aria-current={on === 'directory' ? 'page' : undefined} className={chip(on === 'directory')}>
        {t({ id: 'eunha.explore.directory', defaultMessage: 'Directory' })}
      </Link>
    </nav>
  )
}

// The directory's people, each with a follow button for a member, asked
// about a page at a time as the followers list does.
function DirectoryRows({ accounts, token }: { accounts: mastodon.v1.Account[]; token: string | null }) {
  const [relationships, setRelationships] = useState<Record<string, mastodon.v1.Relationship>>({})
  const meId = getMeId()
  const unknownKey = token
    ? accounts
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
        if (!cancelled) setRelationships((all) => ({ ...all, ...Object.fromEntries(rels.map((r) => [r.id, r])) }))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [unknownKey, token])
  return (
    <div className="space-y-1">
      {accounts.map((a) => {
        const relationship = relationships[a.id] ?? knownRelationships.get(a.id)
        return (
          <AccountRow
            key={a.id}
            account={a}
            action={
              token && relationship && a.id !== meId ? (
                <FollowButton
                  account={a}
                  relationship={relationship}
                  token={token}
                  onChange={(r) => {
                    knownRelationships.set(r.id, r)
                    setRelationships((all) => ({ ...all, [r.id]: r }))
                  }}
                />
              ) : undefined
            }
          />
        )
      })}
    </div>
  )
}

// The tab `/explore` last went on to, drawn there while it is asked again.
const landing = kept<string>(5)

export default function Explore() {
  const address = useLocation().pathname
  const navigate = useNavigate()
  const token = getToken()
  const bare = address.replace(/\/+$/, '') === '/explore'
  const pathname = (bare && landing.get('')) || address

  useEffect(() => {
    if (!bare) return
    let cancelled = false
    void landingTab(token).then((to) => {
      if (cancelled) return
      landing.set('', to)
      navigate(to, { replace: true })
    })
    return () => {
      cancelled = true
    }
  }, [bare, token, navigate])
  // People is a member's suggestions, as in Mastodon, and beside them the
  // local directory. Mastodon has no People tab for a visitor; eunha's is the
  // directory alone (`people-for-visitors`), at either address. Both need
  // someone in the directory. Without it, a visitor's address shows posts.
  const directory = directoryHasPeople(!!token)
  const people = pathname.endsWith('/suggestions') || pathname.endsWith('/directory')
  const pane = pathname.endsWith('/tags')
    ? 'tags'
    : pathname.endsWith('/links')
      ? 'links'
      : people && token && !(pathname.endsWith('/directory') && directory)
        ? 'suggestions'
        : people && directory
          ? 'directory'
          : 'statuses'

  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={t({ id: 'tabs_bar.explore', defaultMessage: 'Explore' })} rule={false} />
      {/* Wherever the right sidebar, which has a box of its own, is not shown
          (styles.css). Search is a member's (`no-search-for-visitors`). */}
      {token && <SearchField className="explore-search mb-2" />}
      <PageTabs>
        {/* `/explore/posts`, Mastodon's other address for it: `/explore`
            itself goes on to whichever tab has something. */}
        <NavLink to="/explore/posts" className={cls}>
          {t({ id: 'account.posts', defaultMessage: 'Posts' })}
        </NavLink>
        <NavLink to="/explore/tags" className={cls}>
          {t({ id: 'search_results.hashtags', defaultMessage: 'Hashtags' })}
        </NavLink>
        {(token || directory) && (
          <NavLink to={token ? '/explore/suggestions' : '/explore/directory'} className={() => cls({ isActive: people })}>
            {t({ id: 'explore.suggested_follows', defaultMessage: 'People' })}
          </NavLink>
        )}
        <NavLink to="/explore/links" className={cls}>
          {t({ id: 'eunha.explore.links', defaultMessage: 'Links' })}
        </NavLink>
      </PageTabs>

      {/*
        `key` is what makes switching tabs fetch. The trend branches all render the
        same component type in the same position, so without it React keeps the
        instance and only swaps props — and since the props a hook closes over
        live in refs, the paginator would go on showing the previous tab's
        items, having never asked for these. The pane is in `deps` for the same
        reason, so the effect is right even without the remount.
      */}
      {pathname === address && bare ? (
        <FeedSkeleton />
      ) : pane === 'suggestions' && token ? (
        <>
          {directory && <PeopleChips on="suggestions" />}
          <FollowSuggestions
            token={token}
            empty={
              <p className="text-muted-foreground text-sm">
                {t({ id: 'eunha.explore.nobody_to_follow', defaultMessage: 'There is nobody new to follow here yet.' })}
              </p>
            }
          />
        </>
      ) : pane === 'directory' ? (
        <>
          {token && <PeopleChips on="directory" />}
          <Pane<mastodon.v1.Account>
            key={pane}
            open={() => directoryPages(token)}
            deps={[pane, token]}
            empty={t({ id: 'eunha.explore.no_one_in_the_directory_yet', defaultMessage: 'No one is in the directory yet.' })}
            skeleton={<AccountListSkeleton />}
          >
            {(items) => <DirectoryRows accounts={items} token={token} />}
          </Pane>
        </>
      ) : pane === 'tags' ? (
        <Pane<mastodon.v1.Tag>
          key={pane}
          open={() => getTrendingTags(token ?? undefined)}
          deps={[token, pane]}
          empty={t({ id: 'eunha.explore.no_hashtags_are_trending_yet', defaultMessage: 'No hashtags are trending yet.' })}
          skeleton={<TagsSkeleton />}
        >
          {(items) => (
            <div className="space-y-1">
              {items.map((t) => (
                <TagRow key={t.name} tag={t} />
              ))}
            </div>
          )}
        </Pane>
      ) : pane === 'links' ? (
        <Pane<mastodon.v1.TrendLink>
          key={pane}
          open={() => getTrendingLinks(token ?? undefined)}
          deps={[token, pane]}
          empty={t({ id: 'eunha.explore.no_links_are_trending_yet', defaultMessage: 'No links are trending yet.' })}
          skeleton={<RowsSkeleton />}
        >
          {(items) => (
            <div className="space-y-2">
              {items.map((c) => (
                <LinkRow key={c.url} card={c} />
              ))}
            </div>
          )}
        </Pane>
      ) : (
        // Trends need no token — an instance publishes them to anyone — but
        // passing one lets the server drop posts from accounts the viewer has
        // blocked or muted.
        <Pane<mastodon.v1.Status>
          key={pane}
          open={() => getTrendingStatuses(token ?? undefined)}
          deps={[token, pane]}
          empty={t({ id: 'eunha.explore.no_posts_are_trending_yet', defaultMessage: 'No posts are trending yet.' })}
          skeleton={<FeedSkeleton />}
        >
          {(items) => (
            <TimelineStack>
              {items.map((s) => (
                <StatusCard
                  key={s.id}
                  status={s.reblog ?? s}
                  token={token ?? ''}
                  filterContext="public"
                  boostedBy={s.reblog ? s.account : undefined}
                />
              ))}
            </TimelineStack>
          )}
        </Pane>
      )}
    </div>
  )
}
