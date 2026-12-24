import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { EyeOff, Film, Images, Layers } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import {
  getAccountCollections,
  getAccountStatuses,
  getEndorsements,
  type AccountCollection,
} from '../api.ts'
import { useInfiniteFeed } from '../hooks/use-infinite-feed.ts'
import { useResponsiveImage } from '../hooks/use-responsive-image.ts'
import { EmptyNote } from '@/components/page-notes.tsx'
import { AccountRow } from '@/components/account-row.tsx'
import { Blurhash } from '@/components/blurhash.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { RemoteHint } from '@/components/remote-hint.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Label } from '@/components/ui/label.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { useSwitchMotion } from '@/components/timeline-tabs.tsx'
import { refreshPage, useRefreshFetch } from '@/lib/refresh.ts'
import { noteVisit, takeUp, type Arrival } from '@/lib/resume.ts'
import { cn } from '@/lib/utils.ts'
import { GridSkeleton, RowsSkeleton } from '@/components/skeletons.tsx'
import { currentLocale, t } from '@/i18n.tsx'

// What masto.js leaves out of an account: the profile's display preferences,
// which choose its tabs.
interface ProfilePreferences {
  showMedia?: boolean
  showMediaReplies?: boolean
  showFeatured?: boolean
}

function preferences(account: mastodon.v1.Account): Required<ProfilePreferences> {
  const extra = account as mastodon.v1.Account & ProfilePreferences
  return {
    showMedia: extra.showMedia ?? true,
    showMediaReplies: extra.showMediaReplies ?? true,
    showFeatured: extra.showFeatured ?? true,
  }
}

export type ProfileView = 'activity' | 'media' | 'featured'

// Mastodon's profile routes: `/@acct`, `/@acct/with_replies` and
// `/@acct/tagged/:tag` are the activity tab, `/@acct/media` and
// `/@acct/featured` the other two.
export function profileView(pathname: string): ProfileView {
  if (/\/media\/?$/.test(pathname)) return 'media'
  if (/\/featured\/?$/.test(pathname)) return 'featured'
  return 'activity'
}

/**
 * Whether an account offers each tab. An account that hides both its media
 * and its featured tabs gets no tab bar at all, as `AccountTabs` draws none.
 */
export function offeredViews(account: mastodon.v1.Account): ProfileView[] {
  const { showMedia, showFeatured } = preferences(account)
  return [
    'activity',
    ...(showMedia ? (['media'] as const) : []),
    ...(showFeatured ? (['featured'] as const) : []),
  ]
}

/**
 * The path of each tab the account offers, in order. `base` is the profile's
 * own, as the address has it: another spelling would be another page.
 */
export const viewPath = (base: string, view: ProfileView) => (view === 'activity' ? base : `${base}/${view}`)

/**
 * How far down the page the row of tabs, `mark` right above it, comes to stay
 * under the page's header.
 */
export function tabsFloor(mark: HTMLElement | null): number {
  const row = mark?.nextElementSibling
  if (!mark || !row) return 0
  return Math.ceil(mark.getBoundingClientRect().bottom + window.scrollY - parseFloat(getComputedStyle(row).top))
}

/**
 * `AccountTabs`: Activity, and Media and Featured where the account shows
 * them, on one row with what the shown tab offers (`actions`) at its end.
 *
 * They go from one to another as the timelines' do (`TimelineTabs`): each is
 * taken up where it was left, in the place of the one before it in the
 * history, and on a phone a finger brings in the one beside it
 * (`TimelinePager`). The one already open is fetched again, from the row down.
 * The row stays under the page's header as the page
 * scrolls, so what the tabs head can change without the page moving.
 */
