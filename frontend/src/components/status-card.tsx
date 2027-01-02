import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import {
  AtSign,
  Ban,
  Bell,
  BellOff,
  Bookmark,
  Heart,
  Link as LinkIcon,
  ExternalLink,
  EyeOff,
  Hash,
  Globe,
  Lock,
  LockOpen,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Flag,
  Quote,
  Repeat2,
  Share,
  MessageCircle,
  Trash2,
  UserX,
  VolumeX,
} from 'lucide-react'

import type { mastodon } from '../masto.ts'
import {
  getRelationships,
  getStatus,
  getStatusSource,
  setFollow,
  setMute,
  setBlock,
  translateStatus,
  setBookmark,
  setConversationMute,
  setFavourite,
  setPin,
  setReblog,
  updateStatus,
} from '../api.ts'
import { languageOf } from '../eunha-api.ts'
import { can, type ModerationActionType } from '../admin-api.ts'
import { getMeAccount, getMeId } from '../me.ts'
import { useReadingPreferences } from '../reading-preferences.ts'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { Card, CardContent } from '@/components/ui/card.tsx'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { Badge } from '@/components/ui/badge.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Textarea } from '@/components/ui/textarea.tsx'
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu.tsx'
import { hasThumbnail, MediaAttachments } from '@/components/media-attachments.tsx'
import { Poll } from '@/components/poll.tsx'
import { INTERACTIVE, QuotedStatus } from '@/components/quoted-post.tsx'
import { afterOverlay } from '@/hooks/use-back-dismiss.ts'
import { useGoBack } from '@/hooks/use-go-back.ts'
import { useLongPress } from '@/hooks/use-long-press.ts'
import { useOpenPage } from '@/hooks/use-open-page.ts'
import { exactTime, RelativeTime } from '@/components/relative-time.tsx'
import { AnimateEmoji, DisplayName, EmojiText } from '@/components/emoji.tsx'
import { PreviewCard } from '@/components/preview-card.tsx'
import { useComposeModal } from '@/components/compose-modal.tsx'
import { useInteractionDialog, type InteractionIntent } from '@/components/interaction-dialog.tsx'
import { DeletePostDialog } from '@/components/delete-post-dialog.tsx'
import { SuspendAccountDialog } from '@/components/suspend-account-dialog.tsx'
import { LimitAccountDialog } from '@/components/limit-account-dialog.tsx'
import { ModeratePostDialog } from '@/components/moderate-post-dialog.tsx'
import { discardChanges, useConfirm } from '@/components/confirm.tsx'
import { ReportDialog } from '@/components/report-dialog.tsx'
import { tapFeedback } from '@/lib/haptics.ts'
import { hasWords, stripQuoteFallback } from '@/lib/content.ts'
import { actedOn, currentPost } from '@/lib/acted.ts'
import { markDeleted, useIsDeleted } from '@/lib/deleted-posts.ts'
import { useAreRepostsHidden, useIsAccountHidden, useIsAccountSuspended } from '@/lib/hidden-accounts.ts'
import { useKeptState } from '@/lib/kept-state.ts'
import { knowPost } from '@/lib/known.ts'
import { koreanBreaks } from '@/lib/korean.ts'
import { mutedMessage, mutedRepostsMessage } from '@/lib/mute.ts'
import { useOpenedWarning } from '@/lib/opened-warnings.ts'
import { boostItemState, quoteItemState } from '@/lib/statuses.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { AccountLink } from '@/components/account-hover-card.tsx'
import { PostContent } from '@/components/post-content.tsx'
import { RollingCount } from '@/components/rolling-count.tsx'
import { useTurnedOn } from '@/lib/motion.ts'
import { ReactButton, ReactionBar } from '@/components/reactions.tsx'
import { usePostShortcuts } from '@/lib/post-shortcuts.ts'

import { useTagFollow } from '../hooks/use-tag-follow.ts'
import { currentLocale, t } from '@/i18n.tsx'
import { FormattedMessage } from 'react-intl'
import { isForeign, readerLanguage, TranslationLine, useTranslation, useTranslationLanguages } from '@/components/translation.tsx'
import { Handle } from '@/components/handle.tsx'

function TagFollowItem({ name, token }: { name: string; token: string }) {
  const { following, disabled, toggle } = useTagFollow(name, token)
  return (
    <DropdownMenuItem disabled={disabled} closeOnClick={false} onClick={toggle}>
      {following ? t({ id: 'account.unfollow', defaultMessage: 'Unfollow' }) : t({ id: 'account.follow', defaultMessage: 'Follow' })} #{name}
    </DropdownMenuItem>
  )
}

// Relationships the post menus have fetched, kept for a minute. A post menu
// opens only once it has them (`loadMenuRelationships`), so its rows are all
// there from the first frame and nothing moves; starting the fetch as the
// pointer reaches the button, and keeping answers, makes that wait short.
const RELATIONSHIP_TTL_MS = 60_000
const relationshipCache = new Map<string, { at: number; value: Promise<mastodon.v1.Relationship | undefined> }>()

function cachedRelationships(ids: string[], token: string) {
  const now = Date.now()
  const missing = ids.filter((id) => {
    const hit = relationshipCache.get(id)
    return !hit || now - hit.at > RELATIONSHIP_TTL_MS
  })
  if (missing.length) {
    const request = getRelationships(missing, token)
    for (const id of missing) {
      const value = request.then((list) => list.find((r) => r.id === id))
      value.catch(() => relationshipCache.delete(id))
      relationshipCache.set(id, { at: now, value })
    }
  }
  return Promise.all(ids.map((id) => relationshipCache.get(id)!.value))
}

const rememberRelationship = (relationship: mastodon.v1.Relationship) =>
  relationshipCache.set(relationship.id, { at: Date.now(), value: Promise.resolve(relationship) })

const menuRelationshipIds = (author: mastodon.v1.Account, booster: mastodon.v1.Account) => {
  const meId = getMeId()
  return [...new Set([author.id, booster.id])].filter((id) => id !== meId)
}

/** Starts the menu's relationship fetch before it opens. */
function prefetchRelationships(author: mastodon.v1.Account, booster: mastodon.v1.Account, token: string) {
  const ids = menuRelationshipIds(author, booster)
  if (ids.length) cachedRelationships(ids, token).catch(() => {})
}

// How long a menu waits for them before opening without their rows.
const MENU_WAIT_MS = 2_000

/** The relationships a post menu needs, or none if they do not come in time. */
async function loadMenuRelationships(
  author: mastodon.v1.Account,
  booster: mastodon.v1.Account,
  token: string,
): Promise<Record<string, mastodon.v1.Relationship>> {
  const ids = menuRelationshipIds(author, booster)
  if (!ids.length) return {}
  const timeout = new Promise<undefined>((resolve) => window.setTimeout(resolve, MENU_WAIT_MS))
  try {
    const list = await Promise.race([cachedRelationships(ids, token), timeout])
    return Object.fromEntries((list ?? []).filter((r) => !!r).map((r) => [r.id, r]))
  } catch {
    return {}
  }
}

/** Says that an account is muted, and whether its notifications are too, with
 *  the way back: its posts go at once, and the menu it was muted from goes with
 *  them. */
