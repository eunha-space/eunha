import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { EyeOff, Film, Images } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import {
  getAccountCollections,
  getAccountStatuses,
  getEndorsements,
  type AccountCollection,
} from '../api.ts'
import { useInfiniteFeed } from '../hooks/use-infinite-feed.ts'
import { useResponsiveImage } from '../hooks/use-responsive-image.ts'
import { AccountRow } from '@/components/account-row.tsx'
import { Blurhash } from '@/components/blurhash.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { Label } from '@/components/ui/label.tsx'
import { Switch } from '@/components/ui/switch.tsx'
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

const tab =
  '-mb-px border-b-2 border-transparent px-1 py-3 text-sm font-medium text-muted-foreground no-underline hover:text-foreground'

/**
 * `AccountTabs`: Activity, and Media and Featured where the account shows
 * them, on one row with what the shown tab offers (`actions`) at its end.
 */
export function ProfileTabs({
  account,
  actions,
}: {
  account: mastodon.v1.Account
  actions?: ReactNode
}) {
  const { pathname } = useLocation()
  const views = offeredViews(account)
  const current = profileView(pathname)
  const base = `/@${account.acct}`
  const link = (view: ProfileView, to: string, label: string) => (
    <NavLink
      to={to}
      end
      className={cn(tab, current === view && 'border-primary text-foreground')}
      aria-current={current === view ? 'page' : undefined}
    >
      {label}
    </NavLink>
  )
  return (
    <div className="frame-bleed mt-4 mb-3 flex min-h-11 flex-wrap items-center justify-between gap-x-6 border-b px-3">
      {/* A lone Activity tab is no choice: the row keeps only its line. */}
      {views.length > 1 ? (
        <nav className="flex gap-5" aria-label={t({ id: 'eunha.profile_tabs.profile', defaultMessage: 'Profile' })}>
          {link('activity', base, t({ id: 'account.activity', defaultMessage: 'Activity' }))}
          {views.includes('media') && link('media', `${base}/media`, t({ id: 'account.media', defaultMessage: 'Media' }))}
          {views.includes('featured') && link('featured', `${base}/featured`, t({ id: 'account.featured', defaultMessage: 'Featured' }))}
        </nav>
      ) : (
        <span />
      )}
      {actions}
    </div>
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
        {t({ id: 'notifications.filter.boosts', defaultMessage: 'Boosts' })}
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
      {feed.items === null && <GridSkeleton count={9} className="grid-cols-3 gap-1" />}
      {tiles.length > 0 && (
        <ul className="grid grid-cols-3 gap-1" aria-label={t({ id: 'account.media', defaultMessage: 'Media' })}>
          {tiles.map(({ status, media }) => (
            <li key={`${status.id}:${media.id}`}>
              <MediaTile status={status} media={media} />
            </li>
          ))}
        </ul>
      )}
      {feed.items?.length === 0 && <p className="text-muted-foreground text-sm">{t({ id: 'eunha.profile_tabs.no_media_yet', defaultMessage: 'No media yet.' })}</p>}
      <InfiniteScroll
        onLoadMore={feed.loadMore}
        loading={feed.loadingMore}
        done={feed.done}
        hasItems={tiles.length > 0}
      />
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

/**
 * `AccountFeatured`: the profiles an account endorses, and its collections —
 * the discoverable ones, and to its owner the unlisted ones as well.
 */
export function FeaturedPane({
  account,
  token,
  isSelf,
}: {
  account: mastodon.v1.Account
  token?: string
  isSelf: boolean
}) {
  const [profiles, setProfiles] = useState<mastodon.v1.Account[] | null>(null)
  const [collections, setCollections] = useState<AccountCollection[] | null>(null)

  useEffect(() => {
    setProfiles(null)
    setCollections(null)
    getEndorsements(account.id, token)
      .then(setProfiles)
      .catch(() => setProfiles([]))
    getAccountCollections(account.id, token)
      .then(setCollections)
      .catch(() => setCollections([]))
  }, [account.id, token])

  if (profiles === null || collections === null) {
    return <RowsSkeleton count={2} />
  }

  const listed = collections.filter((c) => c.discoverable)
  const unlisted = isSelf ? collections.filter((c) => !c.discoverable) : []

  if (profiles.length === 0 && listed.length === 0 && unlisted.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {isSelf
          ? t({ id: 'eunha.profile_tabs.you_have_not_featured_any_profiles', defaultMessage: 'You have not featured any profiles or collections yet.' })
          : t({ id: 'eunha.profile_tabs.this_account_has_not_featured_any', defaultMessage: 'This account has not featured any profiles or collections yet.' })}
      </p>
    )
  }

  return (
    <div className="space-y-4">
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
            {c.item_count === 1 ? '1 account' : t({ id: 'eunha.profile_tabs.accounts', defaultMessage: '{item_count} accounts' }, { item_count: c.item_count })}
          </p>
        </li>
      ))}
    </ul>
  )
}