export function ProfileTabs({
  account,
  base,
  mark,
  actions,
}: {
  account: mastodon.v1.Account
  base: string
  /** Set to what is right above the row, for `tabsFloor`. */
  mark: RefObject<HTMLDivElement | null>
  actions?: ReactNode
}) {
  const { pathname, key } = useLocation()
  const navigate = useNavigate()
  useLayoutEffect(() => noteVisit(pathname, key), [pathname, key])
  const views = offeredViews(account)
  const current = profileView(pathname)
  const nav = useSwitchMotion(views.map((view) => viewPath(base, view)), viewPath(base, current))
  const labels: Record<ProfileView, string> = {
    activity: t({ id: 'account.activity', defaultMessage: 'Activity' }),
    media: t({ id: 'account.media', defaultMessage: 'Media' }),
    featured: t({ id: 'account.featured', defaultMessage: 'Featured' }),
  }
  const go = (event: MouseEvent, view: ProfileView) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const to = viewPath(base, view)
    // From a hashtag or `with_replies`, Activity goes to the profile's own.
    if (view === current && to !== pathname) return
    event.preventDefault()
    if (view === current) {
      refreshPage(tabsFloor(mark.current))
      return
    }
    navigate(to, { replace: true, state: takeUp(to, tabsFloor(mark.current)) satisfies Arrival })
  }
  return (
    <>
      <div ref={mark} className="pt-4" />
      <div
        className={cn(
          'frame-bleed flex min-h-11 flex-wrap items-center justify-between gap-x-6 border-b px-3',
          views.length > 1 && 'profile-tabs',
        )}
      >
        {/* A lone Activity tab is no choice: the row keeps only its line. */}
        {views.length > 1 ? (
          <nav
            ref={nav}
            data-slot="timeline-tabs"
            className="flex gap-5"
            aria-label={t({ id: 'eunha.profile_tabs.profile', defaultMessage: 'Profile' })}
          >
            {views.map((view) => (
              <Link
                key={view}
                to={viewPath(base, view)}
                replace
                onClick={(event) => go(event, view)}
                className={cn(
                  'hover:text-foreground text-sm font-medium no-underline',
                  current === view ? 'text-foreground' : 'text-muted-foreground',
                )}
                aria-current={current === view ? 'page' : undefined}
              >
                <span data-slot="timeline-label" className="relative -mb-px block px-1 pt-3 pb-3.5">
                  {labels[view]}
                  {current === view && (
                    <span aria-hidden data-slot="timeline-indicator" className="bg-primary absolute inset-x-0 bottom-0 h-0.5" />
                  )}
                </span>
              </Link>
            ))}
          </nav>
        ) : (
          <span />
        )}
        {actions}
      </div>
    </>
  )
}

// The activity tab's filters, kept per browser as Mastodon keeps them
// (`account-filters` in local storage): boosts shown, replies hidden.
const FILTERS_KEY = 'eunha:account-filters'

export interface ActivityFilters {
  boosts: boolean
  replies: boolean
}

function readFilters(): ActivityFilters {
  try {
    const saved = JSON.parse(localStorage.getItem(FILTERS_KEY) ?? '{}') as Partial<ActivityFilters>
    return { boosts: saved.boosts ?? true, replies: saved.replies ?? false }
  } catch {
    return { boosts: true, replies: false }
  }
}

export function useActivityFilters(): [ActivityFilters, (next: ActivityFilters) => void] {
  const [filters, setFilters] = useState(readFilters)
  const update = (next: ActivityFilters) => {
    setFilters(next)
    try {
      localStorage.setItem(FILTERS_KEY, JSON.stringify(next))
    } catch {
      // A private window keeps the choice for this page only.
    }
  }
  return [filters, update]
}

/** The activity tab's boosts and replies switches, for the end of the tab row. */
export function ActivitySwitches({
  filters,
  onChange,
  repliesForced,
}: {
  filters: ActivityFilters
  onChange: (next: ActivityFilters) => void
  repliesForced: boolean
}) {
  return (
    <div className="flex items-center gap-4 py-2">
      <Label className="text-muted-foreground text-[13px] font-normal">
        <Switch
          size="sm"
          checked={filters.boosts}
          onCheckedChange={(boosts) => onChange({ ...filters, boosts })}
        />
        {t({ id: 'notifications.filter.boosts', defaultMessage: 'Reposts' })}
      </Label>
      <Label className="text-muted-foreground text-[13px] font-normal">
        <Switch
          size="sm"
          checked={repliesForced || filters.replies}
          disabled={repliesForced}
          onCheckedChange={(replies) => onChange({ ...filters, replies })}
        />
        {t({ id: 'eunha.profile_tabs.replies', defaultMessage: 'Replies' })}
      </Label>
    </div>
  )
}

