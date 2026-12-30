import { Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import {
  AtSign,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Flag,
  Mail,
  Lock,
  MoreHorizontal,
  NotebookPen,
  Pencil,
  Repeat2,
  Search,
  Eye,
  EyeOff,
  ShieldUser,
  TrendingUp,
  UserMinus,
  UserPlus,
  VolumeX,
} from 'lucide-react'

import { MastoHttpError } from 'masto'
import type { mastodon } from '../masto.ts'
import {
  getAccountFeaturedTags,
  getAccountStatuses,
  getCurrentAccount,
  getPinnedStatuses,
  getRelationship,
  lookupAccount,
  setAccountNote,
  setBlock,
  setFollow,
  setMute,
  type AsyncRefreshHeader,
} from '../api.ts'
import { getToken } from '../auth.ts'
import { getMeAccount, getMeId, loadMe } from '../me.ts'
import { gatherThreads, withoutMessages } from '../lib/statuses.ts'
import { kept } from '../lib/kept.ts'
import { useKeptState } from '../lib/kept-state.ts'
import { knowAccount, knownAccount, relationships } from '../lib/known.ts'
import { chatPath } from '../lib/open-chats.ts'
import { useInfiniteFeed } from '../hooks/use-infinite-feed.ts'
import { useFollowRequestCount } from '@/hooks/use-follow-request-count.ts'
import { usePromotion } from '@/hooks/use-promotion.ts'
import { usePendingFollow } from '@/hooks/use-pending-follow.ts'
import { EmptyNote } from '@/components/page-notes.tsx'
import { FamiliarFollowers, useFamiliarFollowers } from '@/components/familiar-followers.tsx'
import { FollowButtonIcon, FollowButtonSpinner, FollowLabel } from '@/components/follow-button.tsx'
import { useConfirmUnfollow } from '@/components/confirm-unfollow.tsx'
import { removeFollowerLabel, useRemoveFollower } from '@/components/remove-follower.tsx'
import { calendarDay } from '@/lib/date.ts'
import { useWidthGlide } from '@/lib/motion.ts'
import { can, getAccount, getAccountDetails, undoAccount, type AdminAccount } from '../admin-api.ts'
import { AccountActionDialog } from '@/components/admin/account-action-dialog.tsx'
import { useRolePermissions } from '@/components/admin/admin-layout.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { ImageViewer } from '@/components/image-viewer.tsx'
import { PageBody, PageHeader } from '@/components/page-header.tsx'
import {
  PostSwitches,
  FeaturedTagFilter,
  FeaturedPane,
  MediaGrid,
  offeredViews,
  ProfileTabs,
  profileView,
  tabsFloor,
  usePostFilters,
  useFeatured,
  viewPath,
  type ProfileView,
} from '@/components/profile-tabs.tsx'
import { useProfileTranslation } from '@/components/translation.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { ThreadPosts } from '@/components/thread-posts.tsx'
import { ReportDialog } from '@/components/report-dialog.tsx'
import { setRecommended, useRecommendationChanges } from '@/lib/recommendations.ts'
import { useComposeModal } from '@/components/compose-modal.tsx'
import { useInteractionDialog } from '@/components/interaction-dialog.tsx'
import { InfiniteScroll, ListFetching } from '@/components/infinite-scroll.tsx'
import { RemoteHint } from '@/components/remote-hint.tsx'
import { followRefresh } from '@/lib/follow-refresh.ts'
import { mutedMessage, mutedRepostsMessage } from '@/lib/mute.ts'
import { TimelinePager } from '@/components/timeline-pager.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { EmailSubscriptionForm } from '@/components/email-subscription-form.tsx'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog.tsx'
import { koreanBreaks } from '@/lib/korean.ts'
import { useMentionedOnProfile } from '@/lib/shown-profile.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { AnimateEmoji, DisplayName, EmojiHtml, EmojiText } from '@/components/emoji.tsx'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { Badge } from '@/components/ui/badge.tsx'
import { Button, buttonVariants } from '@/components/ui/button.tsx'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx'
import { Separator } from '@/components/ui/separator.tsx'
import { Textarea } from '@/components/ui/textarea.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { useAnimatedHeader, useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { useContentLinks } from '@/hooks/use-content-links.ts'
import { useIsMobile } from '@/hooks/use-mobile.ts'
import { isIos } from '@/lib/install.ts'
import { hostDrawsNavigation } from '@/lib/host.ts'
import { loadFirstPictures } from '@/lib/post-pictures.ts'
import { PeekContext } from '@/lib/resume.ts'
import { localizeLinks } from '@/lib/content.ts'
import { PROFILE_HEADER } from '@/lib/media-shape.ts'
import { FeedSkeleton, ProfileSkeleton } from '@/components/skeletons.tsx'
import { siteName } from '@/lib/server-meta.ts'
import { t } from '@/i18n.tsx'
import { FormattedMessage } from 'react-intl'
import { fullAcct, handle } from '@/lib/handle.ts'
import { fetchLater, lazyPage } from '@/lib/lazy-page.ts'
import { hasCustomAvatar, hasCustomHeader, type ImageKind } from '@/lib/profile-images.ts'
import type { EditField } from '@/components/profile-edit.tsx'

// The editor, which only one's own profile opens.
const profileEdit = () => import('@/components/profile-edit.tsx')
const ProfileEditModal = lazyPage(() => profileEdit().then((module) => module.ProfileEditModal))


// The handle as everywhere, `@user` for an account of this server and
// `@user@domain` for one of another (`lib/handle.ts`), breaking as `Handle`
// does. The button beside it copies either in full, which is what finds the
// account from another server.
//
// The server's half, or the whole of a handle that shows no server, opens
// an explanation of it, the part of the page least like anything on X. A remote
// handle's is Mastodon's.
function HandleText({ acct }: { acct: string }) {
  const [username, domain] = acct.split('@')
  return (
    <span className="min-w-0 wrap-anywhere">
      {domain && <>@{username}<wbr /></>}
      <Popover>
        {/* A span, as a button's text does not break over lines. */}
        <PopoverTrigger
          nativeButton={false}
          render={<span />}
          aria-label={t({ id: 'eunha.profile.about_handle', defaultMessage: '{domain}: what is this?' }, { domain: domain || handle(acct) })}
          className="decoration-muted-foreground/60 hover:text-foreground cursor-help underline decoration-dotted underline-offset-4"
        >
          @{domain || username}
        </PopoverTrigger>
        <PopoverContent sheet align="start" className="gap-2 p-3 wrap-anywhere">
          <HandleExplanation acct={acct} />
        </PopoverContent>
      </Popover>
    </span>
  )
}

// A handle with no server in it is not like an email address, so a local one
// says instead where the name alone is enough and what it is elsewhere. Drawn
// once it is open, by when the instance has said what its domain is.
function HandleExplanation({ acct }: { acct: string }) {
  const [username, domain] = acct.split('@')
  if (!domain) {
    return (
      <>
        <PopoverTitle className="font-semibold">
          {t({ id: 'eunha.profile.local_handle', defaultMessage: 'An account on {name}' }, { name: siteName() })}
        </PopoverTitle>
        <p>
          {t({ id: 'eunha.profile.local_handle_here', defaultMessage: 'Here, {handle} is enough to find or mention this account.' }, { handle: handle(acct) })}
        </p>
        <p>
          {t({ id: 'eunha.profile.local_handle_elsewhere', defaultMessage: 'People on other sites need the whole handle, {handle}. The copy button copies it.' }, { handle: handle(fullAcct(acct)) })}
        </p>
      </>
    )
  }
  return (
    <>
      <PopoverTitle className="font-semibold">
        {t({ id: 'account.name.help.header', defaultMessage: 'A handle is like an email address' })}
      </PopoverTitle>
      <p>
        {t({ id: 'eunha.profile.handle_username', defaultMessage: '{username} is this account’s username on its own site. Someone on another site might have the same username.' }, { username })}
      </p>
      <p>
        {t({ id: 'eunha.profile.handle_domain', defaultMessage: '{domain} is the site this account’s profile and posts are on.' }, { domain })}
      </p>
      <p>
        {t({ id: 'eunha.profile.handle_reach', defaultMessage: 'You can follow and talk with people whichever site they are on, just as email reaches people at any provider.' })}
      </p>
    </>
  )
}

function CopyHandleButton({ acct }: { acct: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`@${fullAcct(acct)}`)
      setCopied(true)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon"
            variant="ghost"
            className="size-6"
            aria-label={
              copied
                ? t({ id: 'copypaste.copied', defaultMessage: 'Copied' })
                : t({ id: 'eunha.profile.copy_handle', defaultMessage: 'Copy handle' })
            }
            onClick={() => void copy()}
          />
        }
      >
        {copied ? <Check /> : <Copy />}
      </TooltipTrigger>
      <TooltipContent className="break-all">@{fullAcct(acct)}</TooltipContent>
    </Tooltip>
  )
}

