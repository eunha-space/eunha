import { EmptyNote, FeedError } from '@/components/page-notes.tsx'
import { HeadingTabs } from '@/components/heading-tabs.tsx'
import { PageHeader } from '@/components/page-header.tsx'
import { tabsFloor } from '@/components/profile-tabs.tsx'
import { TimelinePager } from '@/components/timeline-pager.tsx'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'

import { restClient, type mastodon } from '../masto.ts'
import {
  getRelationships,
  getTrendingLinks,
  getTrendingStatuses,
  getTrendingTags,
} from '../api.ts'
import { getToken } from '../auth.ts'
import { getMeId } from '../me.ts'
import { preloadList, useInfinitePaginator } from '../hooks/use-infinite-paginator.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { SearchField } from '@/components/search-field.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { cn } from '@/lib/utils.ts'
import { AccountRow } from '@/components/account-row.tsx'
import { FollowSuggestions, preloadSuggestions } from '@/components/follow-suggestions.tsx'
import { FollowButton } from '@/components/follow-button.tsx'
import { AccountListSkeleton, FeedSkeleton, RowsSkeleton, TagsSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'
import { isIos } from '@/lib/install.ts'
import { kept } from '@/lib/kept.ts'
import { loadingFor } from '@/lib/loaded-pictures.ts'
import { relationships as knownRelationships } from '@/lib/known.ts'
import { loadFirstPictures } from '@/lib/post-pictures.ts'
import { directoryHasPeople } from '@/lib/server-meta.ts'

// Each pane owns its own paginator, and only the one on screen is mounted, with
// the one a finger is bringing in — so switching tabs fetches that tab rather
// than all of them on arrival. One gone back to shows what it had until its
// first page is in.
function Pane<T>({
  open,
  deps,
  empty,
  skeleton,
  whole,
  children,
}: {
  open: () => AsyncIterable<T[]>
  deps: unknown[]
  empty: string
  skeleton: ReactNode
  whole?: (items: T[]) => Promise<void> | null
  children: (items: T[]) => ReactNode
}) {
  const feed = useInfinitePaginator<T>(open, deps, 'explore', whole)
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
          {...loadingFor(card.image)}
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
      className="frame-bleed flex gap-2 border-b px-3 py-2.5"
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

// The tabs, and the page of each. People is a member's suggestions, as in
// Mastodon, and beside them the local directory, on one tab. Mastodon has no
// People tab for a visitor; eunha's is the directory alone
// (`people-for-visitors`), at either address. Both need someone in the
// directory. Without it, a visitor's address shows posts.
const POSTS = '/explore/posts'
const TAGS = '/explore/tags'
const SUGGESTIONS = '/explore/suggestions'
const DIRECTORY = '/explore/directory'
const LINKS = '/explore/links'

function paneAt(pathname: string, token: string | null, directory: boolean): string {
  const path = pathname.replace(/\/+$/, '')
  if (path === TAGS || path === LINKS) return path
  if (path !== SUGGESTIONS && path !== DIRECTORY) return POSTS
  if (token && !(path === DIRECTORY && directory)) return SUGGESTIONS
  return directory ? DIRECTORY : POSTS
}

// What each pane that is a list fetches, and what tells it from the others.
const trendingPosts = (token: string | null) =>
  ({ open: () => getTrendingStatuses(token ?? undefined), deps: [token, 'statuses'] })
const trendingTags = (token: string | null) =>
  ({ open: () => getTrendingTags(token ?? undefined), deps: [token, 'tags'] })
const trendingLinks = (token: string | null) =>
  ({ open: () => getTrendingLinks(token ?? undefined), deps: [token, 'links'] })
const directoryPeople = (token: string | null) =>
  ({ open: () => directoryPages(token), deps: ['directory', token] })

/** Fetches the tab a bare `/explore` opens on, and what is in it, before it is opened. */
export async function preloadExplore(token: string) {
  const to = landing.get('') ?? (await landingTab(token))
  if (!landing.get('')) landing.set('', to)
  const preload = <T,>({ open, deps }: { open: () => AsyncIterable<T[]>; deps: unknown[] }) =>
    preloadList(open, deps, 'explore')
  switch (paneAt(to, token, directoryHasPeople(true))) {
    case SUGGESTIONS:
      return preloadSuggestions(token)
    case DIRECTORY:
      return preload(directoryPeople(token))
    case TAGS:
      return preload(trendingTags(token))
    case LINKS:
      return preload(trendingLinks(token))
    default:
      return preload(trendingPosts(token))
  }
}

// What a pane holds, off the line of the tabs or the chips above it, which
// leave no room of their own: posts meet that line, as they carry their own
// padding, and so are not in one.
function UnderTabs({ chips, children }: { chips?: ReactNode; children: ReactNode }) {
  return (
    <div>
      {chips}
      <div className="pt-2">{children}</div>
    </div>
  )
}

function ExplorePane({ pane }: { pane: string }) {
  const token = getToken()
  const directory = directoryHasPeople(!!token)
  if (pane === SUGGESTIONS && token) {
    return (
      <UnderTabs chips={directory && <PeopleChips on="suggestions" />}>
        <FollowSuggestions
          token={token}
          empty={
            <EmptyNote>
              {t({ id: 'eunha.explore.nobody_to_follow', defaultMessage: 'There is nobody new to follow here yet.' })}
            </EmptyNote>
          }
        />
      </UnderTabs>
    )
  }
  if (pane === DIRECTORY) {
    return (
      <UnderTabs chips={token && <PeopleChips on="directory" />}>
        <Pane<mastodon.v1.Account>
          {...directoryPeople(token)}
          empty={t({ id: 'eunha.explore.no_one_in_the_directory_yet', defaultMessage: 'No one is in the directory yet.' })}
          skeleton={<AccountListSkeleton />}
        >
          {(items) => <DirectoryRows accounts={items} token={token} />}
        </Pane>
      </UnderTabs>
    )
  }
  if (pane === TAGS) {
    return (
      <UnderTabs>
        <Pane<mastodon.v1.Tag>
          {...trendingTags(token)}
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
      </UnderTabs>
    )
  }
  if (pane === LINKS) {
    return (
      <UnderTabs>
        <Pane<mastodon.v1.TrendLink>
          {...trendingLinks(token)}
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
      </UnderTabs>
    )
  }
  // Trends need no token — an instance publishes them to anyone — but passing
  // one lets the server drop posts from accounts the viewer has blocked or
  // muted.
  return (
    <Pane<mastodon.v1.Status>
      {...trendingPosts(token)}
      empty={t({ id: 'eunha.explore.no_posts_are_trending_yet', defaultMessage: 'No posts are trending yet.' })}
      skeleton={<FeedSkeleton />}
      whole={loadFirstPictures}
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
  )
}

// Keyed, as the trend panes are the same component in the same position:
// without it the paginator would go on showing the previous tab's items.
const drawPane = (pane: string) => <ExplorePane key={pane} pane={pane} />

export default function Explore() {
  const address = useLocation().pathname
  const navigate = useNavigate()
  const token = getToken()
  const mark = useRef<HTMLDivElement>(null)
  const floor = useCallback(() => tabsFloor(mark.current), [])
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
  const directory = directoryHasPeople(!!token)
  const pane = paneAt(pathname, token, directory)
  // The directory is a half of a member's People tab, not a tab of its own.
  const people = token ? SUGGESTIONS : DIRECTORY
  const at = pane === DIRECTORY ? people : pane
  const title = t({ id: 'tabs_bar.explore', defaultMessage: 'Explore' })
  // Posts is at `/explore/posts`, Mastodon's other address for it: `/explore`
  // itself goes on to whichever tab has something.
  const tabs = [
    { to: POSTS, label: t({ id: 'account.posts', defaultMessage: 'Posts' }) },
    { to: TAGS, label: t({ id: 'search_results.hashtags', defaultMessage: 'Hashtags' }) },
    ...(token || directory
      ? [{ to: people, label: t({ id: 'explore.suggested_follows', defaultMessage: 'People' }) }]
      : []),
    { to: LINKS, label: t({ id: 'eunha.explore.links', defaultMessage: 'Links' }) },
  ]

  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={title} rule={false} />
      {/* Wherever the right sidebar, which has a box of its own, is not shown
          (styles.css). Search is a member's (`no-search-for-visitors`). */}
      {token && <SearchField className="explore-search mb-2" />}
      <HeadingTabs mark={mark} label={title} tabs={tabs} at={at} />
      {/* Keyed, so that none shows another's while it loads. The row on iPhone
          and iPad does so itself. */}
      <TimelinePager key={isIos() ? 'row' : at} paths={tabs.map((tab) => tab.to)} at={at} draw={drawPane} floor={floor}>
        {pathname === address && bare ? <FeedSkeleton /> : drawPane(pane)}
      </TimelinePager>
    </div>
  )
}