// `last_status_at` is a day, not a moment: "Mar 5", or "Mar 5, 2022" outside
// the current year, read in UTC so the day does not shift with the timezone.
function postDay(day: string): string {
  const date = new Date(day)
  return date.toLocaleDateString(currentLocale(), {
    month: 'short',
    day: 'numeric',
    year: date.getUTCFullYear() === new Date().getUTCFullYear() ? undefined : 'numeric',
    timeZone: 'UTC',
  })
}

/**
 * The featured hashtags to narrow the activity tab by: one row under the tabs
 * that scrolls sideways rather than wrapping, led by **All posts**, and when a
 * hashtag is picked, a heading that says so and how much it holds.
 */
export function FeaturedTagFilter({
  account,
  featuredTags,
  tagged,
}: {
  account: mastodon.v1.Account
  featuredTags: mastodon.v1.FeaturedTag[]
  tagged?: string
}) {
  const base = `/@${account.acct}`
  const strip = useRef<HTMLElement>(null)
  // A picked hashtag far along the row is scrolled into the middle of it,
  // sideways only, so the page itself stays where it is.
  useEffect(() => {
    const nav = strip.current
    const on = nav?.querySelector<HTMLElement>('[aria-current="page"]')
    if (!nav || !on) return
    nav.scrollLeft = on.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2
  }, [tagged, featuredTags])
  if (featuredTags.length === 0 && !tagged) return null
  const picked = tagged?.toLowerCase()
  const active = featuredTags.find((tag) => tag.name.toLowerCase() === picked)
  const chip = (on: boolean) =>
    cn(
      'inline-flex min-h-8 shrink-0 items-center rounded-full border px-3 text-[13px] whitespace-nowrap no-underline',
      on
        ? 'border-foreground bg-foreground text-background font-semibold'
        : 'bg-card text-foreground hover:border-primary',
    )
  return (
    <>
      {featuredTags.length > 0 && (
        <div className="frame-bleed relative -mt-3 border-b">
          <nav
            ref={strip}
            className="flex gap-2 overflow-x-auto py-2.5 pr-12 pl-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            aria-label={t({ id: 'account_edit.featured_hashtags.title', defaultMessage: 'Featured hashtags' })}
          >
            <Link to={base} aria-current={tagged ? undefined : 'page'} className={chip(!tagged)}>
              {t({ id: 'eunha.profile_tabs.all_posts', defaultMessage: 'All posts' })}
            </Link>
            {featuredTags.map((tag) => {
              const on = tag === active
              return (
                <Link
                  key={tag.id}
                  to={on ? base : `${base}/tagged/${encodeURIComponent(tag.name)}`}
                  aria-current={on ? 'page' : undefined}
                  className={chip(on)}
                >
                  <span className="opacity-55" aria-hidden="true">#</span>
                  {tag.name}
                </Link>
              )
            })}
          </nav>
          {/* Says the row goes on past the edge. */}
          <div
            aria-hidden="true"
            className="from-background pointer-events-none absolute inset-y-0 right-0 w-12 bg-gradient-to-l"
          />
        </div>
      )}
      {tagged && (
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-bold">#{active?.name ?? tagged}</h2>
            {active && (
              <p className="text-muted-foreground text-[13px]">
                {t({ id: 'eunha.profile_tabs.tag_posts', defaultMessage: '{count, plural, one {# post} other {# posts}}' }, { count: active.statusesCount })}
                {active.lastStatusAt && (
                  <>
                    {' · '}
                    {t({ id: 'eunha.profile_tabs.last_post_on', defaultMessage: 'last post on {date}' }, { date: postDay(active.lastStatusAt) })}
                  </>
                )}
              </p>
            )}
          </div>
          <Link to={base} className="shrink-0 py-2 text-[13px]">
            {t({ id: 'eunha.profile_tabs.show_all_posts', defaultMessage: 'Show all posts' })}
          </Link>
        </div>
      )}
    </>
  )
}

/**
 * `AccountGallery`: an account's media, as a grid of thumbnails each opening its
 * post. Replies are left out unless the account shows them
 * (`show_media_replies`), as upstream asks with `exclude_replies`.
 */