// The way to the account's page in the administration, for a role that may open
// it. It sits by the handle, on every profile, so that it neither hides in the
// menu nor takes room from the buttons beside the avatar on a phone.
function ModerateButton({ account }: { account: mastodon.v1.Account }) {
  const label = t({ id: 'status.admin_account', defaultMessage: 'Open moderation interface for @{name}' }, { name: account.acct })
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            to={`/admin/accounts/${account.id}`}
            className={buttonVariants({ size: 'icon-xs', variant: 'ghost' })}
            aria-label={label}
          />
        }
      >
        <ShieldUser />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

// Mention and Message sit beside Follow rather than in the menu, so that
// writing to someone is as easy to find as following them (the
// `profile-mention-message-buttons` divergence).
function ProfileIconAction({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button size="sm" variant="outline" aria-label={label} onClick={onClick} />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/**
 * `email_subscriptions` from the account entity, which masto.js does not
 * model: present and true while the account offers subscriptions by email.
 */
function offersEmailSubscriptions(account: mastodon.v1.Account): boolean {
  const extra = account as unknown as {
    emailSubscriptions?: boolean
    email_subscriptions?: boolean
  }
  return extra.emailSubscriptions === true || extra.email_subscriptions === true
}

/**
 * The signed-in account's private note on this profile. Nothing shows until
 * there is a note or the … menu opens the editor; a note then sits above the
 * bio with an edit button beside it.
 */
function PrivateNote({ accountId, token, note, draft, onDraft, onSaved }: {
  accountId: string
  token: string
  note: string
  /** The note being edited, or `undefined` while not editing. */
  draft: string | undefined
  onDraft: (draft: string | undefined) => void
  onSaved: (relationship: mastodon.v1.Relationship) => void
}) {
  const [saving, setSaving] = useState(false)
  const title = t({ id: 'account.note.title', defaultMessage: 'Personal note (visible only to you)' })

  const save = async () => {
    if (draft === undefined) return
    setSaving(true)
    try {
      onSaved(await setAccountNote(accountId, token, draft))
      onDraft(undefined)
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  if (draft === undefined) {
    if (!note) return null
    return (
      <section aria-label={title} className="bg-muted mt-4 flex items-start gap-2.5 rounded-lg py-2 pr-1.5 pl-3 text-sm">
        <Lock className="text-muted-foreground mt-1 size-3.5 shrink-0" aria-hidden />
        <p className="min-w-0 flex-1 py-0.5 break-words whitespace-pre-wrap">{note}</p>
        <Button size="icon-sm" variant="ghost" className="text-muted-foreground shrink-0"
          aria-label={t({ id: 'account.edit_note', defaultMessage: 'Edit personal note' })}
          title={t({ id: 'account.edit_note', defaultMessage: 'Edit personal note' })}
          onClick={() => onDraft(note)}>
          <Pencil />
        </Button>
      </section>
    )
  }

  return (
    <section className="bg-muted mt-4 space-y-2 rounded-lg p-3 text-sm">
      <label htmlFor={`private-note-${accountId}`} className="text-muted-foreground flex items-center gap-1.5 font-medium">
        <Lock className="size-3.5" aria-hidden /> {title}
      </label>
      <Textarea id={`private-note-${accountId}`} autoFocus value={draft} maxLength={2000} disabled={saving}
        className="bg-background" onChange={(event) => onDraft(event.target.value)} />
      <div className="flex gap-2">
        <Button size="sm" disabled={saving} onClick={save}>{t({ id: 'eunha.profile.save_note', defaultMessage: 'Save note' })}</Button>
        <Button size="sm" variant="ghost" disabled={saving} onClick={() => onDraft(undefined)}>{t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}</Button>
      </div>
    </section>
  )
}

/** How long a profile waits for the latest posts to come from its server. */
const BACKFILL_PATIENCE_MS = 60_000

/** How many times a page of older posts has the account's server asked. */
const OLDER_ROUNDS = 5

const holdOlder = () => {}

/** Ids go by when a post was written, and are too long for a number. */
const newestFirst = (a: { id: string }, b: { id: string }) =>
  b.id.length - a.id.length || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)

// The Posts and Replies tabs: the featured hashtags to narrow it by, the pins, and the
// posts.
function PostsPane({
  account,
  handle,
  token,
  replies,
  boosts,
  tagged,
  settled,
  featuredTags,
  pinned,
  onPinChange,
  showAllPinned,
  onShowAllPinned,
  backfill,
  onBackfill,
  switches,
}: {
  account: mastodon.v1.Account
  handle: string
  token: string | null
  replies: boolean
  boosts: boolean
  tagged?: string
  /** Whether what is over the tabs is known, which would move the posts. */
  settled: boolean
  /** These two head the posts, which wait for them: `null` until known. */
  featuredTags: mastodon.v1.FeaturedTag[] | null
  pinned: mastodon.v1.Status[] | null
  onPinChange: () => void
  showAllPinned: boolean
  onShowAllPinned: () => void
  /** The read of the account's latest posts from its own server under way. */
  backfill: AsyncRefreshHeader | null
  onBackfill: Dispatch<SetStateAction<AsyncRefreshHeader | null>>
  /** The boosts switch, where the row of tabs has no room for them. */
  switches: ReactNode
}) {
  // `exclude_replies` in Posts, with `exclude_leading_mentions`, since a post
  // that opens with someone's mention reads as a reply to them;
  // `exclude_reblogs` from its switch and always in Replies; and `tagged` from a
  // featured hashtag. The other tabs page their own statuses.
  //
  // How many pages wait for the account's own server to be read on from. One
  // left behind by a switch still counts, so only a feed that is itself
  // waiting for a page says so.
  const [readingOn, setReadingOn] = useState(0)
  const feed = useInfiniteFeed<mastodon.v1.Status>(
    async (maxId) => {
      const filter = {
        excludeReplies: !replies,
        excludeLeadingMentions: !replies,
        excludeReblogs: !boosts,
        tagged,
      }
      for (let round = 1; ; round++) {
        const page = await getAccountStatuses(account.id, token ?? undefined, maxId, filter)
        const { statuses, refresh, completeTo } = page
        if (!token) return statuses
        if (completeTo) {
          // Below `completeTo` some posts may be missing: they are shown once
          // the ones between them have been read, which starts on reaching them.
          const complete = statuses.filter((s) => newestFirst(s, { id: completeTo }) <= 0)
          if (complete.length > 0) return complete
          if (!refresh || round >= OLDER_ROUNDS) return statuses
        } else {
          if (!refresh) return statuses
          if (!maxId) {
            onBackfill((held) => (held?.id === refresh.id ? held : refresh))
            return statuses
          }
        }
        setReadingOn((n) => n + 1)
        try {
          await followRefresh(refresh, token, { patience: BACKFILL_PATIENCE_MS })
        } finally {
          setReadingOn((n) => n - 1)
        }
      }
    },
    [account.id, token, replies, boosts, tagged],
    `profile:${handle}`,
    undefined,
    loadFirstPictures,
  )
  // Coming later, what heads the posts would push them down.
  const headed = settled && featuredTags !== null && pinned !== null
  const statuses = headed ? withoutMessages(feed.items) : null
  const { mutate: mutateFeed, peek: latestPosts, reload: reloadFeed } = feed
  const fetchingOlder = readingOn > 0 && (feed.loadingMore || feed.items === null)

  const peeking = useContext(PeekContext) !== null
  // The account's latest posts are being read from its own server: take them
  // in as they come, beside those the feed already holds. The page does, not
  // the tab as a finger brings it in, which it may yet put back.
  useEffect(() => {
    if (!backfill || !token || peeking) return
    let cancelled = false
    let shown = 0
    followRefresh(backfill, token, {
      patience: BACKFILL_PATIENCE_MS,
      cancelled: () => cancelled,
      onLook: async (count, finished) => {
        // Read to the end, the feed starts over from what is complete.
        if (finished) return reloadFeed()
        if (count <= shown) return
        const latest = await latestPosts()
        if (cancelled) return
        shown = count
        mutateFeed((held) => {
          const ids = new Set(held.map((s) => s.id))
          return [...held, ...latest.filter((s) => !ids.has(s.id))].sort(newestFirst)
        })
      },
    })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) onBackfill(null)
      })
    return () => {
      cancelled = true
    }
  }, [backfill, onBackfill, token, peeking, replies, boosts, tagged, account.id, latestPosts, mutateFeed, reloadFeed])

  // Upstream's `usePinnedStatusIds`: only the newest pin is shown until the
  // reader asks for the rest, so a profile with many pins does not push its
  // recent posts out of sight.
  const shownPinned =
    pinned && !showAllPinned ? pinned.slice(0, 1) : pinned
  // A pinned post that is also the newest post would show twice in a row,
  // once above the line and again right below it; the timeline leaves out
  // its newest posts while they are among the pins shown. Further down, a
  // pinned post keeps its place, as on Mastodon.
  const shownPinnedIds = new Set(shownPinned?.map((s) => s.id))
  const firstUnpinned =
    statuses?.findIndex((s) => s.reblog || !shownPinnedIds.has(s.id)) ?? 0
  const timeline = statuses?.slice(
    firstUnpinned === -1 ? statuses.length : firstUnpinned,
  )
  // A thread of the account's own is one row, as on the home timeline.
  const rows = timeline && gatherThreads(timeline)
  const card = (s: mastodon.v1.Status, threadLine: boolean | 'gap' = false) => (
    <StatusCard
      key={s.id}
      status={s.reblog ?? s}
      token={token ?? ''}
      boostedBy={s.reblog ? s.account : undefined}
      filterContext="account"
      onPinChange={onPinChange}
      threadLine={threadLine}
    />
  )

  return (
    <div className="space-y-2 pt-3">
      {switches && <div className="frame-bleed -mt-3 flex justify-end border-b px-3">{switches}</div>}
      <div className={cn('space-y-2', switches && 'pt-1')}>
        <FeaturedTagFilter account={account} featuredTags={headed ? featuredTags : []} tagged={tagged} />
        {/* The pins, the line under them and the timeline meet with no
            gap, as a stack's rows meet at their rule: each row carries its
            own padding, and a gap here left a blank band under the last
            pin (or its button) and over the first post. */}
        <div className="empty:hidden">
          {headed && !!pinned?.length && (
            // No heading: each pinned card carries its own Pinned badge.
            <section aria-label={t({ id: 'account.timeline.pinned', defaultMessage: 'Pinned' })}>
              <TimelineStack>
                {shownPinned?.map((s) => (
                  <StatusCard
                    key={s.id}
                    status={s}
                    token={token ?? ''}
                    filterContext="account"
                    onPinChange={onPinChange}
                    pinned
                  />
                ))}
                {/* A row of the stack rather than a button under it, so it
                    takes the rule between rows and lines up with their text.
                    `border-0` drops the button's own border, which would
                    take the stack's colour and box the row; the stack's
                    rule over it is still drawn. */}
                {pinned.length > 1 && !showAllPinned && (
                  <Button
                    variant="ghost"
                    className="text-primary hover:text-primary h-11 w-full justify-start rounded-none border-0 px-3 sm:px-4"
                    onClick={onShowAllPinned}
                  >
                    {t({ id: 'account.timeline.pinned.view_all', defaultMessage: 'View all pinned posts' })}
                  </Button>
                )}
              </TimelineStack>
            </section>
          )}
          {feed.error && <p className="text-destructive text-sm">{feed.error}</p>}
          {statuses === null && !feed.error && <FeedSkeleton />}
          {!!pinned?.length && !!timeline?.length && <Separator className="frame-bleed h-px" />}
          {!!timeline?.length && (
            <TimelineStack>
              {rows?.map((row) =>
                row.kind === 'thread' ? (
                  <div key={`thread-${row.posts[0].id}`}>
                    <ThreadPosts posts={row.posts} card={card} />
                  </div>
                ) : (
                  card(row.status)
                ),
              )}
            </TimelineStack>
          )}
        </div>
        {(backfill || fetchingOlder) && (
          <ListFetching>
            {backfill
              ? t({ id: 'eunha.profile.fetching_posts', defaultMessage: 'Fetching recent posts from {domain}' }, { domain: account.acct.split('@')[1] ?? '' })
              : t({ id: 'eunha.profile.fetching_older_posts', defaultMessage: 'Fetching older posts from {domain}' }, { domain: account.acct.split('@')[1] ?? '' })}
          </ListFetching>
        )}
        {statuses?.length === 0 && !backfill && (
          <EmptyNote>{t({ id: 'eunha.profile.no_posts_yet', defaultMessage: 'No posts yet.' })}</EmptyNote>
        )}
        {/* Older posts wait for the latest: asked for now, they would only
            follow the same refresh a second time. And for those held to be
            drawn, as the end of an empty list is always in view. */}
        <InfiniteScroll
          onLoadMore={backfill || !headed ? holdOlder : feed.loadMore}
          loading={feed.loadingMore && !fetchingOlder}
          done={feed.done && !backfill}
          hasItems={!!statuses?.length}
        />
        {statuses && feed.done && !backfill && <RemoteHint account={account} list="posts" />}
      </div>
    </div>
  )
}