function toastMuted(account: mastodon.v1.Account, relationship: mastodon.v1.Relationship, token: string) {
  toast.success(mutedMessage(account.acct, relationship), {
    action: {
      label: t({ id: 'eunha.status_card.undo', defaultMessage: 'Undo' }),
      onClick: () => {
        setMute(account.id, token, false)
          .then((relationship) => {
            rememberRelationship(relationship)
            toast.success(t({ id: 'eunha.profile.unmuted', defaultMessage: 'Unmuted @{acct}.' }, { acct: account.acct }))
          })
          .catch((e: unknown) => toast.error(errorMessage(e)))
      },
    },
  })
}

// The author's and the booster's relationships, fetched when the menu opens:
// muting is offered for the post's author, and hiding boosts for the account
// whose boost put the post here (the author, when it is not a boost) if the
// reader follows it, as the profile's menu offers both. The rows name the
// account, as the two can differ, by its handle without the host.
function RelationshipItems({
  author,
  booster,
  token,
  loaded,
}: {
  author: mastodon.v1.Account
  booster: mastodon.v1.Account
  token: string
  loaded: Record<string, mastodon.v1.Relationship>
}) {
  const meId = getMeId()
  const [relationships, setRelationships] = useState(loaded)
  const [busy, setBusy] = useState(false)
  const authorRel = author.id !== meId ? relationships[author.id] : undefined
  const boosterRel = booster.id !== meId ? relationships[booster.id] : undefined
  const update = (relationship: mastodon.v1.Relationship) => {
    rememberRelationship(relationship)
    setRelationships((current) => ({ ...current, [relationship.id]: relationship }))
  }

  const toggleMute = async () => {
    if (!authorRel) return
    const muting = !authorRel.muting
    setBusy(true)
    try {
      const relationship = await setMute(author.id, token, muting)
      update(relationship)
      if (muting) toastMuted(author, relationship, token)
      else toast.success(t({ id: 'eunha.profile.unmuted', defaultMessage: 'Unmuted @{acct}.' }, { acct: author.acct }))
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const toggleReblogs = async () => {
    if (!boosterRel?.following) return
    setBusy(true)
    try {
      const relationship = await setFollow(booster.id, token, true, { reblogs: !boosterRel.showingReblogs })
      update(relationship)
      // The repost this menu belongs to may be gone with the rest.
      if (!relationship.showingReblogs) toast.success(mutedRepostsMessage(booster.acct))
    } catch {
      toast.error(t({ id: 'eunha.status_card.could_not_update_boost_preference', defaultMessage: 'Could not update repost preference' }))
    } finally {
      setBusy(false)
    }
  }
  // The separator comes with the rows, so a menu with neither has no
  // separator left hanging.
  if (!boosterRel?.following && !authorRel) return null
  return (
    <>
      <DropdownMenuSeparator />
      {boosterRel?.following && (
        <DropdownMenuItem disabled={busy} closeOnClick={false} onClick={toggleReblogs}>
          <Repeat2 />{' '}
          <span className="truncate">
            {boosterRel.showingReblogs
              ? t({ id: 'eunha.status_card.turn_off_reposts', defaultMessage: 'Turn off reposts for @{name}' }, { name: booster.username })
              : t({ id: 'eunha.status_card.turn_on_reposts', defaultMessage: 'Turn on reposts for @{name}' }, { name: booster.username })}
          </span>
        </DropdownMenuItem>
      )}
      {authorRel && (
        <DropdownMenuItem disabled={busy} onClick={toggleMute}>
          <VolumeX />{' '}
          <span className="truncate">
            {authorRel.muting
              ? t({ id: 'account.unmute', defaultMessage: 'Unmute @{name}' }, { name: author.username })
              : t({ id: 'account.mute', defaultMessage: 'Mute @{name}' }, { name: author.username })}
          </span>
        </DropdownMenuItem>
      )}
    </>
  )
}

// Who a post is for, as its card names it.
const VISIBILITY: Record<
  string,
  { Icon: typeof Globe; label: string }
> = {
  public: { Icon: Globe, get label() { return t({ id: 'privacy.public.short', defaultMessage: 'Public' }) } },
  unlisted: { Icon: LockOpen, get label() { return t({ id: 'privacy.unlisted.short', defaultMessage: 'Quiet public' }) } },
  private: { Icon: Lock, get label() { return t({ id: 'account.followers', defaultMessage: 'Followers' }) } },
  direct: { Icon: AtSign, get label() { return t({ id: 'eunha.status_card.direct_message', defaultMessage: 'Message' }) } },
}

// "6:24 PM · Dec 14, 2026", as X dates the post a page is about.
function postedAt(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const locale = currentLocale()
  return `${new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(date)} · ${new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(date)}`
}

// A public post has none, so that an icon says who a post is kept to.
function VisibilityIcon({ v }: { v: mastodon.v1.StatusVisibility }) {
  if (v === 'public') return null
  const { Icon, label } = VISIBILITY[v] ?? VISIBILITY.public
  return (
    <span title={label} className="inline-flex" aria-label={label}>
      <Icon className="size-3.5" />
    </span>
  )
}

/** Whether sharing opens the system's window: where there is one, and a
 *  finger rather than a mouse. */
const canShareNatively = () =>
  typeof navigator.share === 'function' && window.matchMedia('(pointer: coarse)').matches

function ActionButton({
  icon,
  count,
  active,
  activeClass,
  disabled,
  label,
  title,
  list,
  onClick,
}: {
  icon: ReactNode
  count?: number
  active?: boolean
  activeClass?: string
  disabled?: boolean
  label: string
  // A tooltip saying more than the label, where there is more to say.
  title?: string
  // Where the count leads: the accounts or replies behind it. With one, the
  // count is a link of its own beside the button instead of part of it, and a
  // finger held on the button opens them too, as the count is small to touch.
  // `show` shows them where they are on the page already.
  list?: { to: string; label: string; show?: (from: Element) => void }
  onClick: () => void
}) {
  const pops = useTurnedOn(active ?? false)
  const openPage = useOpenPage()
  const place = useRef<HTMLSpanElement>(null)
  const longPress = useLongPress(
    list && (() => (list.show && place.current ? list.show(place.current) : openPage(list.to))),
  )
  return (
    <span ref={place} className={ACTION_PLACE}>
      <Button
        variant="ghost"
        size="sm"
        aria-label={label}
        title={title}
        disabled={disabled}
        onClick={onClick}
        {...longPress}
        className={cn('text-muted-foreground gap-1.5', count && list && BESIDE_COUNT, active && activeClass)}
      >
        <PoppingIcon pops={pops}>{icon}</PoppingIcon>
        {count && !list ? <RollingCount value={count} className="text-xs" /> : null}
      </Button>
      {count && list ? (
        <CountLink to={list.to} label={list.label} show={list.show} value={count} className={cn(active && activeClass)} />
      ) : null}
    </span>
  )
}

// An action that is on is drawn filled, not only coloured, which is hard to
// tell from off at a glance. Boost's arrows have nothing to fill, so they are
// drawn heavier. Neither changes the icon's size.
const BOOSTED = '[stroke-width:2.75]'

// The buttons are as far from each other all along the row, which is as wide as
// the post, as on X: each has a place as wide as the others', its icon at the
// start and any count after it, and the last is only as wide as its icon, at the
// post's edge. So starring a post with no favourites yet, or one that goes from
// 9 to 10, moves none of the buttons after it. On a screen too narrow for that a
// place still holds its count, and the others give way.
const ACTION_ROW = '-mb-1 -mx-2.5 flex items-center *:flex-1 *:last:flex-none'
const ACTION_PLACE = 'flex items-center'

// A button with a `CountLink` after it is narrower, so that its background on
// hover ends before the number. The margin keeps its icon where it is without
// a count.
const BESIDE_COUNT = 'ml-1 px-1.5'

// Brings the replies under a post into view, where its thread marks them.
const showReplies = (from: Element) =>
  from.closest('.timeline-stack')?.querySelector('[data-replies]')?.scrollIntoView({ block: 'start' })

// A count beside its button, leading to who or what is behind it. Mastodon puts these
// in a line of their own on a post's page ("12 boosts 48 favorites") and the
// bare numbers on the buttons in feeds; here the number on the button is the
// link, the same in a feed and on the post's page, so a count is never shown
// twice.
function CountLink({
  to,
  label,
  show,
  value,
  className,
}: {
  to: string
  label: string
  show?: (from: Element) => void
  value: number
  className?: string
}) {
  return (
    <Link
      to={to}
      aria-label={label}
      onClick={show && ((event) => {
        // A new tab or window is still the browser's to open.
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        show(event.currentTarget)
      })}
      className={cn(
        // As tall as the buttons, so the row does not grow the moment a
        // post gets its first count.
        'text-muted-foreground flex h-7 items-center rounded-md pr-2 pl-0.5 text-xs no-underline underline-offset-2 hover:underline',
        className,
      )}
    >
      <RollingCount value={value} />
    </Link>
  )
}

// An action's icon, which swells once each time the action takes hold.
function PoppingIcon({ pops, children }: { pops: number; children: ReactNode }) {
  return pops ? (
    <span key={pops} className="motion-pop">
      {children}
    </span>
  ) : (
    children
  )
}

export function StatusCard({
  status: initial,
  token,
  boostedBy,
  detailed,
  onReply,
  onPinChange,
  pinned,
  filterContext,
  threadLine,
  inViewer,
  mediaThumbnail = false,
  startExpanded = false,
  onChange,
  onDeleted,
}: {
  status: mastodon.v1.Status
  token: string
  boostedBy?: mastodon.v1.Account
  // Where the card is shown, as a custom filter's `context` names it. The
  // server marks a post with every filter it matches (`filtered`) and leaves
  // acting on them to the client: those for this context hide the post,
  // fold it behind a warning, or blur its media. Without a context, none
  // apply.
  filterContext?: mastodon.v2.FilterContext
  // The focused post of a thread. Mastodon shows who boosted and favourited a
  // post only on this detailed view, not on every card in a timeline.
  detailed?: boolean
  onReply?: (status: mastodon.v1.Status) => void
  // Pinning changes a list this card does not own — the pinned section on the
  // author's profile — so the page that shows both is told to refetch it.
  onPinChange?: () => void
  // Shown in the pinned section of a profile, which marks the card with a
  // badge. Not `status.pinned`: the server sets that only on the reader's own
  // posts, and on their every card, timelines included.
  pinned?: boolean
  // The next post below this one replies to it, so a line runs down from
  // this avatar to the next one, as on X. `'gap'` is for a thread's left-out
  // middle drawn right under this card: the line stops 8px past this card's
  // content, where that row's dots take it on.
  threadLine?: boolean | 'gap'
  // Beside its own media in the image viewer (`ViewerPost`), so without it.
  inViewer?: boolean
  // Its media as a small square at its right edge, as in a notification,
  // which is about what was done to the post more than the post. `quoted`
  // leaves its own under its text and does so only to a post it quotes.
  mediaThumbnail?: boolean | 'quoted'
  // Its content warning was opened on the page under the viewer.
  startExpanded?: boolean
  // The post after something was done to it here, for another card of it.
  onChange?: (status: mastodon.v1.Status) => void
  // In place of leaving the page of a post deleted there.
  onDeleted?: () => void
}) {
  const [status, setStatus] = useState(() => currentPost(initial))
  // Something done to it here, which other copies of it are to know.
  const changed = (next: mastodon.v1.Status) => {
    actedOn(next)
    setStatus(next)
  }
  const [menuOpen, setMenuOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const { showStatsInFeed } = useReadingPreferences()
  // Mastodon's `withCounters`: a post in a feed shows its counts only while
  // `web.show_stats_in_feed` is on; the post's own page always does.
  const counted = detailed || showStatsInFeed
  const [expanded, setExpanded] = useOpenedWarning(
    status,
    // Folding the post under the viewer would close the viewer.
    inViewer ? { opened: startExpanded } : undefined,
  )
  // Shown by the reader's own press, which is when it is drawn in.
  const [revealed, setRevealed] = useState(false)
  const avatar = useAnimatedImage(status.account.avatar, status.account.avatarStatic)
  const deleted = useIsDeleted(status.id)
  const authorHidden = useIsAccountHidden(status.account.id, boostedBy?.id)
  const repostHidden = useAreRepostsHidden(boostedBy?.id)
  const authorSuspended = useIsAccountSuspended(status.account.id, boostedBy?.id)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const goBack = useGoBack('/')
  const [editing, setEditing] = useState(false)
  const [editText, setEditText] = useState('')
  const [editSpoiler, setEditSpoiler] = useState('')
  // What the edit started from.
  const [editFrom, setEditFrom] = useState({ text: '', spoiler: '' })
  const confirm = useConfirm()
  const [saving, setSaving] = useState(false)
  const [reporting, setReporting] = useState(false)
  const [confirmingBlock, setConfirmingBlock] = useState(false)
  const [blocking, setBlocking] = useState(false)
  const [limiting, setLimiting] = useState(false)
  const [suspending, setSuspending] = useState(false)
  const [moderating, setModerating] = useState<ModerationActionType>()
  const [boostOpen, setBoostOpen] = useState(false)
  const [showFiltered, setShowFiltered] = useKeptState(`filtered:${status.id}`, false)
  const translationLanguages = useTranslationLanguages(!!token)
  const openPage = useOpenPage()
  const { openCompose } = useComposeModal()
  const { openInteraction } = useInteractionDialog()

  const isOwn = !!token && getMeId() === status.account.id
  // The boost menu's Quote item is always there, disabled with the reason
  // when the post may not be quoted, as in Mastodon's `BoostOrQuoteMenu`.
  // Signed out, Mastodon opens its remote-interaction dialog from the menu,
  // which eunha's web client does not have
  // (`remote-interaction-helper-not-served`): the button is disabled instead,
  // as Favourite is.
  const quoteItem = quoteItemState(status, getMeId())
  // A post that came from another instance: `acct` carries the domain only for
  // remote accounts. `url` is then the post's page on that instance, which is
  // where its full context lives — offer it the way Mastodon's web client does.
  const remoteUrl = status.account.acct.includes('@') ? status.url : null
  const canReport = !!token && !isOwn
  // Deleting someone's post, or marking it sensitive, for the whole server.
  const canModerate = canReport && can(getMeAccount()?.permissions ?? 0, 'manage_reports')
  const managesUsers = canReport && can(getMeAccount()?.permissions ?? 0, 'manage_users')
  // Muting its author for the whole server.
  const canLimit = managesUsers && !(status.account as { limited?: boolean | null }).limited
  // Suspending its author, who has to be a member of this server.
  const canSuspend = managesUsers && !status.account.acct.includes('@')
  // The server marks only a post with something to hide.
  const canMarkSensitive = canModerate && !status.sensitive && (status.mediaAttachments.length > 0 || !!status.card)
  const booster = boostedBy ?? status.account
  // The post's own page on the instance it came from: `url` where it has one,
  // or its ActivityPub id.
  const originalLink = status.url ?? status.uri
  const copyOriginalLink = async () => {
    try {
      await navigator.clipboard.writeText(originalLink)
      toast.success(t({ id: 'copypaste.copied', defaultMessage: 'Copied' }))
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  // On a phone or tablet the system's share window, as X's app opens; with a
  // mouse, where that window is slow or missing, the link is copied at once.
  const sharesNatively = canShareNatively()
  const share = async () => {
    if (!sharesNatively) return copyOriginalLink()
    try {
      await navigator.share({ url: originalLink })
    } catch (e) {
      // Closed without choosing where to.
      if (e instanceof DOMException && e.name === 'AbortError') return
      await copyOriginalLink()
    }
  }

  const latest = useRef(status)
  useEffect(() => {
    latest.current = status
    if (status !== initial) onChange?.(status)
    // Only what is done here is told, not what the card is given.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status])
  useEffect(() => {
    // Its own change, come back from the page that `onChange` told.
    if (initial === latest.current) return
    setStatus(currentPost(initial))
  }, [initial])

  // Its page, and its author's, start from it.
  useEffect(() => knowPost(status), [status])

  // A post edited since it was translated is translated afresh.
  const { shown, busy: translating, toggle: toggleTranslation } = useTranslation(
    `${status.id} ${status.editedAt ?? ''}`,
    () => translateStatus(status.id, token!, readerLanguage()),
  )

  // Mastodon's web client offers a translation of a public or unlisted post
  // with text in it, when the server translates its language into the
  // reader's (`status_content.jsx`), going by its text before its tag. One
  // that is only a link has nothing to translate.
  const canTranslate =
    !!token &&
    (status.visibility === 'public' || status.visibility === 'unlisted') &&
    status.content.replace(/<[^>]*>/g, '').trim().length > 0 &&
    isForeign(translationLanguages, languageOf(status), status.content) &&
    (!!status.spoilerText || !!status.poll || hasWords(status.content))

  const spoilerText = shown?.spoiler_text || status.spoilerText
  const content = status.quote
    ? stripQuoteFallback(shown?.content ?? status.content)
    : (shown?.content ?? status.content)
  const pollTitles = shown?.poll?.options.map((o) => o.title)
  const mediaAttachments = shown
    ? status.mediaAttachments.map((m) => {
        const t = shown.media_attachments.find((a) => a.id === m.id)
        return t ? { ...m, description: t.description } : m
      })
    : status.mediaAttachments

  const startEdit = async () => {
    try {
      const src = await getStatusSource(status.id, token)
      setEditText(src.text)
      setEditSpoiler(src.spoilerText)
      setEditFrom({ text: src.text, spoiler: src.spoilerText })
      setEditing(true)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  // Cancelling an edit asks first when there is one to lose.
  const cancelEdit = async () => {
    const changed = editText !== editFrom.text || editSpoiler !== editFrom.spoiler
    if (changed && !(await confirm(discardChanges()))) return
    setEditing(false)
  }

  const saveEdit = async () => {
    if (saving) return
    setSaving(true)
    try {
      const updated = await updateStatus(
        status.id,
        {
          status: editText,
          spoilerText: editSpoiler,
          mediaIds: status.mediaAttachments.map((m) => m.id),
          sensitive: status.sensitive,
          keepPoll: true,
        },
        token,
      )
      changed(updated)
      setEditing(false)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  // The menu opens once its relationship rows are known, so none of them
  // arrives late and pushes the others down.
  const [menuRelationships, setMenuRelationships] = useState<Record<string, mastodon.v1.Relationship>>({})
  const [menuLoading, setMenuLoading] = useState(false)
  const menuRequest = useRef(0)
  const onMenuOpenChange = (open: boolean) => {
    const request = ++menuRequest.current
    if (!open || !token) {
      setMenuLoading(false)
      setMenuOpen(open)
      return
    }
    setMenuLoading(true)
    loadMenuRelationships(status.account, booster, token).then((loaded) => {
      if (request !== menuRequest.current) return
      setMenuRelationships(loaded)
      setMenuLoading(false)
      setMenuOpen(true)
    })
  }

  // A post from a public or hashtag stream has no quote policy for the
  // reader; opening the boost menu fetches it, as Mastodon's
  // `BoostOrQuoteMenu` does, so its Quote item can say what it should.
  const onBoostMenuOpenChange = (open: boolean) => {
    setBoostOpen(open)
    if (open && token && !status.quoteApproval) {
      getStatus(status.id, token).then(setStatus).catch(() => {})
    }
  }

  // Offered only on your own posts. The server also refuses to pin a boost,
  // which cannot arise here: the card is always handed the underlying status,
  // never the reblog wrapper. The cap of five is the server's to enforce, and
  // its 422 names the reason better than a guess here would.
  const togglePin = async () => {
    if (busy || !token) return
    const pinning = !status.pinned
    setBusy(true)
    try {
      changed(await setPin(status.id, token, pinning))
      toast.success(pinning ? t({ id: 'eunha.status_card.pinned_to_your_profile', defaultMessage: 'Pinned to your profile.' }) : t({ id: 'eunha.common.unpinned', defaultMessage: 'Unpinned.' }))
      onPinChange?.()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  // Offered where the conversation notifies the member: on their own posts and
  // on those that mention them, and on any other while it is muted.
  const canMuteConversation =
    isOwn || !!status.muted || status.mentions?.some((mention) => mention.id === getMeId())
  const toggleConversationMute = async () => {
    if (busy || !token) return
    const muting = !status.muted
    setBusy(true)
    try {
      changed(await setConversationMute(token, status.id, muting))
      toast.success(
        muting
          ? t({ id: 'eunha.status_card.conversation_muted', defaultMessage: 'Conversation muted. You will not be notified about it.' })
          : t({ id: 'eunha.status_card.conversation_unmuted', defaultMessage: 'Conversation unmuted.' }),
      )
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  // Boosting a status returns a reblog wrapper around the original; normalize
  // back to the underlying status so counts/flags stay on the displayed entity.
  const act = async (fn: () => Promise<mastodon.v1.Status>) => {
    if (busy || !token) return
    setBusy(true)
    try {
      const res = await fn()
      changed(res.reblog ?? res)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const name = status.account.displayName || status.account.username
  // A visitor is offered their own server to do it from, as Mastodon's
  // interaction dialog does.
  const interactRemotely = (intent: InteractionIntent) =>
    openInteraction({ intent, name, url: status.uri })
  const threadPath = `/@${status.account.acct}/${status.id}`
  // The accounts behind a count, which the count beside its button opens.
  const counter = (count: number) => count.toLocaleString(currentLocale())
  const repliesList = {
    to: threadPath,
    label: t({ id: 'eunha.status_card.replies_count', defaultMessage: '{count, plural, one {{counter} reply} other {{counter} replies}}' }, { count: status.repliesCount, counter: counter(status.repliesCount) }),
    // The post's own page, and the image viewer, have them under the post.
    show: detailed ? showReplies : undefined,
  }
  const reblogsList = {
    to: `${threadPath}/reblogs`,
    label: t({ id: 'status.reblogs_count', defaultMessage: '{count, plural, one {{counter} repost} other {{counter} reposts}}' }, { count: status.reblogsCount, counter: counter(status.reblogsCount) }),
  }
  const reblogsLongPress = useLongPress(() => openPage(reblogsList.to))
  const favouritesList = {
    to: `${threadPath}/favourites`,
    label: t({ id: 'eunha.status_card.favourites_count', defaultMessage: '{count, plural, one {{counter} like} other {{counter} likes}}' }, { count: status.favouritesCount, counter: counter(status.favouritesCount) }),
  }
  // Public and unlisted posts can be boosted, and your own followers-only
  // ones, to your followers again (Mastodon's `boostItemState`).
  const boostItem = boostItemState(status, token ? getMeId() : null)
  // Mastodon's `isMenuDisabled`: nothing in the menu can be chosen.
  const boostMenuDisabled = boostItem.disabled && quoteItem.disabled
  const boostPops = useTurnedOn(status.reblogged ?? false)
  const boostMenuLabel = boostMenuDisabled ? t({ id: 'status.all_disabled', defaultMessage: 'Reposts and quotes are disabled' }) : t({ id: 'status.reblog_or_quote', defaultMessage: 'Repost or quote' })

  // A page with somewhere to show the reply says what to do with it
  // (`onReply`). Anywhere else the post counts it; the composer's toast has
  // the way to it.
  const reply = () => {
    if (!token) interactRemotely('reply')
    else if (onReply) onReply(status)
    else
      openCompose({
        replyTo: status,
        onPosted: () => changed({ ...latest.current, repliesCount: latest.current.repliesCount + 1 }),
      })
  }
  const like = (token: string) => {
    if (!status.favourited) tapFeedback()
    return setFavourite(token, status.id, !status.favourited)
  }
  const favourite = () =>
    token
      ? void act(() => like(token))
      : interactRemotely('favourite')
  // The keyboard shortcuts' Mute and Block are the author's, as X's are; a
  // shortcut only mutes, as the menu's row would for an account not yet
  // muted, and blocking asks first, as the profile's Block does.
  const muteAuthor = async () => {
    if (!token || isOwn) return
    try {
      const relationship = await setMute(status.account.id, token, true)
      rememberRelationship(relationship)
      toastMuted(status.account, relationship, token)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  const blockAuthor = async () => {
    if (!token || isOwn || blocking) return
    setBlocking(true)
    try {
      rememberRelationship(await setBlock(status.account.id, token, true))
      toast.success(t({ id: 'eunha.profile.blocked_they_cannot_follow_you_or', defaultMessage: 'Blocked @{acct}. They cannot follow you, and any follow between you is undone. They can still find your public posts signed out.' }, { acct: status.account.acct }))
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBlocking(false)
      setConfirmingBlock(false)
    }
  }
  const postEl = useRef<HTMLDivElement | null>(null)
  const postRef = usePostShortcuts({
    like: favourite,
    reply,
    repost: () => {
      if (!token) interactRemotely('reblog')
      else if (!busy && !boostMenuDisabled) onBoostMenuOpenChange(true)
    },
    share: () => void copyOriginalLink(),
    bookmark: () => {
      if (token) void act(() => setBookmark(token, status.id, !status.bookmarked))
    },
    mute: () => void muteAuthor(),
    block: () => {
      if (token && !isOwn) setConfirmingBlock(true)
    },
    open: () => openPage(threadPath),
    media: () => postEl.current?.querySelector<HTMLElement>('[data-media-open]')?.click(),
  })
  // A tap or a click anywhere on a post that is not one of its controls opens
  // it, as on X; with Ctrl or Command, in a new tab, as a link would. Not the
  // post a thread is about, which is already open, nor one being edited.
  const opens = !detailed && !editing
  const openOnClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!opens || event.defaultPrevented || event.button !== 0 || event.shiftKey || event.altKey) return
    const target = event.target as HTMLElement
    // A portal's events bubble through React to here: a menu, dialog or the
    // image viewer opened from the post is not inside it on the page.
    if (!event.currentTarget.contains(target) || target.closest(INTERACTIVE)) return
    // Dragged over to select its text.
    if (window.getSelection()?.toString()) return
    if (event.metaKey || event.ctrlKey) window.open(threadPath, '_blank', 'noopener')
    else openPage(threadPath)
  }
  const setPostEl = (el: HTMLDivElement | null) => {
    postEl.current = el
    return postRef(el)
  }

  if (deleted || authorSuspended) return null
  // Muted or blocked a moment ago: gone from the timelines, not from their own
  // profile or a thread, where the server still answers with them.
  if (authorHidden && (filterContext === 'home' || filterContext === 'public')) return null
  if (repostHidden && filterContext === 'home') return null

  const filterMatches = filterContext
    ? (status.filtered ?? []).filter((r) => r.filter.context.includes(filterContext))
    : []
  // The focused post of a thread is shown whatever hides it elsewhere.
  if (!detailed && filterMatches.some((r) => r.filter.filterAction === 'hide')) return null
  const warnedBy = filterMatches.filter((r) => r.filter.filterAction === 'warn')
  if (warnedBy.length && !showFiltered) {
    return (
      <Card>
        <CardContent className="text-muted-foreground flex items-center justify-between gap-3 py-3 text-sm">
          <span>
            {t({ id: 'eunha.status_card.filtered', defaultMessage: 'Filtered: {filters}' }, { filters: warnedBy.map((r) => r.filter.title).join(', ') })}
          </span>
          <Button variant="outline" size="sm" onClick={() => setShowFiltered(true)}>
            {t({ id: 'eunha.content_warning.show', defaultMessage: 'Show anyway' })}
          </Button>
        </CardContent>
      </Card>
    )
  }
  const blurredBy = filterMatches
    .filter((r) => r.filter.filterAction === 'blur')
    .map((r) => r.filter.title)

  const mediaBeside = mediaThumbnail === true && !inViewer && hasThumbnail(mediaAttachments)
  const postText = (
    <>
      <PostContent
        key={status.id}
        id={status.id}
        whole={detailed}
        className={cn(
          'status-content rich-text [&_a]:font-medium [&_a]:text-primary [&_a]:underline',
          detailed ? 'text-base' : 'post-text',
        )}
        html={content}
        emojis={status.emojis} mentions={status.mentions} tags={status.tags}
      />
      {canTranslate && (
        <TranslationLine
          className={detailed ? 'text-sm' : 'text-xs'}
          shown={shown}
          language={languageOf(status)}
          busy={translating}
          onToggle={toggleTranslation}
          label={t({ id: 'eunha.status_card.translate_post', defaultMessage: 'Translate post' })}
        />
      )}
    </>
  )
  const postMedia = mediaAttachments.length > 0 && !inViewer && (
    <MediaAttachments
      attachments={mediaAttachments}
      sensitive={status.sensitive}
      filteredBy={blurredBy}
      thumbnail={mediaThumbnail === true}
      post={{
        status,
        onChange: setStatus,
        onDeleted: detailed ? goBack : undefined,
        expanded: true,
      }}
    />
  )

  return (
    <Card
      ref={setPostEl}
      data-post={status.id}
      tabIndex={-1}
      onClick={openOnClick}
      className={cn(
        'focus-visible:ring-ring gap-0 scroll-mt-16 rounded-none border-0 bg-transparent py-0 shadow-none ring-0 outline-none focus-visible:ring-2 focus-visible:ring-inset',
        opens && 'cursor-pointer',
      )}
    >
      <CardContent className="px-3 py-3 sm:px-4">
        {boostedBy && (
          // The icon sits over the avatar's column and the name over the
          // post's, so the note reads as part of the post below it.
          <p className="text-muted-foreground mb-1.5 flex items-center gap-3 text-xs">
            <span className="flex w-10 shrink-0 justify-end">
              <Repeat2 className="size-3.5" />
            </span>
            <span className="min-w-0">
              <FormattedMessage
                id='status.reblogged_by'
                defaultMessage='{name} reposted'
                values={{
                  name: (
                    <AccountLink
                      account={boostedBy}
                      className="text-muted-foreground font-medium no-underline hover:underline"
                    >
                      <DisplayName account={boostedBy} />
                    </AccountLink>
                  ),
                }}
              />
            </span>
          </p>
        )}
        {/* The avatar has a column of its own and everything else of the
            post is indented past it, as on X, so a thread's avatars line up
            and a line can join them. The focused post of a thread keeps only
            its names beside the avatar, and its text and the rest run the
            full width under them, as X draws the post a page is about. */}
        <div className={detailed ? 'grid grid-cols-[2.5rem_minmax(0,1fr)] gap-x-3' : 'flex gap-3'}>
          <div className="relative flex w-10 shrink-0 flex-col items-center">
            <AccountLink account={status.account} className="shrink-0" {...avatar.hover}>
              <Avatar size="lg">
                <AvatarImage src={avatar.src} alt="" />
                <AvatarFallback acct={status.account.acct} />
              </Avatar>
            </AccountLink>
            {threadLine && (
              // From 4px under this avatar to 4px above the next: this card's
              // bottom padding and the next one's top padding are 12px each.
              <span
                aria-hidden
                data-thread-line=""
                className={cn(
                  'bg-border absolute top-11 left-1/2 w-0.5 -translate-x-1/2',
                  threadLine === 'gap' ? '-bottom-2' : '-bottom-5',
                )}
              />
            )}
          </div>
          <div
            className={
              detailed
                ? 'contents [&>*]:mb-2 [&>*:last-child]:mb-0 [&>*:not(:first-child)]:col-span-2'
                : 'min-w-0 flex-1 space-y-1.5'
            }
          >
            <div className={cn('@container flex items-start gap-2 text-sm', detailed && 'min-h-10 items-center')}>
              {/* Name, handle and time read left to right, as on X, and the
                  pin badge and the menu sit apart at the right end. Name and
                  handle share a line where there is room for both and stack
                  where there is not: always in a pane in the advanced layout,
                  which is 24rem wide, and on a phone held upright, and
                  elsewhere under a handle or a name too long for one line.
                  The time follows the handle. The name is cut short where it
                  is wider than a line of its own; the handle never is, and
                  goes on to another line with the time after it. */}
              <div
                className={cn(
                  'flex min-w-0 flex-col leading-tight',
                  // The focused post stacks them always, as X does.
                  !detailed && '@[22rem]:flex-row @[22rem]:flex-wrap @[22rem]:items-baseline @[22rem]:gap-x-2 @[22rem]:leading-normal',
                )}
              >
                <AccountLink
                  account={status.account}
                  className="max-w-full truncate font-semibold no-underline hover:underline"
                >
                  <DisplayName account={status.account} />
                </AccountLink>
                <div className="text-muted-foreground max-w-full min-w-0">
                  <Handle acct={status.account.acct} />
                  {/* The focused post gives its time in full under it. */}
                  {!detailed && (
                    <span data-post-time="" className="ml-1 inline-flex items-center gap-1 text-xs whitespace-nowrap">
                      <span aria-hidden>·</span>
                      <VisibilityIcon v={status.visibility} />
                      <Link to={threadPath} className="text-muted-foreground no-underline hover:underline">
                        <RelativeTime value={status.createdAt} />
                      </Link>
                      {status.editedAt && (
                        // The marker has always been here; until now it was the end of
                        // the story rather than a way to read what changed.
                        <Link
                          to={`${threadPath}/history`}
                          title={t({ id: 'eunha.status_card.show_edit_history', defaultMessage: 'Show edit history' })}
                          className="text-muted-foreground no-underline hover:underline"
                        >
                          {t({ id: 'eunha.status_card.edited', defaultMessage: '(edited)' })}
                        </Link>
                      )}
                    </span>
                  )}
                </div>
              </div>
              <div className="text-muted-foreground ml-auto flex shrink-0 items-center gap-1 text-xs">
                {pinned && (
                  <Badge variant="secondary" data-pinned-badge="">
                    <Pin data-icon="inline-start" />
                    {t({ id: 'account.timeline.pinned', defaultMessage: 'Pinned' })}
                  </Badge>
                )}
                <DropdownMenu open={menuOpen} onOpenChange={onMenuOpenChange}>
                  <DropdownMenuTrigger
                    aria-label={t({ id: 'eunha.navigation_bar.more', defaultMessage: 'More' })}
                    onPointerEnter={token ? () => prefetchRelationships(status.account, booster, token) : undefined}
                    onPointerDown={token ? () => prefetchRelationships(status.account, booster, token) : undefined}
                    onFocus={token ? () => prefetchRelationships(status.account, booster, token) : undefined}
                    aria-busy={menuLoading || undefined}
                    className="hover:text-foreground ml-1"
                  >
                    <MoreHorizontal className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-auto max-w-(--available-width) whitespace-nowrap">
                    {/* In groups, each after a separator: your own post's edits,
                        the post's links, its hashtags, the people in it, and the
                        red rows last, as Mastodon's post menu puts them. */}
                    {isOwn && (
                      <>
                        <DropdownMenuItem onClick={startEdit}>
                          <Pencil /> {t({ id: 'status.edit', defaultMessage: 'Edit' })}
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={togglePin} disabled={busy}>
                          {status.pinned ? <PinOff /> : <Pin />}
                          {status.pinned ? t({ id: 'status.unpin', defaultMessage: 'Unpin from profile' }) : t({ id: 'eunha.status_card.pin_to_profile', defaultMessage: 'Pin to profile' })}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                      </>
                    )}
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
                    <DropdownMenuItem onClick={() => void copyOriginalLink()}>
                      <LinkIcon /> {t({ id: 'eunha.shortcuts.share', defaultMessage: 'Copy link' })}
                    </DropdownMenuItem>
                    {token && canMuteConversation && (
                      <DropdownMenuItem onClick={() => void toggleConversationMute()} disabled={busy}>
                        {status.muted ? <Bell /> : <BellOff />}
                        {status.muted
                          ? t({ id: 'status.unmute_conversation', defaultMessage: 'Unmute conversation' })
                          : t({ id: 'status.mute_conversation', defaultMessage: 'Mute conversation' })}
                      </DropdownMenuItem>
                    )}
                    {token && !!status.tags?.length && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuSub>
                          <DropdownMenuSubTrigger>
                            <Hash /> {t({ id: 'eunha.status_card.follow_hashtags', defaultMessage: 'Follow hashtags' })}
                          </DropdownMenuSubTrigger>
                          <DropdownMenuSubContent>
                            {status.tags.map(({ name }) => <TagFollowItem key={name} name={name} token={token} />)}
                          </DropdownMenuSubContent>
                        </DropdownMenuSub>
                      </>
                    )}
                    {menuOpen && token && (
                      <RelationshipItems
                        key={`${status.account.id}:${booster.id}`}
                        author={status.account}
                        booster={booster}
                        token={token}
                        loaded={menuRelationships}
                      />
                    )}
                    {(canReport || isOwn) && <DropdownMenuSeparator />}
                    {canReport && (
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => setReporting(true)}
                      >
                        <Flag /> {t({ id: 'eunha.status_card.report_post', defaultMessage: 'Report post' })}
                      </DropdownMenuItem>
                    )}
                    {canReport && !menuRelationships[status.account.id]?.blocking && (
                      <DropdownMenuItem variant="destructive" onClick={() => setConfirmingBlock(true)}>
                        <Ban /> <span className="truncate">{t({ id: 'account.block', defaultMessage: 'Block @{name}' }, { name: status.account.username })}</span>
                      </DropdownMenuItem>
                    )}
                    {(canModerate || canLimit || canSuspend) && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuGroup>
                          <DropdownMenuLabel>{t({ id: 'navigation_bar.moderation', defaultMessage: 'Moderation' })}</DropdownMenuLabel>
                          {canLimit && (
                            <DropdownMenuItem variant="destructive" onClick={() => setLimiting(true)}>
                              <VolumeX /> <span className="truncate">{t({ id: 'eunha.status_card.mute_for_everyone', defaultMessage: 'Mute @{name} for everyone' }, { name: status.account.username })}</span>
                            </DropdownMenuItem>
                          )}
                          {canMarkSensitive && (
                            <DropdownMenuItem onClick={() => setModerating('mark_as_sensitive')}>
                              <EyeOff /> {t({ id: 'eunha.moderate_post.mark', defaultMessage: 'Mark as sensitive for everyone' })}
                            </DropdownMenuItem>
                          )}
                          {canModerate && (
                            <DropdownMenuItem variant="destructive" onClick={() => setModerating('delete')}>
                              <Trash2 /> {t({ id: 'eunha.moderate_post.delete', defaultMessage: 'Delete as moderator' })}
                            </DropdownMenuItem>
                          )}
                          {canSuspend && (
                            <DropdownMenuItem variant="destructive" onClick={() => setSuspending(true)}>
                              <UserX /> <span className="truncate">{t({ id: 'eunha.status_card.suspend', defaultMessage: 'Suspend @{name}…' }, { name: status.account.username })}</span>
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuGroup>
                      </>
                    )}
                    {isOwn && (
                      <DropdownMenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
                        <Trash2 /> {t({ id: 'confirmations.delete.confirm', defaultMessage: 'Delete' })}
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
            {editing ? (
              <div className="space-y-2">
                <Input
                  value={editSpoiler}
                  onChange={(e) => setEditSpoiler(e.target.value)}
                  placeholder={t({ id: 'eunha.status_card.content_warning_optional', defaultMessage: 'Content warning (optional)' })}
                />
                <Textarea
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  rows={4}
                  className="resize-y"
                />
                <div className="flex gap-2">
                  <Button size="sm" disabled={saving || (!editText.trim() && status.mediaAttachments.length === 0)} onClick={saveEdit}>
                    {t({ id: 'lists.save', defaultMessage: 'Save' })}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={saving} onClick={() => void cancelEdit()}>
                    {t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}
                  </Button>
                </div>
              </div>
            ) : (
              <>
                {status.spoilerText && (
                  <AnimateEmoji className="post-text">
                    <span data-post-text="" className={koreanBreaks(spoilerText)}>
                      <EmojiText text={spoilerText} emojis={status.emojis} />
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setRevealed(!expanded)
                        setExpanded(!expanded)
                      }}
                      className="text-primary ml-2 text-xs font-medium underline"
                    >
                      {expanded ? t({ id: 'block_modal.show_less', defaultMessage: 'Show less' }) : t({ id: 'eunha.content_warning.show_more', defaultMessage: 'Show more' })}
                    </button>
                  </AnimateEmoji>
                )}
                {expanded && (
                  <div className={cn('space-y-1.5', revealed && 'motion-reveal')}>
                    {mediaBeside ? (
                      <div className="flex items-start gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">{postText}</div>
                        {postMedia}
                      </div>
                    ) : (
                      <>
                        {postText}
                        {postMedia}
                      </>
                    )}
                    {status.poll && (
                      <Poll
                        poll={status.poll}
                        token={token}
                        titles={pollTitles}
                        onVisitorVote={() => interactRemotely('vote')}
                      />
                    )}
                    {/* Mastodon's `StatusAttachments`: a post's card shows only
                        when it has no media and quotes nothing. */}
                    {mediaAttachments.length === 0 && !status.quote && status.card && (
                      <PreviewCard
                        key={`${status.id}-${status.editedAt}`}
                        card={status.card}
                        sensitive={status.sensitive}
                      />
                    )}
                    {status.quote && (
                      <QuotedStatus
                        quote={status.quote}
                        token={token}
                        filterContext={filterContext}
                        detailed={detailed}
                        mediaThumbnail={!!mediaThumbnail}
                      />
                    )}
                  </div>
                )}
              </>
            )}
            {detailed && (
              // Where X puts the moment a post was made on its own page: under
              // the post, in full, with a rule before the buttons.
              <p className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 border-b pb-3 text-sm">
                <Link to={threadPath} className="text-muted-foreground no-underline hover:underline">
                  <time dateTime={status.createdAt} title={exactTime(new Date(status.createdAt))}>
                    {postedAt(status.createdAt)}
                  </time>
                </Link>
                {status.visibility !== 'public' && (
                  <>
                    <span aria-hidden>·</span>
                    <VisibilityIcon v={status.visibility} />
                  </>
                )}
                {status.editedAt && (
                  <>
                    <span aria-hidden>·</span>
                    <Link
                      to={`${threadPath}/history`}
                      title={t({ id: 'eunha.status_card.show_edit_history', defaultMessage: 'Show edit history' })}
                      className="text-muted-foreground no-underline hover:underline"
                    >
                      {t({ id: 'eunha.status_card.edited', defaultMessage: '(edited)' })}
                    </Link>
                  </>
                )}
              </p>
            )}
            <div data-slot="post-actions" className={ACTION_ROW}>
              <ActionButton
                icon={<MessageCircle />}
                count={counted ? status.repliesCount : undefined}
                label={t({ id: 'status.reply', defaultMessage: 'Reply' })}
                list={repliesList}
                onClick={reply}
              />
              {!token ? (
                <ActionButton
                  icon={<Repeat2 className={cn(status.reblogged && BOOSTED)} />}
                  count={counted ? status.reblogsCount : undefined}
                  active={status.reblogged ?? false}
                  activeClass="text-primary"
                  label={t({ id: 'status.reblog', defaultMessage: 'Repost' })}
                  list={reblogsList}
                  onClick={() => interactRemotely('reblog')}
                />
              ) : (
                // Boosting asks first, and offers quoting beside it, as
                // Mastodon's `BoostButton` does, with its labels.
                <span className={ACTION_PLACE}>
                <DropdownMenu open={boostOpen} onOpenChange={onBoostMenuOpenChange}>
                  <DropdownMenuTrigger
                    disabled={busy || boostMenuDisabled}
                    render={
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={boostMenuLabel}
                        title={boostMenuLabel}
                        {...reblogsLongPress}
                        className={cn(
                          'text-muted-foreground gap-1.5',
                          counted && status.reblogsCount && BESIDE_COUNT,
                          status.reblogged && 'text-primary',
                        )}
                      />
                    }
                  >
                    <PoppingIcon pops={boostPops}>
                      <Repeat2 className={cn(status.reblogged && BOOSTED)} />
                    </PoppingIcon>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuItem
                      disabled={boostItem.disabled}
                      onClick={() => act(() => setReblog(token, status.id, !status.reblogged))}
                    >
                      {boostItem.disabled ? <Lock /> : <Repeat2 />}
                      <span className="flex flex-col">
                        {boostItem.title}
                        {boostItem.meta && (
                          <span className="text-muted-foreground text-xs">{boostItem.meta}</span>
                        )}
                      </span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={quoteItem.disabled}
                      onClick={() => openCompose({ quoteOf: status })}
                    >
                      <Quote />
                      <span className="flex flex-col">
                        {quoteItem.title}
                        {quoteItem.meta && (
                          <span className="text-muted-foreground text-xs">{quoteItem.meta}</span>
                        )}
                      </span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                {counted && status.reblogsCount ? (
                  <CountLink
                    to={reblogsList.to}
                    label={reblogsList.label}
                    value={status.reblogsCount}
                    className={cn(status.reblogged && 'text-primary')}
                  />
                ) : null}
                </span>
              )}
              <ActionButton
                icon={<Heart className={cn(status.favourited && 'fill-current')} />}
                count={counted ? status.favouritesCount : undefined}
                active={status.favourited ?? false}
                activeClass="text-red-500"
                disabled={busy}
                label={t({ id: 'eunha.status_card.favourite', defaultMessage: 'Like' })}
                list={favouritesList}
                onClick={() =>
                  token
                    ? act(() => like(token))
                    : interactRemotely('favourite')
                }
              />
              <span className={ACTION_PLACE}>
                <ReactButton
                  status={status}
                  token={token}
                  disabled={busy}
                  act={(fn) => void act(fn)}
                  onVisitor={() => interactRemotely('favourite')}
                />
              </span>
              <ActionButton
                icon={<Bookmark className={cn(status.bookmarked && 'fill-current')} />}
                active={status.bookmarked ?? false}
                activeClass="text-complement"
                disabled={busy || !token}
                label={t({ id: 'eunha.status.bookmark', defaultMessage: 'Bookmark' })}
                onClick={() => act(() => setBookmark(token, status.id, !status.bookmarked))}
              />
              {status.visibility !== 'direct' && (
                <ActionButton
                  icon={sharesNatively ? <Share /> : <LinkIcon />}
                  label={
                    sharesNatively
                      ? t({ id: 'eunha.install.ios.share', defaultMessage: 'Share' })
                      : t({ id: 'eunha.shortcuts.share', defaultMessage: 'Copy link' })
                  }
                  title={sharesNatively ? undefined : t({ id: 'eunha.shortcuts.share', defaultMessage: 'Copy link' })}
                  onClick={() => void share()}
                />
              )}
            </div>
            {/* Under the buttons, so reacting never moves them. The row's
                negative margin is made up so the chips clear the icons. */}
            <ReactionBar
              status={status}
              token={token}
              disabled={busy}
              act={(fn) => void act(fn)}
              onVisitor={() => interactRemotely('favourite')}
              className="mt-2"
            />
          </div>
        </div>
      </CardContent>
      {confirmingDelete && (
        <DeletePostDialog
          id={status.id}
          token={token}
          onClose={() => setConfirmingDelete(false)}
          // The page is about this post, so nothing is left to read on it.
          onDeleted={inViewer ? onDeleted : detailed ? () => afterOverlay(goBack) : undefined}
        />
      )}
      {limiting && <LimitAccountDialog account={status.account} token={token} onClose={() => setLimiting(false)} />}
      {suspending && (
        <SuspendAccountDialog
          account={status.account}
          token={token}
          onClose={() => setSuspending(false)}
          onDone={() => {
            if (inViewer) onDeleted?.()
            else if (detailed) afterOverlay(goBack)
          }}
        />
      )}
      {moderating && (
        <ModeratePostDialog
          status={status}
          action={moderating}
          token={token}
          onClose={() => setModerating(undefined)}
          onDone={() => {
            if (moderating === 'mark_as_sensitive') return changed({ ...status, sensitive: true })
            markDeleted(status.id)
            if (inViewer) onDeleted?.()
            else if (detailed) afterOverlay(goBack)
          }}
        />
      )}
      {confirmingBlock && (
        <AlertDialog open onOpenChange={setConfirmingBlock}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t({ id: 'eunha.profile.block_title', defaultMessage: 'Block @{acct}?' }, { acct: status.account.acct })}</AlertDialogTitle>
              <AlertDialogDescription>
                {t({ id: 'eunha.profile.they_will_not_be_able_to', defaultMessage: 'They will not be able to follow you, and you will not see their posts. Your posts are hidden from their account, but they can still find public ones signed out, in quotes or on other sites. Any follow between you is undone now, and unblocking later does not restore it.' })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={blocking}>{t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" disabled={blocking} onClick={() => void blockAuthor()}>
                {blocking ? t({ id: 'eunha.common.blocking', defaultMessage: 'Blocking…' }) : t({ id: 'account.block_short', defaultMessage: 'Block' })}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {canReport && (
        <ReportDialog
          account={status.account}
          status={status}
          open={reporting}
          onOpenChange={setReporting}
          token={token}
        />
      )}
    </Card>
  )
}