export function MediaGrid({ account, token }: { account: mastodon.v1.Account; token?: string }) {
  const { showMediaReplies } = preferences(account)
  const feed = useInfiniteFeed<mastodon.v1.Status>(
    (maxId) =>
      getAccountStatuses(account.id, token, maxId, {
        onlyMedia: true,
        excludeReplies: !showMediaReplies,
      }).then((page) => page.statuses),
    [account.id, token, showMediaReplies],
    `profile-media:${account.acct}`,
  )
  const tiles = (feed.items ?? []).flatMap((status) => {
    const original = status.reblog ?? status
    return original.mediaAttachments
      .filter((m) => m.type !== 'unknown')
      .map((media) => ({ status: original, media }))
  })

  return (
    <div className="space-y-2">
      {feed.error && <p className="text-destructive text-sm">{feed.error}</p>}
      {feed.items === null && !feed.error && <GridSkeleton count={9} className="grid-cols-3 gap-1" />}
      {tiles.length > 0 && (
        <ul className="grid grid-cols-3 gap-1" aria-label={t({ id: 'account.media', defaultMessage: 'Media' })}>
          {tiles.map(({ status, media }) => (
            <li key={`${status.id}:${media.id}`}>
              <MediaTile status={status} media={media} />
            </li>
          ))}
        </ul>
      )}
      {feed.items?.length === 0 && <EmptyNote>{t({ id: 'eunha.profile_tabs.no_media_yet', defaultMessage: 'No media yet.' })}</EmptyNote>}
      <InfiniteScroll
        onLoadMore={feed.loadMore}
        loading={feed.loadingMore}
        done={feed.done}
        hasItems={tiles.length > 0}
      />
      {feed.items && feed.done && <RemoteHint account={account} list="posts" />}
    </div>
  )
}

function MediaTile({
  status,
  media,
}: {
  status: mastodon.v1.Status
  media: mastodon.v1.MediaAttachment
}) {
  // A sensitive post's media stays behind its blurhash here too, as the
  // gallery hides it until opened.
  const hidden = status.sensitive
  const preview = media.previewUrl || media.url || ''
  const moving = media.type === 'video' || media.type === 'gifv'
  return (
    <Link
      to={`/@${status.account.acct}/${status.id}`}
      className="bg-muted relative block aspect-square overflow-hidden rounded-md"
      aria-label={media.description || (hidden ? t({ id: 'eunha.profile_tabs.sensitive_media', defaultMessage: 'Sensitive media' }) : t({ id: 'account.media', defaultMessage: 'Media' }))}
    >
      {hidden ? (
        <>
          {media.blurhash && (
            <Blurhash hash={media.blurhash} className="absolute inset-0 h-full w-full" />
          )}
          <span className="absolute inset-0 flex items-center justify-center text-white">
            <EyeOff className="size-5 drop-shadow" />
          </span>
        </>
      ) : media.type === 'audio' || !preview ? (
        <span className="text-muted-foreground absolute inset-0 flex items-center justify-center">
          <Images className="size-6" />
        </span>
      ) : (
        <TileImage media={media} />
      )}
      {moving && !hidden && (
        <Film className="absolute right-1.5 bottom-1.5 size-4 text-white drop-shadow" />
      )}
    </Link>
  )
}

function TileImage({ media }: { media: mastodon.v1.MediaAttachment }) {
  const { ref, src, srcSet, sizes } = useResponsiveImage<HTMLImageElement>(media)
  return (
    <img
      ref={ref}
      src={src}
      srcSet={srcSet}
      sizes={sizes}
      alt={media.description ?? ''}
      loading="lazy"
      className="absolute inset-0 h-full w-full object-cover"
    />
  )
}

export interface Featured {
  profiles: mastodon.v1.Account[]
  collections: AccountCollection[]
}

/**
 * What the featured tab shows, null until it is in, and what asks for it. Kept
 * by the profile rather than the tab: a finger draws the tab beside another
 * one, and the page that takes over from it goes on with the same.
 */