// What heads a profile's posts, as it was last drawn.
const keptPins = kept<mastodon.v1.Status[]>(50)
const keptTags = kept<mastodon.v1.FeaturedTag[]>(50)

// One profile's tabs are one page, and another profile is another: it starts
// from what is known of it rather than from what this one showed.
export default function Profile() {
  const { acct = '' } = useParams()
  return <ProfilePage key={acct} />
}

function ProfilePage() {
  const { acct = '', tagged } = useParams()
  const handle = acct.replace(/^@/, '')
  const token = getToken()
  const permissions = useRolePermissions() ?? 0
  const { pathname } = useLocation()
  const onLinkClick = useContentLinks()
  const view = profileView(pathname)
  const [filters, setFilters] = usePostFilters()
  const isMobile = useIsMobile()

  // Opened from a post or a list, it is mostly known already.
  const [known] = useState(() => knownAccount(handle))
  const [account, setAccount] = useState<mastodon.v1.Account | null>(known ?? null)
  const accountId = account?.id
  const [featuredTags, setFeaturedTags] = useState<mastodon.v1.FeaturedTag[] | null>(
    () => (known && keptTags.get(known.id)) ?? null,
  )
  // Its bio's mentions and hashtags open here (`localizeLinks`).
  const profileTranslation = useProfileTranslation(account, token)
  const translated = profileTranslation.shown
  const bio = translated?.content ?? account?.note ?? ''
  const note = useMemo(() => localizeLinks(bio), [bio])
  const [rel, setRel] = useState<mastodon.v1.Relationship | null>(
    () => (token && known && relationships.get(known.id)) || null,
  )
  useEffect(() => {
    if (rel) relationships.set(rel.id, rel)
  }, [rel])
  const [selfId, setSelfId] = useState<string | null>(() => (token ? getMeId() : null))
  // Whether the member's own bio and fields, as they wrote them, are in.
  const [sourceIn, setSourceIn] = useState(false)
  const [followRequests, setFollowRequests] = useState(0)
  const [sourceNote, setSourceNote] = useState('')
  const [sourceDisplayName, setSourceDisplayName] = useState('')
  const [sourceFields, setSourceFields] = useState<EditField[]>([])
  const [editingProfile, setEditingProfile] = useState(false)
  const takeSource = (me: mastodon.v1.AccountCredentials) => {
    setSourceNote(me.source?.note ?? '')
    setSourceDisplayName(me.displayName ?? '')
    setSourceFields((me.source?.fields ?? []).map((f) => ({ name: f.name, value: f.value })))
  }
  // The editor opens at once, on the profile as the page loaded with it. That may
  // have changed since, so it is asked for again, and what the member has not
  // touched by then takes the answer.
  const editProfile = () => {
    if (!token || editingProfile) return
    setEditingProfile(true)
    getCurrentAccount(token)
      .then((me) => {
        takeSource(me)
        setSourceIn(true)
      })
      // What the page loaded with.
      .catch(() => {})
  }
  const [error, setError] = useState<string | null>(null)
  const [relationshipBusy, setRelationshipBusy] = useState(false)
  // Only the follow button spins; the other relationship actions are in a menu.
  const [followBusy, setFollowBusy] = useState(false)
  const followSettling = usePendingFollow(rel, token, setRel, account?.locked)
  const followLabel = rel?.following
    ? t({ id: 'account.following', defaultMessage: 'Following' })
    : rel?.requested
      ? t({ id: 'eunha.profile.requested', defaultMessage: 'Requested' })
      : t({ id: 'account.follow', defaultMessage: 'Follow' })
  const followGlide = useWidthGlide<HTMLButtonElement>(
    `${followLabel}|${followBusy || followSettling}|${!!rel?.requested && !rel?.following}`,
  )
  const [confirmingBlock, setConfirmingBlock] = useState(false)
  const confirmUnfollow = useConfirmUnfollow()
  const removeFollower = useRemoveFollower()
  const [reporting, setReporting] = useState(false)
  const [noteDraft, setNoteDraft] = useState<string>()
  const { openCompose } = useComposeModal()
  const navigate = useNavigate()
  const { openInteraction } = useInteractionDialog()
  const pinsOf = accountId ? `${accountId} ${tagged ?? ''}` : null
  const [pinned, setPinned] = useState<mastodon.v1.Status[] | null>(() => (pinsOf && keptPins.get(pinsOf)) || null)
  const [showAllPinned, setShowAllPinned] = useKeptState(accountId ? `pins:${accountId}` : null, false)
  const [backfill, setBackfill] = useState<AsyncRefreshHeader | null>(null)
  const featured = useFeatured(account, token ?? undefined)
  const avatar = useAnimatedImage(account?.avatar, account?.avatarStatic)
  const [viewing, setViewing] = useState<ImageKind | null>(null)
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null)
  // The icon that stands for one not set, or that does not load, has nothing
  // more to show.
  const avatarOpens = hasCustomAvatar(account?.avatar) && account?.avatar !== failedAvatar
  const avatarButton = useRef<HTMLButtonElement>(null)
  const headerButton = useRef<HTMLButtonElement>(null)
  const headerSrc = useAnimatedHeader(account?.header, account?.headerStatic)
  // One that does not load is left out, as one that is not set is.
  const [failedHeader, setFailedHeader] = useState<string | null>(null)
  const headerShown = hasCustomHeader(account?.header) && account?.header !== failedHeader

  // Pins come back in one response (five at most for a local account, however
  // many a remote one features) and are ordered by when they were pinned, so
  // they are fetched apart from the timeline feed rather than paged with it.
  // `loadPinned` is also what a card calls after pinning, so the section above
  // it agrees with the menu that changed it.
  const latestPins = useRef(pinsOf)
  const loadPinned = useCallback(() => {
    if (!accountId || !pinsOf) return
    getPinnedStatuses(accountId, token ?? undefined, tagged)
      .then((found) => {
        keptPins.set(pinsOf, found)
        if (latestPins.current === pinsOf) setPinned(found)
      })
      .catch(() => {
        if (latestPins.current === pinsOf) setPinned((shown) => shown ?? [])
      })
  }, [accountId, pinsOf, token, tagged])

  useEffect(() => {
    if (!accountId) return
    getAccountFeaturedTags(accountId, token ?? undefined)
      .then((found) => {
        keptTags.set(accountId, found)
        setFeaturedTags(found)
      })
      .catch(() => setFeaturedTags((shown) => shown ?? []))
  }, [accountId, token])

  useEffect(() => {
    latestPins.current = pinsOf
    setPinned((pinsOf && keptPins.get(pinsOf)) || null)
    loadPinned()
  }, [loadPinned, pinsOf])

  // Mastodon's profile page carries `<meta name="robots" content="noindex,
  // noarchive">` for an account whose owner asked search engines to stay
  // away (`noindex`).
  useEffect(() => {
    if (!account?.noindex) return
    const meta = document.createElement('meta')
    meta.name = 'robots'
    meta.content = 'noindex, noarchive'
    document.head.appendChild(meta)
    return () => meta.remove()
  }, [account?.noindex])

  useEffect(() => {
    // An answer about the profile before this one is not shown in its place.
    let cancelled = false
    const askRelationship = (id: string) => {
      if (!token) return
      getRelationship(id, token)
        .then((r) => {
          if (!cancelled) setRel(r ?? null)
        })
        .catch(() => {})
    }
    // Only one's own profile needs more of one's account than its id.
    let asked = false
    const askMe = () => {
      if (!token || asked) return
      asked = true
      getCurrentAccount(token)
        .then((me) => {
          if (cancelled) return
          setSelfId(me.id)
          setFollowRequests(me.source?.followRequestsCount ?? 0)
          takeSource(me)
          setSourceIn(true)
        })
        .catch(() => {})
    }
    const meId = getMeId()
    if (!meId || known?.id === meId) askMe()
    if (known) askRelationship(known.id)
    lookupAccount(handle, token ?? undefined)
      .then((acc) => {
        if (cancelled) return
        knowAccount(acc)
        setAccount(acc)
        if (acc.id !== known?.id) askRelationship(acc.id)
        if (acc.id === meId) askMe()
      })
      .catch((e) => {
        if (cancelled) return
        if (e instanceof MastoHttpError && e.statusCode === 404) setAccount(null)
        setError(errorMessage(e))
      })
    return () => {
      cancelled = true
    }
  }, [handle, token, known])

  const toggleFollow = async () => {
    if (!account || !token || !rel || relationshipBusy) return
    const on = rel.following || rel.requested
    if (on && !(await confirmUnfollow({ acct: account.acct, requested: !rel.following }))) return
    setRelationshipBusy(true)
    setFollowBusy(true)
    try {
      // A pending request is undone as a follow is: `unfollow` withdraws it,
      // as upstream's `UnfollowService` does. Following again would only
      // send the request once more.
      setRel(await setFollow(account.id, token, !on))
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setRelationshipBusy(false)
      setFollowBusy(false)
    }
  }

  const toggleReblogs = async () => {
    if (!account || !token || !rel?.following || relationshipBusy) return
    setRelationshipBusy(true)
    try {
      const relationship = await setFollow(account.id, token, true, {
        reblogs: !rel.showingReblogs,
      })
      setRel(relationship)
      if (!relationship.showingReblogs) toast.success(mutedRepostsMessage(account.acct))
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setRelationshipBusy(false)
    }
  }

  const toggleMute = async () => {
    if (!account || !token || !rel || relationshipBusy) return
    const muting = !rel.muting
    setRelationshipBusy(true)
    try {
      const relationship = await setMute(account.id, token, muting)
      setRel(relationship)
      toast.success(
        muting
          ? mutedMessage(account.acct, relationship)
          : t({ id: 'eunha.profile.unmuted', defaultMessage: 'Unmuted @{acct}.' }, { acct: account.acct }),
      )
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setRelationshipBusy(false)
    }
  }

  const endTheirFollow = async () => {
    if (!account || !token || !rel?.followedBy || relationshipBusy) return
    setRelationshipBusy(true)
    try {
      if (await removeFollower(account, token)) setRel((now) => now && { ...now, followedBy: false })
    } finally {
      setRelationshipBusy(false)
    }
  }

  // Unlike a mute, a block is not just a view setting: the server severs any
  // follow in either direction and drops pending requests, and unblocking does
  // not put them back. So blocking asks first; unblocking does not need to.
  const toggleBlock = async () => {
    if (!account || !token || !rel || relationshipBusy) return
    const blocking = !rel.blocking
    setRelationshipBusy(true)
    try {
      setRel(await setBlock(account.id, token, blocking))
      toast.success(
        blocking
          ? t({ id: 'eunha.profile.blocked_they_cannot_follow_you_or', defaultMessage: 'Blocked @{acct}. They cannot follow you, and any follow between you is undone. They can still find your public posts signed out.' }, { acct: account.acct })
          : t({ id: 'eunha.profile.unblocked', defaultMessage: 'Unblocked @{acct}.' }, { acct: account.acct }),
      )
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setRelationshipBusy(false)
      setConfirmingBlock(false)
    }
  }

  const isSelf = account != null && account.id === selfId
  const familiar = useFamiliarFollowers(
    account && selfId && !isSelf && !account.suspended ? account.id : null,
    token,
  )
  useMentionedOnProfile(pathname, token && !isSelf && !rel?.blocking ? account : null)
  useEffect(() => {
    if (isSelf) fetchLater(profileEdit)
  }, [isSelf])
  // Only a member who approves followers has requests to answer. Anyone else
  // can still get one from a limited account, which `/follow-requests` lists.
  const approvesFollowers = isSelf && account.locked
  useFollowRequestCount(approvesFollowers ? token : null, setFollowRequests)
  const moderates = !!token && can(permissions, 'manage_users')
  // Keeping the account out of everyone's recommendations. Whether it already
  // is takes `manage_users` to read; a role without it is offered to hide it,
  // which does no harm twice.
  const recommends = !!token && can(permissions, 'manage_taxonomies')
  const [unrecommended, setUnrecommended] = useState<{ id: string; hidden: boolean }>()
  const recommendationChanges = useRecommendationChanges()
  const asksRecommended = moderates && recommends && !isSelf
  useEffect(() => {
    if (!token || !accountId || !asksRecommended) return
    let cancelled = false
    getAccountDetails(token, accountId)
      .then((d) => {
        if (!cancelled) setUnrecommended({ id: accountId, hidden: d.follow_recommendation_suppressed })
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [token, accountId, asksRecommended])
  const hiddenFromRecommendations = !!accountId &&
    (recommendationChanges.get(accountId) ?? (unrecommended?.id === accountId && unrecommended.hidden))
  // Recommending the account to everyone, ahead of others: an administrator's
  // `bootstrap_timeline_accounts`. One's own too.
  const promotion = usePromotion('accounts', recommends && !account?.suspended ? accountId : undefined, token)
  const promotes = promotion.promoted !== undefined
  const togglePromotion = async () => {
    if (!account) return
    // The server recommends nobody who asked not to be found.
    if (!promotion.promoted && !account.discoverable) {
      toast.error(t({ id: 'eunha.promotion.account_not_discoverable', defaultMessage: '@{acct} has chosen not to be recommended to others.' }, { acct: account.acct }))
      return
    }
    const now = await promotion.set(!promotion.promoted)
    if (!now) return
    toast.success(
      now.promoted
        ? t({ id: 'eunha.promotion.account_recommended', defaultMessage: '@{acct} is now recommended to everyone, ahead of other accounts.' }, { acct: account.acct })
        : t({ id: 'eunha.promotion.account_left_to_itself', defaultMessage: '@{acct} is no longer recommended ahead of other accounts.' }, { acct: account.acct }),
    )
  }
  // Limiting or suspending the account, on the administration's own form.
  const [acting, setActing] = useState<AdminAccount>()
  const [actingOpen, setActingOpen] = useState(false)
  const limited = !!(account as { limited?: boolean | null } | null | undefined)?.limited
  const act = async () => {
    if (!token || !account) return
    try {
      setActing(await getAccount(token, account.id))
      setActingOpen(true)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  // The profile as the action left it: marked limited, or gone.
  const afterAction = () => {
    lookupAccount(handle, token ?? undefined)
      .then((acc) => {
        knowAccount(acc)
        setAccount((current) => (current && current.id !== acc.id ? current : acc))
      })
      .catch(() => {})
  }
  const undoLimit = async () => {
    if (!token || !account) return
    try {
      await undoAccount(token, account.id, 'unsilence')
      toast.success(t({ id: 'eunha.admin.account_detail.limit_lifted', defaultMessage: 'Limit lifted.' }))
      afterAction()
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  // A remote account's own server has the full profile; eunha shows only
  // what has federated here.
  const remoteUrl = account?.acct.includes('@') ? account.url : null
  const signedInOther = !!token && !!rel && !isSelf
  const moderatesOther = signedInOther && (moderates || recommends)
  const actionsMenu = account && (signedInOther || remoteUrl || promotes) && (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size="sm"
            variant="outline"
            aria-label={t({ id: 'eunha.profile.more_actions_for', defaultMessage: 'More actions for @{acct}' }, { acct: account.acct })}
          >
            <MoreHorizontal />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-auto max-w-(--available-width)">
        {remoteUrl && (
          <DropdownMenuItem
            className="no-underline"
            render={
              <a
                href={remoteUrl}
                target="_blank"
                rel="noopener noreferrer"
              />
            }
          >
            <ExternalLink /> {t({ id: 'account.open_original_page', defaultMessage: 'Open original page' })}
          </DropdownMenuItem>
        )}
        {signedInOther && rel && (
          <>
            {rel.following && (
              <DropdownMenuItem
                onClick={toggleReblogs}
                disabled={relationshipBusy}
              >
                <Repeat2 /> {rel.showingReblogs ? t({ id: 'account.mute_boosts', defaultMessage: 'Mute reposts' }) : t({ id: 'account.unmute_boosts', defaultMessage: 'Unmute reposts' })}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => setNoteDraft(rel.note ?? '')}>
              <NotebookPen /> {rel.note ? t({ id: 'account.edit_note', defaultMessage: 'Edit personal note' }) : t({ id: 'account.add_note', defaultMessage: 'Add a personal note' })}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {rel.followedBy && (
              <DropdownMenuItem onClick={endTheirFollow} disabled={relationshipBusy}>
                <UserMinus /> {removeFollowerLabel()}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onClick={toggleMute}
              disabled={relationshipBusy}
            >
              <VolumeX /> {rel.muting ? t({ id: 'account.unmute_short', defaultMessage: 'Unmute' }) : t({ id: 'account.mute_short', defaultMessage: 'Mute' })}
            </DropdownMenuItem>
            <DropdownMenuItem
              variant={rel.blocking ? undefined : 'destructive'}
              onClick={() =>
                rel.blocking ? toggleBlock() : setConfirmingBlock(true)
              }
              disabled={relationshipBusy}
            >
              <Ban /> {rel.blocking ? t({ id: 'account.unblock_short', defaultMessage: 'Unblock' }) : t({ id: 'account.block_short', defaultMessage: 'Block' })}
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              onClick={() => setReporting(true)}
            >
              <Flag /> {t({ id: 'account.menu.report', defaultMessage: 'Report account' })}
            </DropdownMenuItem>
          </>
        )}
        {(moderatesOther || promotes) && (
          <>
            {(remoteUrl || signedInOther) && <DropdownMenuSeparator />}
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t({ id: 'navigation_bar.moderation', defaultMessage: 'Moderation' })}</DropdownMenuLabel>
              {moderatesOther && (
                <>
                  {moderates && limited && (
                    <DropdownMenuItem onClick={() => void undoLimit()}>
                      <ShieldUser /> {t({ id: 'mastodon.admin.accounts.undo_silenced', defaultMessage: 'Undo limit' })}
                    </DropdownMenuItem>
                  )}
                  {moderates && (
                    <DropdownMenuItem variant="destructive" onClick={() => void act()}>
                      <ShieldUser />{' '}
                      {limited
                        ? t({ id: 'eunha.profile.suspend', defaultMessage: 'Suspend…' })
                        : t({ id: 'eunha.profile.limit_or_suspend', defaultMessage: 'Limit or suspend…' })}
                    </DropdownMenuItem>
                  )}
                  {/* One recommended by name is recommended even when hidden. */}
                  {recommends && !promotion.promoted && (
                    <DropdownMenuItem
                      variant={hiddenFromRecommendations ? undefined : 'destructive'}
                      onClick={() => void setRecommended(account, token, hiddenFromRecommendations)}
                    >
                      {hiddenFromRecommendations ? <Eye /> : <EyeOff />}{' '}
                      {hiddenFromRecommendations
                        ? t({ id: 'eunha.recommendations.allow', defaultMessage: 'Allow in recommendations' })
                        : t({ id: 'eunha.recommendations.hide_for_everyone', defaultMessage: 'Hide from everyone’s recommendations' })}
                    </DropdownMenuItem>
                  )}
                </>
              )}
              {promotes && (
                <DropdownMenuItem disabled={promotion.busy} onClick={() => void togglePromotion()}>
                  <TrendingUp />{' '}
                  {promotion.promoted
                    ? t({ id: 'eunha.promotion.stop_recommending', defaultMessage: 'Stop recommending to everyone' })
                    : t({ id: 'eunha.promotion.recommend', defaultMessage: 'Recommend to everyone' })}
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )

  const onProfileSaved = (updated: mastodon.v1.AccountCredentials) => {
    setAccount((current) =>
      current
        ? {
            ...current,
            displayName: updated.displayName,
            note: updated.note,
            fields: updated.fields,
            emojis: updated.emojis,
            avatar: updated.avatar,
            avatarStatic: updated.avatarStatic,
            header: updated.header,
            headerStatic: updated.headerStatic,
          }
        : updated,
    )
    takeSource(updated)
    setEditingProfile(false)
    if (token) void loadMe(token, true)
  }

  // The profile's own address, spelled as the reader came by it.
  const base = `/@${handle}`
  const searchLabel = t({ id: 'eunha.profile.search_posts', defaultMessage: 'Search @{acct}’s posts' }, { acct: account?.acct ?? handle })
  const views = account ? offeredViews(account) : []
  const tabsMark = useRef<HTMLDivElement>(null)
  const floor = useCallback(() => tabsFloor(tabsMark.current), [])
  const switches = <PostSwitches filters={filters} onChange={setFilters} />
  // On a phone beside the tabs there is little room, in some languages none,
  // and the row has to be as tall for one tab as for another; so there the
  // switch begins the tab's own page.
  // A tab's page: the one on screen (`shown`), or one drawn beside it on its
  // way in, which is as its tab leads to it.
  const pane = (of: ProfileView, shown: boolean) => {
    if (!account) return null
    if (of === 'media') return <div className="pt-3"><MediaGrid account={account} token={token ?? undefined} /></div>
    if (of === 'featured') return <div className="pt-3"><FeaturedPane {...featured} isSelf={isSelf} /></div>
    // What a person says to others, with their own posts, as X has it. What
    // heads the profile, and what they repost, is in Posts.
    const replies = of === 'replies'
    return (
      <PostsPane
        account={account}
        handle={handle}
        token={token}
        replies={replies}
        boosts={!replies && filters.boosts}
        tagged={shown ? tagged : undefined}
        settled={familiar !== undefined}
        featuredTags={replies ? [] : featuredTags}
        pinned={replies ? [] : pinned}
        onPinChange={loadPinned}
        showAllPinned={showAllPinned}
        onShowAllPinned={() => setShowAllPinned(true)}
        backfill={backfill}
        onBackfill={setBackfill}
        switches={isMobile && !replies && switches}
      />
    )
  }

  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={account && !account.suspended ? <DisplayName account={account} /> : `@${handle}`} back="/"
        // In an app it is no tab, but a page of the drawer's.
        keepsBar={!!token && !hostDrawsNavigation() && getMeAccount()?.acct === handle}
      >
        {/* Search is a member's (`no-search-for-visitors`). */}
        {token && account && !account.suspended && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  // An anchor, which is announced as a link.
                  nativeButton={false}
                  render={<Link to={`${base}/search`} role="link" className="no-underline" />}
                  size="icon-sm"
                  variant="ghost"
                  aria-label={searchLabel}
                />
              }
            >
              <Search />
            </TooltipTrigger>
            <TooltipContent>{searchLabel}</TooltipContent>
          </Tooltip>
        )}
      </PageHeader>
      {editingProfile && sourceIn && token && account && (
        <Suspense fallback={null}>
          <ProfileEditModal
            token={token}
            account={account}
            initialDisplayName={sourceDisplayName}
            initialNote={sourceNote}
            initialFields={sourceFields}
            onCancel={() => setEditingProfile(false)}
            onSaved={onProfileSaved}
          />
        </Suspense>
      )}
      {error && (
        <PageBody>
          <p className="text-destructive text-sm">{error}</p>
        </PageBody>
      )}
      {/* A suspended (or deleted) account is still served, with every profile
          field blanked and `suspended: true` — show that rather than the empty
          shell of a profile it would otherwise render. */}
      {!account && !error && <ProfileSkeleton />}
      {account?.suspended && (
        <PageBody>
          <div className="rounded-lg border p-6 text-center">
            <h2 className="font-semibold">{t({ id: 'empty_column.account_suspended', defaultMessage: 'Account suspended' })}</h2>
            <p className="text-muted-foreground mt-1 text-sm wrap-anywhere">
              {t({ id: 'eunha.profile.no_longer_available', defaultMessage: 'The profile of @{acct} is no longer available.' }, { acct: account.acct })}
            </p>
            {moderates && (
              <Link
                to={`/admin/accounts/${account.id}`}
                className={cn(buttonVariants({ size: 'sm', variant: 'outline' }), 'mt-4 h-auto min-h-7 max-w-full shrink py-1 whitespace-normal wrap-anywhere no-underline')}
              >
                <ShieldUser /> {t({ id: 'status.admin_account', defaultMessage: 'Open moderation interface for @{name}' }, { name: account.acct })}
              </Link>
            )}
          </div>
        </PageBody>
      )}
      {account && !account.suspended && (
        <>
          {/* Mastodon's account header animates every emoji in it — the
              name's, the bio's, the fields' — while the pointer is over it. */}
          <AnimateEmoji>
          {headerShown && (
            <div className="frame-bleed relative">
              <button
                ref={headerButton}
                type="button"
                className="bg-muted block w-full cursor-zoom-in outline-none focus-visible:after:ring-ring focus-visible:after:absolute focus-visible:after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset"
                aria-label={t({ id: 'eunha.profile.view_header_image', defaultMessage: 'View header image' })}
                onClick={() => setViewing('header')}
              >
                <img
                  src={headerSrc}
                  alt=""
                  onError={() => setFailedHeader(account.header)}
                  // Its shape is known before the picture is, so that nothing
                  // under it moves as it loads. It opens whole.
                  className={cn(PROFILE_HEADER, 'w-full object-cover')}
                />
              </button>
              <ImageViewer
                images={[{
                  id: account.id,
                  url: account.header,
                  description: t({ id: 'eunha.profile.header_image_of', defaultMessage: 'Header image of @{acct}' }, { acct: account.acct }),
                }]}
                selected={viewing === 'header' ? 0 : null}
                onSelect={() => {}}
                onClose={() => setViewing(null)}
                returnFocus={headerButton}
              />
            </div>
          )}
          {/* The buttons share the avatar's row, centred on it, and the name and
              handle get the whole width under it, as on X and in Mastodon's
              apps. Beside the name, four buttons left a phone (or a pane of
              the advanced layout) a column a few letters wide for the handle;
              wrapped under it, they took a row of their own and left most of
              it empty. The avatar's row has room for them at every width. */}
          <div className="mt-4 flex items-center justify-between gap-4">
            <Avatar
              // A picture tapped to come here grows into it (`page-change.ts`).
              data-profile-picture
              className="size-16 shrink-0"
              {...avatar.hover}
              {...(avatarOpens && {
                render: (
                  <button
                    ref={avatarButton}
                    type="button"
                    className="focus-visible:ring-ring cursor-zoom-in outline-none focus-visible:ring-2"
                    aria-label={t({ id: 'eunha.profile.view_avatar_image', defaultMessage: 'View profile picture' })}
                    onClick={() => setViewing('avatar')}
                  />
                ),
              })}
            >
              <AvatarImage src={avatar.src} alt="" onFailed={() => setFailedAvatar(account.avatar)} />
              <AvatarFallback acct={account.acct} />
            </Avatar>
            {avatarOpens && (
              <ImageViewer
                images={[{
                  id: account.id,
                  url: account.avatar,
                  description: t({ id: 'eunha.profile.avatar_image_of', defaultMessage: 'Profile picture of @{acct}' }, { acct: account.acct }),
                }]}
                selected={viewing === 'avatar' ? 0 : null}
                onSelect={() => {}}
                onClose={() => setViewing(null)}
                returnFocus={avatarButton}
              />
            )}
            {(isSelf || !token || !!actionsMenu || signedInOther) && (
              <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                {isSelf && (
                  <>
                    <Button size="sm" variant="outline" onClick={editProfile}>
                      <Pencil /> {t({ id: 'account.edit_profile', defaultMessage: 'Edit profile' })}
                    </Button>
                    {/* An icon, so that it fits beside "Edit profile" on a
                        phone in every language. Shown only while requests
                        wait, and filled, so that it stands out. */}
                    {approvesFollowers && followRequests > 0 && (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              render={<Link to="/follow-requests" className="no-underline" />}
                              size="sm"
                              aria-label={t({ id: 'column.follow_requests', defaultMessage: 'Follow requests' })}
                            />
                          }
                        >
                          <UserPlus />
                        </TooltipTrigger>
                        <TooltipContent>{t({ id: 'column.follow_requests', defaultMessage: 'Follow requests' })}</TooltipContent>
                      </Tooltip>
                    )}
                  </>
                )}
                {!token && !isSelf && (
                  <>
                    <Button
                      size="sm"
                      onClick={() =>
                        openInteraction({
                          intent: 'follow',
                          name: account.displayName || account.username,
                          url: account.url,
                        })
                      }
                    >
                      {t({ id: 'account.follow', defaultMessage: 'Follow' })}
                    </Button>
                    {actionsMenu}
                  </>
                )}
                {!signedInOther && (token || isSelf) && actionsMenu}
                {signedInOther && rel && (
                  <>
                    <Button
                      ref={followGlide}
                      size="sm"
                      variant={rel.following || rel.requested ? 'outline' : 'default'}
                      onClick={toggleFollow}
                      disabled={relationshipBusy}
                      aria-busy={followBusy || followSettling}
                      title={rel.requested && !rel.following ? t({ id: 'eunha.profile.withdraw_follow_request', defaultMessage: 'Withdraw follow request' }) : undefined}
                    >
                      <FollowButtonIcon busy={followBusy || followSettling} requested={rel.requested && !rel.following} />
                      <FollowLabel text={followLabel} />
                      <FollowButtonSpinner busy={followBusy || followSettling} />
                    </Button>
                    {!rel.blocking && (
                      <>
                        <ProfileIconAction
                          label={t({ id: 'account.menu.mention', defaultMessage: 'Mention' })}
                          onClick={() => openCompose({ mention: account })}
                        >
                          <AtSign />
                        </ProfileIconAction>
                        <ProfileIconAction
                          label={t({ id: 'account.menu.message', defaultMessage: 'Message' })}
                          onClick={() => navigate(chatPath([account]), { state: { accounts: [account] } })}
                        >
                          <Mail />
                        </ProfileIconAction>
                      </>
                    )}
                    {actionsMenu}
                  </>
                )}
              </div>
            )}
          </div>
          <div className="mt-3 min-w-0">
            <div className="text-xl leading-tight font-bold">
              <DisplayName account={account} />
              {account.locked && (
                <Lock
                  role="img"
                  className="ml-1.5 inline size-4 align-baseline"
                  aria-label={t({ id: 'eunha.profile.approves_followers', defaultMessage: 'Approves who can follow them' })}
                />
              )}
            </div>
            <div className="text-muted-foreground flex items-center gap-0.5 text-sm">
              <HandleText acct={account.acct} />
              <CopyHandleButton acct={account.acct} />
              {moderates && <ModerateButton account={account} />}
              {/* As Mastodon and X show it, beside the handle. Neither side
                  follows across a block, so a block hides it. */}
              {signedInOther && rel?.followedBy && !rel.blocking && !rel.blockedBy && (
                <Badge variant="secondary" className="ml-1">
                  {t({ id: 'account.follows_you', defaultMessage: 'Follows you' })}
                </Badge>
              )}
            </div>
          </div>
          {signedInOther && rel?.muting && (
            <p className="text-muted-foreground mt-2 text-xs">
              {rel.mutingNotifications
                ? t({ id: 'eunha.mute.on_with_notifications', defaultMessage: 'Muted. Their posts and reposts are hidden from your timelines, and you get no notifications from them.' })
                : t({ id: 'eunha.mute.on', defaultMessage: 'Muted. Their posts and reposts are hidden from your timelines, but you still get notifications from them.' })}
            </p>
          )}
          {signedInOther && rel?.blocking && (
            <p className="text-muted-foreground mt-2 text-xs">
              {t({ id: 'eunha.profile.blocked_they_cannot_follow_you_or_2', defaultMessage: 'Blocked — they cannot follow you, and you will not see their posts. They can still find your public posts signed out.' })}
            </p>
          )}
          {signedInOther && rel?.blockedBy && !rel.blocking && (
            <p className="text-muted-foreground mt-2 text-xs">
              {t({ id: 'eunha.profile.this_account_has_blocked_you', defaultMessage: 'This account has blocked you.' })}
            </p>
          )}
          {token && rel && !isSelf && (
            <PrivateNote accountId={account.id} token={token} note={rel.note ?? ''}
              draft={noteDraft} onDraft={setNoteDraft} onSaved={setRel} />
          )}
          {account.note && (
            <EmojiHtml
              className={cn('rich-text mt-4 text-[15px] leading-relaxed [&_a]:font-medium [&_a]:text-primary [&_a]:underline [&_a]:decoration-primary [&_a]:decoration-2 [&_a]:underline-offset-2', koreanBreaks(note))}
              html={note}
              emojis={account.emojis}
              onClick={onLinkClick}
            />
          )}
          {profileTranslation.line('mt-1 text-sm')}
          {account.fields.length > 0 && (
            <dl className="mt-4 divide-y overflow-hidden rounded-lg border text-sm">
              {account.fields.map((field, index) => (
                <div
                  key={index}
                  className={cn(
                    'grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-4 px-4 py-2.5 sm:grid-cols-[9rem_minmax(0,1fr)]',
                    field.verifiedAt && 'bg-primary/10',
                  )}
                >
                  {/* A field's name is plain text, a remote account's as it
                      arrived: Mastodon escapes it, and so does React. */}
                  <dt className="text-muted-foreground min-w-0 wrap-anywhere">
                    <EmojiText text={translated?.fields[index]?.name ?? field.name} emojis={account.emojis} />
                  </dt>
                  <dd className="flex min-w-0 items-start gap-1">
                    <EmojiHtml
                      as="span"
                      className="[&_a]:text-primary min-w-0 wrap-anywhere [&_a]:underline"
                      html={localizeLinks(translated?.fields[index]?.value ?? field.value)}
                      emojis={account.emojis}
                      onClick={onLinkClick}
                    />
                    {field.verifiedAt && (
                      <CheckCircle2
                        className="text-primary mt-0.5 size-4 shrink-0"
                        aria-label={t({ id: 'eunha.profile.verified_on', defaultMessage: 'Verified {date}' }, { date: calendarDay(field.verifiedAt) })}
                      />
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          </AnimateEmoji>
          <div className="text-muted-foreground mt-4 flex flex-wrap gap-x-5 gap-y-1 text-sm">
            <span>
              <FormattedMessage
                id='account.statuses_counter'
                defaultMessage='{count, plural, one {{counter} post} other {{counter} posts}}'
                values={{ count: account.statusesCount, counter: <b className="text-foreground">{account.statusesCount}</b> }}
              />
            </span>
            <Link
              to={`/@${account.acct}/following`}
              className="no-underline hover:underline"
            >
              <FormattedMessage
                id='account.following_counter'
                defaultMessage='{count, plural, one {{counter} following} other {{counter} following}}'
                values={{ count: account.followingCount, counter: <b className="text-foreground">{account.followingCount}</b> }}
              />
            </Link>
            <Link
              to={`/@${account.acct}/followers`}
              className="no-underline hover:underline"
            >
              <FormattedMessage
                id='account.followers_counter'
                defaultMessage='{count, plural, one {{counter} follower} other {{counter} followers}}'
                values={{ count: account.followersCount, counter: <b className="text-foreground">{account.followersCount}</b> }}
              />
            </Link>
          </div>
          <FamiliarFollowers acct={account.acct} accounts={familiar} />
          {/* Mastodon shows it to visitors only: `!me && account.email_subscriptions`. */}
          {!token && offersEmailSubscriptions(account) && (
            <EmailSubscriptionForm
              accountId={account.id}
              name={account.displayName || account.username}
            />
          )}

          {/* Upstream sends a visitor of a hidden tab back to the profile. */}
          {!views.includes(view) && (
            <Navigate to={base} replace />
          )}
          <ProfileTabs
            account={account}
            base={base}
            mark={tabsMark}
            actions={view === 'posts' && !isMobile && switches}
          />
          {/* Keyed, so that a tab does not start from the last one's posts.
              The row on iPhone and iPad does so itself. */}
          <TimelinePager
            key={isIos() ? 'row' : view}
            paths={views.map((it) => (it === view ? pathname : viewPath(base, it)))}
            draw={(path) => pane(profileView(path), false)}
            floor={floor}
          >
            {pane(view, true)}
          </TimelinePager>
        </>
      )}
      {account && token && !isSelf && (
        <ReportDialog
          account={account}
          open={reporting}
          onOpenChange={setReporting}
          token={token}
        />
      )}
      {acting && token && (
        <AccountActionDialog
          account={acting}
          token={token}
          open={actingOpen}
          onOpenChange={setActingOpen}
          onDone={afterAction}
          initialType={acting.silenced ? 'suspend' : 'silence'}
        />
      )}
      <AlertDialog open={confirmingBlock} onOpenChange={setConfirmingBlock}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t({ id: 'eunha.profile.block_title', defaultMessage: 'Block @{acct}?' }, { acct: account?.acct })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t({ id: 'eunha.profile.they_will_not_be_able_to', defaultMessage: 'They will not be able to follow you, and you will not see their posts. Your posts are hidden from their account, but they can still find public ones signed out, in quotes or on other sites. Any follow between you is undone now, and unblocking later does not restore it.' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={relationshipBusy}>{t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={relationshipBusy}
              onClick={toggleBlock}
            >
              {relationshipBusy ? t({ id: 'eunha.common.blocking', defaultMessage: 'Blocking…' }) : t({ id: 'account.block_short', defaultMessage: 'Block' })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