export function useFeatured(account: mastodon.v1.Account | null, token?: string) {
  const id = account?.id
  const [held, setHeld] = useState<{ of: string; featured: Featured } | null>(null)
  const asked = useRef<string | null>(null)
  // Asked for once per `refresh`; what is shown stays until the answer is in.
  const load = useCallback((refresh: number) => {
    if (!id) return
    const of = JSON.stringify([id, token])
    const ask = JSON.stringify([id, token, refresh])
    if (asked.current === ask) return
    asked.current = ask
    void Promise.all([
      getEndorsements(id, token).catch(() => null),
      getAccountCollections(id, token).catch(() => null),
    ]).then(([profiles, collections]) => {
      if (asked.current !== ask) return
      setHeld((prev) => {
        const shown = prev?.of === of ? prev.featured : null
        return {
          of,
          featured: {
            profiles: profiles ?? shown?.profiles ?? [],
            collections: collections ?? shown?.collections ?? [],
          },
        }
      })
    })
  }, [id, token])
  return { featured: held?.of === JSON.stringify([id, token]) ? held.featured : null, load }
}

/**
 * `AccountFeatured`: the profiles an account endorses, and its collections —
 * the discoverable ones, and to its owner the unlisted ones as well.
 */
export function FeaturedPane({
  featured,
  load,
  isSelf,
}: ReturnType<typeof useFeatured> & { isSelf: boolean }) {
  const refresh = useRefreshFetch()
  useEffect(() => load(refresh), [load, refresh])
  if (featured === null) return <RowsSkeleton count={2} />
  const { profiles, collections } = featured

  const listed = collections.filter((c) => c.discoverable)
  const unlisted = isSelf ? collections.filter((c) => !c.discoverable) : []

  // The only way to one's collections, so there with none yet.
  const manage = isSelf && (
    <Button variant="secondary" size="sm" render={<Link to="/collections" />}>
      <Layers /> {t({ id: 'eunha.settings.manage_collections', defaultMessage: 'Manage collections' })}
    </Button>
  )

  if (profiles.length === 0 && listed.length === 0 && unlisted.length === 0) {
    return (
      <div className="space-y-3">
        <p className="text-muted-foreground text-sm">
          {isSelf
            ? t({ id: 'eunha.profile_tabs.you_have_not_featured_any_profiles', defaultMessage: 'You have not featured any profiles or collections yet.' })
            : t({ id: 'eunha.profile_tabs.this_account_has_not_featured_any', defaultMessage: 'This account has not featured any profiles or collections yet.' })}
        </p>
        {manage}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {manage}
      {profiles.length > 0 && (
        <section className="space-y-1">
          <h2 className="text-muted-foreground text-sm font-semibold">{t({ id: 'search_results.accounts', defaultMessage: 'Profiles' })}</h2>
          <div className="divide-y rounded-lg border">
            {profiles.map((p) => (
              <AccountRow key={p.id} account={p} />
            ))}
          </div>
        </section>
      )}
      {(listed.length > 0 || unlisted.length > 0) && (
        <section className="space-y-1">
          <h2 className="text-muted-foreground text-sm font-semibold">{t({ id: 'navigation_bar.collections', defaultMessage: 'Collections' })}</h2>
          <CollectionList collections={listed} />
          {unlisted.length > 0 && (
            <>
              <h3 className="text-muted-foreground pt-2 text-xs font-semibold">
                {t({ id: 'collections.unlisted_collections_with_count', defaultMessage: 'Unlisted collections ({count})' }, { count: unlisted.length })}
              </h3>
              <p className="text-muted-foreground text-xs">
                {t({ id: 'collections.unlisted_collections_description', defaultMessage: 'These don’t appear on your profile to others. Anyone with the link can discover them.' })}
              </p>
              <CollectionList collections={unlisted} />
            </>
          )}
        </section>
      )}
    </div>
  )
}

function CollectionList({ collections }: { collections: AccountCollection[] }) {
  if (collections.length === 0) return null
  return (
    <ul className="divide-y rounded-lg border">
      {collections.map((c) => (
        <li key={c.id} className="space-y-0.5 px-3 py-2">
          <Link className="text-sm font-medium" to={`/collections/${c.id}`}>{c.name}</Link>
          {c.description && <p className="text-muted-foreground text-xs">{c.description}</p>}
          <p className="text-muted-foreground text-xs">
            {t({ id: 'eunha.profile_tabs.accounts', defaultMessage: '{item_count, plural, one {# account} other {# accounts}}' }, { item_count: c.item_count })}
          </p>
        </li>
      ))}
    </ul>
  )
}
