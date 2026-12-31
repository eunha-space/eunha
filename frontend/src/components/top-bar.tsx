import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { isOverlayEntry, useBackDismiss } from '@/hooks/use-back-dismiss.ts'
import { useBackSwipe } from '@/hooks/use-back-swipe.ts'
import { useDrawerSwipe } from '@/hooks/use-drawer-swipe.ts'
import { startSignUp } from '@/lib/sign-up.ts'
import { isHomeTimeline, refreshPage } from '@/lib/refresh.ts'
import {
  AtSign,
  Bell,
  Check,
  ChevronDown,
  ChevronsUpDown,
  Bookmark,
  Clock,
  ExternalLink,
  CircleUser,
  Download,
  Compass,
  Globe,
  Hash,
  Heart,
  Home,
  Info,
  List,
  LogIn,
  LogOut,
  Mail,
  Menu,
  MessageSquarePlus,
  PenLine,
  Plus,
  Search,
  Settings,
  Shield,
  Ticket,
  UserPlus,
  Users,
} from 'lucide-react'

import { toast } from 'sonner'
import { defineMessages, FormattedMessage, useIntl } from 'react-intl'
import { directoryHasPeople, liveFeedAccessOfPage, sidebarLinks, signUpsEnabled, siteName, trendsEnabled } from '@/lib/server-meta.ts'
import { getCachedInstance, getInstance, getLoadedInstance, limitedFederation } from '../api.ts'
import { beginLogin, getSavedAccounts, getToken, logout, logoutAll, switchAccount } from '../auth.ts'
import { useIsMobile } from '@/hooks/use-mobile.ts'
import { hostDrawsNavigation, hostDrawsSidebar, hostManagesAccounts } from '@/lib/host.ts'
import { clearMe, getMeAccount, loadMe, ME_CHANGED, refreshOtherAccounts, type MeAccount } from '../me.ts'
import { Button, buttonVariants } from '@/components/ui/button.tsx'
import { Skeleton } from '@/components/ui/skeleton.tsx'
import { Avatar, AvatarBadge, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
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
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx'
import { ModeToggle } from '@/components/mode-toggle.tsx'
import { LanguageButton } from '@/components/language-menu.tsx'
import { useComposeModal } from '@/components/compose-modal.tsx'
import { useNewMessage } from '@/components/new-message.tsx'
import { useComposedAt } from '@/lib/shown-profile.ts'
import { useAvailableInvites } from '../hooks/use-available-invites.ts'
import { useUnreadConversations } from '../hooks/use-unread-conversations.ts'
import { useHasScheduled } from '../hooks/use-has-scheduled.ts'
import { useInvitesAdmit } from '../hooks/use-open-registrations.ts'
import { useUnreadNotifications } from '../hooks/use-unread-notifications.ts'
import { refreshOtherUnread, useHasOtherUnread, useOtherUnread } from '../hooks/use-other-unread.ts'
import { useSavedAccounts } from '../hooks/use-saved-accounts.ts'
import { useHostAccounts } from '../hooks/use-host-accounts.ts'
import { useLongPress } from '../hooks/use-long-press.ts'
import { useFeedShortcuts, type FeedShortcuts } from '../hooks/use-feed-shortcuts.ts'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  useSidebar,
} from '@/components/ui/sidebar.tsx'
import { cn } from '@/lib/utils.ts'
import { PullToRefresh } from '@/components/pull-to-refresh.tsx'
import { isLanguageRemount } from '@/lib/language-remount.ts'
import { installApp, leavingLink, setIosStepsOpener, useInstallKind, whenLeft } from '@/lib/install.ts'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx'
import { firstAdminSection } from '@/lib/admin-sections.ts'
import { PERMISSION } from '../admin-api.ts'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { DisplayName } from '@/components/emoji.tsx'
import { RightSidebar, useRightSidebar } from '@/components/right-sidebar.tsx'

// Roomier rows and a full-width pill for the current one, matching the weight
// 5.0 gives the rail now that it carries fewer things.
const navLink =
  'text-muted-foreground hover:text-foreground hover:bg-muted/60 flex w-full items-center gap-3 rounded-full px-3 py-2 text-[0.95rem] font-medium no-underline'
const activeNavLink = 'bg-muted text-foreground font-semibold'

// Where one of these means what a message of Mastodon's web client does, it
// carries Mastodon's id so Mastodon's translations reach it (see i18n.tsx).
const messages = defineMessages({
  home: { id: 'column.home', defaultMessage: 'Home' },
  notifications: { id: 'column.notifications', defaultMessage: 'Notifications' },
  messages: { id: 'tab_bar.messages', defaultMessage: 'Messages' },
  search: { id: 'navigation_bar.search', defaultMessage: 'Search' },
  explore: { id: 'tabs_bar.explore', defaultMessage: 'Explore' },
  // Not Mastodon's Federated, which means nothing to someone who has not read
  // about the fediverse; the local feed goes by the site's own name
  // (`siteName`, `plain-live-feed-names`).
  federated: { id: 'eunha.navigation.elsewhere', defaultMessage: 'Elsewhere' },
  feeds: { id: 'eunha.navigation.feeds', defaultMessage: 'Feeds' },
  lists: { id: 'column.lists', defaultMessage: 'Lists' },
  followedTags: { id: 'search_results.hashtags', defaultMessage: 'Hashtags' },
  saved: { id: 'eunha.saved.title', defaultMessage: 'Saved' },
  bookmarks: { id: 'column.bookmarks', defaultMessage: 'Bookmarks' },
  // X's word for Mastodon's Favourites (`words-from-x`).
  likes: { id: 'eunha.likes.title', defaultMessage: 'Likes' },
  scheduled: { id: 'eunha.scheduled.title', defaultMessage: 'Scheduled posts' },
  invitePeople: { id: 'mastodon.invites.title', defaultMessage: 'Invite people' },
  moderation: { id: 'navigation_bar.administration', defaultMessage: 'Administration' },
  about: { id: 'column.about', defaultMessage: 'About' },
  newPost: { id: 'tabs_bar.publish', defaultMessage: 'New post' },
  newMessage: { id: 'compose_form.message.title.new', defaultMessage: 'New message' },
  mentionAccount: { id: 'eunha.navigation.mention_account', defaultMessage: 'Mention @{acct}' },
  openMenu: { id: 'eunha.navigation.open_menu', defaultMessage: 'Open menu' },
  openMenuOtherUnread: {
    id: 'eunha.navigation.open_menu_other_unread',
    defaultMessage: 'Open menu, unread notifications on another account',
  },

  unread: { id: 'notifications.unread_with_count', defaultMessage: '{count} unread' },
  inviteCount: {
    id: 'eunha.navigation.invite_count',
    defaultMessage: '{count} available single-use invite links',
  },
  accountMenu: { id: 'eunha.account_menu.label', defaultMessage: 'Account menu' },
  accountMenuOtherUnread: {
    id: 'eunha.account_menu.label_other_unread',
    defaultMessage: 'Account menu, unread notifications on another account',
  },
  signOut: { id: 'eunha.drawer.sign_out', defaultMessage: 'Sign out' },
  addAccount: { id: 'eunha.account_menu.add_account', defaultMessage: 'Add account' },
  signInFailed: { id: 'eunha.account_menu.sign_in_failed', defaultMessage: 'Could not start sign-in' },
  profile: { id: 'eunha.account_menu.profile', defaultMessage: 'Profile' },
  settings: { id: 'tabs_bar.settings', defaultMessage: 'Settings' },
  signOutOf: { id: 'eunha.account_menu.sign_out_of', defaultMessage: 'Sign out @{acct}' },
  signOutAll: { id: 'eunha.account_menu.sign_out_all', defaultMessage: 'Sign out of all accounts' },
  signOutTitle: { id: 'eunha.sign_out.title', defaultMessage: 'Sign out @{acct}?' },
  signOutMessage: { id: 'eunha.sign_out.message', defaultMessage: 'You can sign in again at any time.' },
  signOutAllTitle: { id: 'eunha.sign_out_all.title', defaultMessage: 'Sign out of all accounts?' },
  signOutAllMessage: {
    id: 'eunha.sign_out_all.message',
    defaultMessage: 'All {count} accounts signed in on this browser will be signed out.',
  },
  cancel: { id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' },
  close: { id: 'lightbox.close', defaultMessage: 'Close' },
  installApp: { id: 'eunha.install.label', defaultMessage: 'Install app' },
  installStepsTitle: { id: 'eunha.install.ios.title', defaultMessage: 'Add to Home Screen' },
  installStepsMessage: {
    id: 'eunha.install.ios.message',
    defaultMessage: 'It opens full screen, as an app does, and can show notifications.',
  },
  installStepShare: {
    id: 'eunha.install.ios.step_share',
    defaultMessage: "Open your browser's {share} menu.",
  },
  installStepAdd: { id: 'eunha.install.ios.step_add', defaultMessage: "Choose {add}. If it isn't listed, scroll the list." },
  installStepConfirm: { id: 'eunha.install.ios.step_confirm', defaultMessage: 'Confirm with {add}.' },
  installShare: { id: 'eunha.install.ios.share', defaultMessage: 'Share' },
  installAddToHome: { id: 'eunha.install.ios.add_to_home', defaultMessage: 'Add to Home Screen' },
  installAdd: { id: 'eunha.install.ios.add', defaultMessage: 'Add' },
  switchAccount: { id: 'eunha.account_menu.switch_account', defaultMessage: 'Switch account' },
  switchTo: { id: 'eunha.account_menu.switch_to', defaultMessage: 'Switch to {name}' },
  switchToUnread: { id: 'eunha.account_menu.switch_to_unread', defaultMessage: 'Switch to {name}, {count} unread' },
  signIn: { id: 'sign_in_banner.sign_in', defaultMessage: 'Sign in' },
  createAccount: { id: 'sign_in_banner.create_account', defaultMessage: 'Create account' },
})

type IconType = React.ComponentType<{ className?: string; strokeWidth?: number }>
export type NavItem = {
  to: string
  end?: boolean
  icon: IconType
  label: string
  // Another name the command palette finds it by.
  alsoCalled?: string
  inviteCount?: number | null
  badge?: number
  // For a row that owns more than its own path — signed out, Local owns "/".
  matchAlso?: (pathname: string) => boolean
}

// The unread count, capped by the server. Past 99 the exact number stops
// meaning anything a badge can use.
function Badge({ count, className }: { count: number; className?: string }) {
  const intl = useIntl()
  if (count <= 0) return null
  return (
    <span
      className={cn('bg-primary text-primary-foreground ml-auto rounded-full px-1.5 py-0.5 text-xs leading-none font-medium', className)}
      aria-label={intl.formatMessage(messages.unread, { count })}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}

// The tab bar's count, pinned to its icon's corner. A ring of the bar's own
// ground keeps it apart from the icon it overlaps.
function TabBadge({ count }: { count: number }) {
  const intl = useIntl()
  if (count <= 0) return null
  return (
    <span
      className="bg-primary text-primary-foreground ring-background absolute -top-1.5 -right-2.5 min-w-4 rounded-full px-1 text-center text-[0.625rem] leading-4 font-semibold tabular-nums ring-2"
      aria-label={intl.formatMessage(messages.unread, { count })}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}

// On the avatar that opens the accounts, while another of them has unread
// notifications, as on X's phone app. A dot and not a number: on the picture
// of the account in use a number would read as that account's. The accounts
// carry the counts, once open. What the button is called says it in words.
// `className` rings it in the ground it stands on.
function OtherUnreadDot({ className }: { className?: string }) {
  return <AvatarBadge aria-hidden data-other-unread className={cn('-top-px -right-px bottom-auto', className)} />
}

function InviteCount({ count }: { count?: number | null }) {
  const intl = useIntl()
  return count ? <span className="bg-muted text-muted-foreground ml-auto rounded-md px-1.5 py-0.5 text-xs tabular-nums" aria-label={intl.formatMessage(messages.inviteCount, { count })}>{count}</span> : null
}

/**
 * Mastodon's `canViewFeed`, over a `*_live_feed_access` setting the instance
 * reports in `configuration.timelines_access`: `public` for anyone,
 * `authenticated` for the signed in, and otherwise for a role whose
 * permissions carry the `view_feeds` bit. Like Mastodon's client, it reads
 * that bit alone: `administrator`, which grants it on the server, does not
 * show the row by itself.
 */
function canViewFeed(
  signedIn: boolean,
  account: MeAccount | null,
  setting: string | undefined,
): boolean {
  switch (setting) {
    case 'public':
      return true
    case 'authenticated':
      return signedIn
    default:
      return ((account?.permissions ?? 0) & PERMISSION.view_feeds) === PERMISSION.view_feeds
  }
}

/**
 * Whether to offer the federated timeline: as `canViewFeed` says over
 * `remote_live_feed_access`, and never while the instance is in limited
 * federation mode, which keeps a closed community to itself; there the feed
 * holds little but the allow list's servers, and its row reads as an open
 * door (`federated-row-hidden-in-limited-federation`).
 */
function canViewFederated(signedIn: boolean, account: MeAccount | null): boolean {
  const { remote } = liveFeedAccess()
  return remote !== 'limited' && !limitedFederation() && canViewFeed(signedIn, account, remote)
}

/**
 * Which of the local and federated feeds this reader is offered, as the
 * navigation offers them, for the timelines' tabs.
 */
export function liveFeedsFor(token: string | null, account: MeAccount | null): { local: boolean; federated: boolean } {
  return {
    local: canViewFeed(!!token, account, liveFeedAccess().local),
    federated: canViewFederated(!!token, account),
  }
}

/**
 * Whether the local timeline is open to a member whatever their role, for
 * the places outside the rail that point to it.
 */
export function localFeedOpenToMembers(): boolean {
  return canViewFeed(true, null, liveFeedAccess().local)
}

/**
 * `local_live_feed_access` and `remote_live_feed_access`, from the instance
 * the top bar last loaded, or until it has from what the server wrote into the
 * page, which is newer than an instance kept from an earlier visit.
 */
function liveFeedAccess(): { local?: string; remote?: string } {
  const page = getLoadedInstance() ? undefined : liveFeedAccessOfPage()
  if (page) return page
  const configuration = getCachedInstance()?.configuration as
    | { timelinesAccess?: { liveFeeds?: { local?: string; remote?: string } } }
    | undefined
  return configuration?.timelinesAccess?.liveFeeds ?? {}
}

// The rail's rows, and those folded into the More menu, which the rail draws
// under them and above New post. Signed out there is no More menu.
type Nav = { rows: NavItem[]; server: NavItem[]; more: NavItem[]; manage: NavItem[] }

export function useNav(
  token: string | null,
  unread: number,
  unreadMessages: number,
  account: MeAccount | null,
  invites: { count: number | null; hasAvailable: boolean },
): Nav {
  const intl = useIntl()
  const t = intl.formatMessage
  const invitesAdmit = useInvitesAdmit()
  // Local and federated are offered as Mastodon offers its live feeds: to
  // whoever the server's `local_live_feed_access` and
  // `remote_live_feed_access` let read them. A visitor has a row for each. A
  // member has none: they are tabs over the timeline Home opens
  // (`TimelineTabs`), and the command palette lists them.
  const access = liveFeedAccess()
  const local = canViewFeed(!!token, account, access.local)
  const federated: NavItem[] = canViewFederated(!!token, account)
    ? [{ to: '/public', icon: Globe, label: t(messages.federated) }]
    : []
  // Explore while it has something: trends, as in Mastodon's rail, or the
  // directory's people, the only way there for a member whose window has no
  // right sidebar. Search is in its place while it has neither.
  const explorable = trendsEnabled() || directoryHasPeople(!!token)
  const explore: NavItem = explorable
    ? { to: '/explore', icon: Compass, label: t(messages.explore) }
    : { to: '/search', icon: Search, label: t(messages.search) }
  if (!token) {
    // Search is a member's: signed out, an empty Explore leaves its row out
    // rather than offering Search instead (`no-search-for-visitors`).
    return {
      rows: [
        // Signed out, "/" *is* the local timeline, so that row owns both paths.
        ...(local
          ? [{ to: '/local', icon: Users, label: siteName(), matchAlso: (p: string) => p === '/' }]
          : []),
        ...federated,
        ...(explorable ? [{ to: '/explore', icon: Compass, label: t(messages.explore) }] : []),
        { to: '/about', icon: Info, label: t(messages.about) },
      ],
      server: [],
      more: [],
      manage: [],
    }
  }
  // Moderation appears for a role that can open at least one of its pages —
  // Mastodon's web client shows its Moderation and Administration links on
  // the same kind of check. The row owns every `/admin` path.
  const moderation: NavItem[] =
    account?.permissions && firstAdminSection(account.permissions)
      ? [
          {
            to: '/admin',
            icon: Shield,
            label: t(messages.moderation),
            matchAlso: (p) => p.startsWith('/admin/'),
          },
        ]
      : []
  return {
    // Where you go most, in the order you go there: your timeline, finding
    // things, what is waiting for you, and what is yours.
    rows: [
      // Home owns the other timelines too: they are tabs beside its own.
      {
        to: '/',
        end: true,
        icon: Home,
        label: t(messages.home),
        matchAlso: isHomeTimeline,
      },
      explore,
      { to: '/notifications', icon: Bell, label: t(messages.notifications), badge: unread },
      { to: '/messages', icon: Mail, label: t(messages.messages), badge: unreadMessages },
      // Bookmarks and Likes are its tabs (`Saved`).
      {
        to: '/bookmarks',
        icon: Bookmark,
        label: t(messages.saved),
        alsoCalled: t(messages.bookmarks),
        matchAlso: (p) => p === '/favourites',
      },
      ...(account
        ? [{ to: `/@${account.acct}`, icon: CircleUser, label: t(messages.profile) }]
        : []),
    ],
    // The server's, not the member's: kept behind the account, in the rail's
    // account menu and the drawer's accounts, so the places stand alone.
    server: [
      { to: '/about', icon: Info, label: t(messages.about) },
      // Shown only while there are invites to give, with their count.
      // With open registrations an invite admits no one who could not sign
      // up anyway, and with the provider as the only way in it admits no
      // one at all, so the entry goes, for staff too.
      ...(invitesAdmit !== false && (invites.hasAvailable || moderation.length > 0) ? [{
        to: '/invites', icon: Ticket,
        label: t(messages.invitePeople), inviteCount: invites.count,
      }] : []),
      ...moderation,
    ],
    // Searching and the timelines that are tabs beside another: for the
    // command palette, with no row in the rail. Search has a box in the
    // right sidebar, and in Explore where that is not shown.
    more: [
      ...(explorable ? [{ to: '/search', icon: Search, label: t(messages.search) }] : []),
      ...(local ? [{ to: '/local', icon: Users, label: siteName() }] : []),
      ...federated,
      { to: '/favourites', icon: Heart, label: t(messages.likes) },
    ],
    // The pages that manage the feeds, which the command palette lists and
    // the navigation does not: Settings links them (`FEED_PAGES`).
    manage: [
      { to: '/lists', icon: List, label: t(messages.lists) },
      { to: '/followed_tags', icon: Hash, label: t(messages.followedTags) },
    ],
  }
}

// Clicking the row (or the timeline's tab) for the page already open reloads
// it in place.
export function useReclickRefresh(isOpen = (to: string, pathname: string) => pathname === to) {
  const location = useLocation()
  return (to: string) => (event: MouseEvent) => {
    if (!isOpen(to, location.pathname) || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
    event.preventDefault()
    refreshPage()
  }
}

// The navigation's rows: a member's Home is open on any of its timelines, and
// reloads that one. A visitor has a row for each, and none to "/".
const useRowRefresh = () =>
  useReclickRefresh((to, pathname) => pathname === to || (to === '/' && isHomeTimeline(pathname)))

const isCurrent = (item: NavItem, pathname: string) =>
  (item.end ? pathname === item.to : pathname === item.to || pathname.startsWith(`${item.to}/`)) ||
  !!item.matchAlso?.(pathname)

// The administrator's own links (`sidebar_links`), each leaving the site in
// a new tab, and marked as going elsewhere.
function SiteLinks({ className }: { className: string }) {
  const links = sidebarLinks()
  if (links.length === 0) return null
  return (
    <>
      {links.map((link) => (
        <a key={link.url + link.label} {...leavingLink(link.url)} className={className}>
          <ExternalLink className="size-5" aria-hidden />
          <span className="min-w-0 truncate">{link.label}</span>
        </a>
      ))}
    </>
  )
}

// What a phone's button to write is on this page: a new message on Messages, a
// post that mentions them on someone else's profile, and a new post anywhere
// else. An app's own button is the same (`eunha:compose`, lib/host.ts).
function useComposeButton() {
  const { openCompose } = useComposeModal()
  const openNewMessage = useNewMessage()
  const t = useIntl().formatMessage
  const { composes, mention } = useComposedAt(useLocation().pathname)
  if (composes === 'message') {
    return { Icon: MessageSquarePlus, label: t(messages.newMessage), start: () => openNewMessage() }
  }
  if (mention) {
    return {
      Icon: AtSign,
      // Whom, which also tells it from the profile's own Mention.
      label: t(messages.mentionAccount, { acct: mention.acct }),
      start: () => openCompose({ mention }),
    }
  }
  return { Icon: PenLine, label: t(messages.newPost), start: () => openCompose() }
}

// The sidebar's New post, the same on every page, and under it Scheduled posts
// while any are waiting.
function ComposeActions({ token, onNavigate }: { token: string; onNavigate?: () => void }) {
  const { openCompose } = useComposeModal()
  const hasScheduled = useHasScheduled(token)
  return (
    <div className="flex flex-col gap-2">
      <Button
        size="lg"
        className="w-full rounded-full"
        onClick={() => {
          onNavigate?.()
          openCompose()
        }}
      >
        <PenLine /> <FormattedMessage {...messages.newPost} />
      </Button>
      {hasScheduled && (
        <Link
          to="/scheduled"
          onClick={onNavigate}
          className={cn(buttonVariants({ variant: 'outline', size: 'lg' }), 'w-full rounded-full no-underline')}
        >
          <Clock /> <FormattedMessage {...messages.scheduled} />
        </Link>
      )}
    </div>
  )
}

// The server's name leads, not the software's: the instance title and icon
// stand alone here, with no line naming the software under them.
function ServerMark({
  title,
  icon,
  onNavigate,
}: {
  title: string
  icon?: string | null
  onNavigate?: () => void
}) {
  return (
    <Link
      to="/"
      onClick={onNavigate}
      className="flex items-center gap-2.5 px-2 no-underline"
    >
      {/* The name is in the page; the icon has its room until it is known. */}
      {icon === undefined ? (
        <Skeleton aria-hidden className="size-9 shrink-0 rounded-lg" />
      ) : icon && (
        <img src={icon} alt="" className="size-9 shrink-0 rounded-lg object-cover" />
      )}
      <span className="min-w-0 truncate text-lg font-semibold">{title}</span>
    </Link>
  )
}

// Signing out asks first: of this account, or, while there is more than one,
// of every account in this browser. Whatever offers it (the rail's menu, the
// drawer) asks through `requestSignOut`, and the one `SignOutConfirm` that
// `TopBar` mounts asks the question, outside any menu or drawer, which have
// closed by then.
type SignOutKind = 'one' | 'all'
let askSignOut: ((kind: SignOutKind) => void) | null = null

function requestSignOut(kind: SignOutKind) {
  askSignOut?.(kind)
}

// Install app in the account menu, where this browser can install it.
function InstallMenuItem() {
  const t = useIntl().formatMessage
  const kind = useInstallKind()
  if (!kind) return null
  return (
    <DropdownMenuItem onClick={() => void installApp()}>
      <Download />
      {t(messages.installApp)}
    </DropdownMenuItem>
  )
}

// On iPhone and iPad, where a page cannot start an install, Install app
// explains the Share menu's Add to Home Screen instead. Safari moves its
// Share button between releases, so the steps name no place for it.
function InstallSteps() {
  const t = useIntl().formatMessage
  const [open, setOpen] = useState(false)
  useEffect(() => {
    setIosStepsOpener(() => setOpen(true))
    return () => setIosStepsOpener(null)
  }, [])
  const chip = (label: string) => (
    <span className="bg-muted rounded-md px-1.5 py-0.5 font-semibold whitespace-nowrap">{label}</span>
  )
  const steps = [
    t(messages.installStepShare, { share: chip(t(messages.installShare)) }),
    t(messages.installStepAdd, { add: chip(t(messages.installAddToHome)) }),
    t(messages.installStepConfirm, { add: chip(t(messages.installAdd)) }),
  ]
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="install-steps" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t(messages.installStepsTitle)}</DialogTitle>
          <DialogDescription>{t(messages.installStepsMessage)}</DialogDescription>
        </DialogHeader>
        <ol className="flex flex-col gap-3 text-sm leading-relaxed">
          {steps.map((step, index) => (
            <li key={index} className="flex items-start gap-3">
              <span className="bg-muted flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold">
                {index + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            {t(messages.close)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function SignOutConfirm({ account }: { account: MeAccount | null }) {
  const intl = useIntl()
  const t = intl.formatMessage
  const [kind, setKind] = useState<SignOutKind | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    askSignOut = setKind
    return () => {
      if (askSignOut === setKind) askSignOut = null
    }
  }, [])
  const count = getSavedAccounts().length
  return (
    <AlertDialog open={kind !== null} onOpenChange={(open) => !open && !busy && setKind(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {kind === 'all'
              ? t(messages.signOutAllTitle)
              : t(messages.signOutTitle, { acct: account?.acct ?? '' })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {kind === 'all' ? t(messages.signOutAllMessage, { count }) : t(messages.signOutMessage)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t(messages.cancel)}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              if (kind === 'all') await logoutAll()
              else await logout()
              clearMe()
              location.assign('/')
            }}
          >
            {kind === 'all' ? t(messages.signOutAll) : t(messages.signOut)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

type LabelledAccount = Pick<MeAccount, 'acct' | 'displayName' | 'avatar' | 'avatarStatic' | 'emojis'>

/** An account to switch to. */
type OtherAccount = { id: string; account: LabelledAccount; detail?: string; unread: number; choose: () => void }

/**
 * The accounts besides the one in use: an app's own, which it switches to
 * itself, or those saved in this browser.
 */
function useOtherAccounts(current: string | undefined): OtherAccount[] {
  const unread = useOtherUnread()
  const saved = useSavedAccounts()
  const host = useHostAccounts()
  if (hostManagesAccounts()) {
    return host.map(({ id, name, detail, avatar, unread }) => ({
      id,
      account: { acct: name, displayName: name, avatar: avatar ?? '' },
      detail,
      unread: unread ?? 0,
      choose: () => window.eunhaHost?.onSwitchAccount?.(id),
    }))
  }
  return saved
    .filter(({ account }) => account.id !== current)
    .map(({ account }) => ({
      id: account.id, account, unread: unread.get(account.id) ?? 0, choose: () => switchAccount(account.id),
    }))
}

/** Whether another account has something unread: this browser's, or an app's. */
function useOthersUnread(): boolean {
  const saved = useHasOtherUnread()
  const host = useHostAccounts()
  return hostManagesAccounts() ? host.some(({ unread }) => !!unread) : saved
}

/** Adding one is the browser's, or the app's where it says how. */
const canAddAccount = () => !hostManagesAccounts() || !!window.eunhaHost?.onAddAccount
function addAccount(failed: () => void) {
  if (hostManagesAccounts()) window.eunhaHost?.onAddAccount?.()
  else beginLogin(true).catch(failed)
}

// One account as the menus list them: avatar, name, and `@username` on a line
// of its own, which wraps rather than being cut: it is what tells two accounts
// of one name apart. Every account there is of this server, so the domain is
// left off.
function AccountLabel({ account, size, detail }: { account: LabelledAccount; size: string; detail?: string }) {
  return (
    <>
      <Avatar className={size} aria-hidden>
        <AvatarImage src={account.avatarStatic ?? account.avatar} alt="" />
        <AvatarFallback acct={account.acct} />
      </Avatar>
      <span className="min-w-0 flex-1 leading-tight">
        <DisplayName
          account={{ displayName: account.displayName, username: account.acct, emojis: account.emojis }}
          className="block truncate font-semibold"
        />{' '}
        <span className="text-muted-foreground block text-[0.8125rem] whitespace-normal wrap-anywhere">{detail ?? `@${account.acct}`}</span>
      </span>
    </>
  )
}

// The account in use, at the head of the accounts and ticked. It is not a
// button: the menu is already about it, and its profile is a row of its own.
function CurrentAccount({ account, className }: { account: MeAccount; className?: string }) {
  return (
    <div className={cn('current-account flex items-center gap-2.5', className)} aria-current="true">
      <AccountLabel account={account} size="size-7" />
      <Check className="text-primary size-4.5 shrink-0" strokeWidth={2.5} aria-hidden />
    </div>
  )
}

// Whenever the accounts are opened: what each has unread, and its name and
// picture as they are now.
function refreshSwitcher() {
  refreshOtherUnread()
  refreshOtherAccounts()
}

// The other accounts saved in this browser, to switch to, under the one in
// use.
function OtherAccounts({ current }: { current: string }) {
  const intl = useIntl()
  const others = useOtherAccounts(current)
  if (others.length === 0) return null
  return (
    <DropdownMenuGroup aria-label={intl.formatMessage(messages.switchAccount)}>
      {others.map(({ id, account, detail, unread, choose }) => (
        <DropdownMenuItem key={id} onClick={choose}>
          <AccountLabel account={account} detail={detail} size="size-7" />
          {/* Its colour held: a row under the pointer recolours all its text. */}
          <Badge count={unread} className="text-primary-foreground! shrink-0" />
        </DropdownMenuItem>
      ))}
    </DropdownMenuGroup>
  )
}

// The account menu that the rail's card opens. The accounts lead, the one in
// use ticked, as the drawer's accounts do; then settings and the server's own
// pages, which stand here rather than as rows of the rail; signing out last.
// Signing out is not in red: it asks before it does anything.
// The profile is a row of the rail, so it is not repeated here.
function AccountMenuItems({
  account,
  server,
  onNavigate,
}: {
  account: MeAccount
  server: NavItem[]
  onNavigate?: () => void
}) {
  const intl = useIntl()
  const { pathname } = useLocation()
  return (
    <>
      <CurrentAccount account={account} className="px-2 py-1.5 text-sm" />
      <OtherAccounts current={account.id} />
      {canAddAccount() && (
        <DropdownMenuItem onClick={() => addAccount(() => toast.error(intl.formatMessage(messages.signInFailed)))}>
          <Plus /> <FormattedMessage {...messages.addAccount} />
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem render={<Link to="/settings" onClick={onNavigate} />}>
        <Settings /> <FormattedMessage {...messages.settings} />
      </DropdownMenuItem>
      {/* The theme and the language are not here: they stand above the
          card that opens this menu, signed in or not (`Preferences`). */}
      <InstallMenuItem />
      {server.map((item) => (
        <DropdownMenuItem
          key={item.to}
          data-current={isCurrent(item, pathname) || undefined}
          className="data-current:font-semibold"
          render={<Link to={item.to} onClick={onNavigate} />}
        >
          <item.icon /> {item.label}
          <InviteCount count={item.inviteCount} />
        </DropdownMenuItem>
      ))}
      {!hostManagesAccounts() && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => requestSignOut('one')}>
            <LogOut />
            <span className="truncate">
              <FormattedMessage {...messages.signOutOf} values={{ acct: account.acct }} />
            </span>
          </DropdownMenuItem>
        </>
      )}
      {!hostManagesAccounts() && getSavedAccounts().length > 1 && (
        <DropdownMenuItem onClick={() => requestSignOut('all')}>
          <LogOut />
          <span className="truncate">
            <FormattedMessage {...messages.signOutAll} />
          </span>
        </DropdownMenuItem>
      )}
    </>
  )
}

// The signed-in person at the foot of the rail, as a pill like the rail's
// rows: avatar, name and `@username`, and up and down arrows that say it
// opens a menu. The whole card is the menu's button. The menu is a raised
// card over it or, over the instance's background, the panel it stands in
// grown upward (`.account-menu` in styles.css).
function AccountCard({
  account,
  server,
  onNavigate,
}: {
  account: MeAccount
  server: NavItem[]
  onNavigate?: () => void
}) {
  const intl = useIntl()
  const [menuOpen, setMenuOpen] = useState(false)
  const otherUnread = useOthersUnread()
  // An account cached before the still avatar was stored has none to show
  // until `loadMe` fills it in, and the animated one is not shown in its place.
  const avatar = useAnimatedImage(
    account.avatarStatic === undefined ? null : account.avatar,
    account.avatarStatic,
  )
  const username = account.acct.split('@')[0]
  return (
    <DropdownMenu
      open={menuOpen}
      onOpenChange={(open) => {
        setMenuOpen(open)
        if (open) refreshSwitcher()
      }}
    >
      <DropdownMenuTrigger
        data-menu-open={menuOpen || undefined}
        aria-label={intl.formatMessage(otherUnread ? messages.accountMenuOtherUnread : messages.accountMenu)}
        className="account-card bg-muted/60 hover:bg-muted data-menu-open:bg-accent focus-visible:ring-ring flex w-full cursor-pointer items-center gap-2.5 rounded-full py-2 pr-3 pl-2 text-left outline-none focus-visible:ring-2"
      >
        <Avatar className="size-9" {...avatar.hover}>
          <AvatarImage src={avatar.src} alt="" />
          <AvatarFallback acct={account.acct} />
          {otherUnread && <OtherUnreadDot />}
        </Avatar>
        <span className="min-w-0 flex-1">
          <DisplayName
            account={{ displayName: account.displayName, username: account.acct, emojis: account.emojis }}
            className="block truncate text-[0.95rem] font-semibold"
          />
          <span className="text-muted-foreground block truncate text-[0.8125rem]">@{username}</span>
        </span>
        <ChevronsUpDown className="text-muted-foreground size-4.5 shrink-0" aria-hidden />
      </DropdownMenuTrigger>
      {/* As wide as the rail, and centred on the card so that what is wider
          than the card is shared by both sides: from the card's left edge it
          would reach the reading column. */}
      <DropdownMenuContent side="top" align="center" sideOffset={8} className="account-menu min-w-56">
        <AccountMenuItems account={account} server={server} onNavigate={onNavigate} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// The top of the drawer: who you are, as one wide button that opens the
// accounts under it. The whole of it answers a tap, not a small arrow beside
// a link: the profile has a row of its own below, as in the tab bar.
// `@username` alone, as the rail's card shows it. Under the avatar, outside
// the button, how many the member follows and is followed by, each a link to
// the list; left out until known, for an account cached before they were.
function DrawerProfile({
  account,
  accountsOpen,
  onToggleAccounts,
  onSwitch,
  follow,
}: {
  account: MeAccount
  accountsOpen: boolean
  onToggleAccounts: () => void
  onSwitch: (then: () => void) => void
  follow: (to: string) => (event: MouseEvent) => void
}) {
  const intl = useIntl()
  const avatar = useAnimatedImage(
    account.avatarStatic === undefined ? null : account.avatar,
    account.avatarStatic,
  )
  const otherUnread = useOthersUnread()
  const others = useOtherAccounts(account.id)
  // In an app, the others are a tap away, over the name.
  const shortcuts = hostManagesAccounts() ? others.slice(0, 3) : []
  const picture = (
    <Avatar className={shortcuts.length > 0 ? 'size-12' : 'size-10'} {...avatar.hover}>
      <AvatarImage src={avatar.src} alt="" />
      <AvatarFallback acct={account.acct} />
      {otherUnread && shortcuts.length === 0 && <OtherUnreadDot className="ring-sidebar" />}
    </Avatar>
  )
  const username = account.acct.split('@')[0]
  const following = `/@${account.acct}/following`
  const followers = `/@${account.acct}/followers`
  return (
    <div className="px-1 pt-1">
      {shortcuts.length > 0 && (
        <div className="flex items-center pl-2">
          {picture}
          {/* Kept in place, and out of reach, while the list has them. */}
          <div role="group" aria-label={intl.formatMessage(messages.switchAccount)} className={cn('ml-auto flex', accountsOpen && 'invisible')}>
            {shortcuts.map(({ id, account: other, unread, choose }) => (
              <button
                key={id}
                type="button"
                onClick={() => onSwitch(choose)}
                aria-label={intl.formatMessage(unread > 0 ? messages.switchToUnread : messages.switchTo, { name: other.displayName, count: unread })}
                className="focus-visible:ring-ring relative flex size-11 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2"
              >
                <Avatar className="size-8">
                  <AvatarImage src={other.avatar} alt="" />
                  <AvatarFallback acct={other.acct} />
                </Avatar>
                {unread > 0 && (
                  <span aria-hidden className="bg-primary text-primary-foreground ring-sidebar absolute top-0 right-0 min-w-4 rounded-full px-1 text-center text-[0.625rem] leading-4 font-semibold tabular-nums ring-2">
                    {unread > 99 ? '99+' : unread}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
      <Button
        variant="ghost"
        className="drawer-profile aria-expanded:bg-sidebar-accent h-auto min-h-14 w-full justify-start gap-3 rounded-xl py-2 pr-3 pl-2 text-left font-normal whitespace-normal"
        onClick={onToggleAccounts}
        aria-expanded={accountsOpen}
        aria-label={intl.formatMessage(otherUnread ? messages.accountMenuOtherUnread : messages.accountMenu)}
      >
        {shortcuts.length === 0 && picture}
        <span className="min-w-0 flex-1">
          <DisplayName
            account={{ displayName: account.displayName, username: account.acct, emojis: account.emojis }}
            className="block truncate text-base font-semibold"
          />
          <span className="text-muted-foreground block truncate text-sm leading-snug">@{username}</span>
        </span>
        <ChevronDown
          aria-hidden
          className={cn('text-muted-foreground size-5! shrink-0 transition-transform motion-reduce:transition-none', accountsOpen && 'rotate-180')}
        />
      </Button>
      {account.followingCount !== undefined && account.followersCount !== undefined && (
        <div className="text-muted-foreground flex flex-wrap gap-x-4 px-2 text-sm">
          <Link to={following} onClick={follow(following)} className="py-2 no-underline hover:underline">
            <FormattedMessage
              id='account.following_counter'
              defaultMessage='{count, plural, one {{counter} following} other {{counter} following}}'
              values={{ count: account.followingCount, counter: <b className="text-foreground">{account.followingCount}</b> }}
            />
          </Link>
          <Link to={followers} onClick={follow(followers)} className="py-2 no-underline hover:underline">
            <FormattedMessage
              id='account.followers_counter'
              defaultMessage='{count, plural, one {{counter} follower} other {{counter} followers}}'
              values={{ count: account.followersCount, counter: <b className="text-foreground">{account.followersCount}</b> }}
            />
          </Link>
        </div>
      )}
    </div>
  )
}

// The accounts, opened in the drawer itself over its places: the one in use,
// ticked, the others to switch to, adding one, then what the rail's account
// menu holds besides (`places`: settings and the server's pages), and signing
// out. They scroll with the places, so that many accounts on a short phone
// stay in reach.
function DrawerAccounts({
  account,
  places,
  onSwitch,
  onSignOut,
}: {
  account: MeAccount
  places?: ReactNode
  onSwitch: (then: () => void) => void
  onSignOut: (kind: SignOutKind) => void
}) {
  const intl = useIntl()
  const t = intl.formatMessage
  const ref = useRef<HTMLDivElement>(null)
  // Opened while the places are scrolled down, they would be out of sight.
  // In braces: newer browsers return a promise from `scrollIntoView`, which
  // React would call as the effect's cleanup when the accounts close.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  const others = useOtherAccounts(account.id)
  return (
    <div ref={ref} role="group" aria-label={t(messages.accountMenu)} className="bg-muted/50 border-b">
      <SidebarGroup className="py-1">
        <SidebarMenu>
          <SidebarMenuItem>
            <CurrentAccount account={account} className="h-12 gap-4 px-3 text-base" />
          </SidebarMenuItem>
          {others.map(({ id, account: other, detail, unread, choose }) => (
            <SidebarMenuItem key={id}>
              <SidebarMenuButton className={cn(drawerRow, 'h-auto min-h-12')} onClick={() => onSwitch(choose)}>
                <AccountLabel account={other} detail={detail} size="size-7" />
                <Badge count={unread} className="shrink-0" />
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
          {canAddAccount() && (
            <SidebarMenuItem>
              <SidebarMenuButton
                className={drawerRow}
                onClick={() => onSwitch(() => addAccount(() => toast.error(t(messages.signInFailed))))}
              >
                <Plus /> <span>{t(messages.addAccount)}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )}
          {places}
          {!hostManagesAccounts() && (
            <SidebarMenuItem>
              <SidebarMenuButton
                className={cn(drawerRow, 'text-destructive hover:text-destructive')}
                onClick={() => onSignOut('one')}
              >
                <LogOut />
                {/* Plain: the drawer's head already names the account, and in
                    Korean the handle comes first, so truncating cut off the
                    words that say what the row does. */}
                <span className="truncate">{t(messages.signOut)}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )}
          {!hostManagesAccounts() && others.length > 0 && (
            <SidebarMenuItem>
              <SidebarMenuButton className={cn(drawerRow, 'text-destructive hover:text-destructive')} onClick={() => onSignOut('all')}>
                <LogOut />
                <span className="truncate">{t(messages.signOutAll)}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )}
        </SidebarMenu>
      </SidebarGroup>
    </div>
  )
}

// A visitor's two ways in, stacked full width and shaped like New post, which
// takes their place once signed in. Creating an account leads while the
// server takes sign-ups; otherwise signing in is the only way in, and leads.
// The sign-up form is a server page, as Mastodon's is, so apps and links
// made for Mastodon reach the same one.
function SignedOutActions({ registrationsOpen }: { registrationsOpen: boolean | undefined }) {
  return (
    <div className="flex flex-col gap-2">
      {/* Only on a page that does not say whether the server takes them. */}
      {registrationsOpen === undefined && <Skeleton aria-hidden className="h-9 w-full rounded-full" />}
      {registrationsOpen && (
        <Button size="lg" className="w-full rounded-full" onClick={startSignUp}>
          <UserPlus /> <FormattedMessage {...messages.createAccount} />
        </Button>
      )}
      <Button
        size="lg"
        variant={registrationsOpen ? 'outline' : 'default'}
        className="w-full rounded-full"
        onClick={() => beginLogin()}
      >
        <LogIn /> <FormattedMessage {...messages.signIn} />
      </Button>
    </div>
  )
}

// The theme and the language, at the foot of the rail and of the drawer
// whether signed in or not, so either is one tap away. A visitor's are kept in
// this browser; a member's language is the account's own.
function Preferences({ className }: { className?: string }) {
  return (
    <div className={cn('preferences flex items-center gap-2', className)}>
      <ModeToggle />
      {/* As wide as its name, not stretched to fill the row: a wide box
          beside the pill read as a field rather than a button. */}
      <LanguageButton className="min-w-0" />
    </div>
  )
}

const isFeed = (item: NavItem) => item.to === '/local' || item.to === '/public'

// A member's feeds, as both the rail and the phone menu list them at every
// size: each list and each followed hashtag by name (`empty-feeds-hidden`).
// The live feeds are tabs over the timeline instead.
function feedItems(shortcuts: FeedShortcuts): NavItem[] {
  return [
    ...shortcuts.lists.map((list) => ({ to: `/lists/${list.id}`, icon: List, label: list.title })),
    ...shortcuts.tags.map((tag) => ({ to: `/tags/${encodeURIComponent(tag.name)}`, icon: Hash, label: `#${tag.name}` })),
  ]
}

function DesktopRail({
  token,
  title,
  icon,
  account,
  registrationsOpen,
  at,
}: {
  token: string | null
  title: string
  icon: string | null | undefined
  account: MeAccount | null
  registrationsOpen: boolean | undefined
  at?: string
}) {
  const unread = useUnreadNotifications(token)
  const inviteCount = useAvailableInvites(token)
  const unreadMessages = useUnreadConversations(token)
  const shortcuts = useFeedShortcuts(token)
  const { rows, server } = useNav(token, unread, unreadMessages, account, inviteCount)
  const { pathname } = useLocation()
  const reclick = useRowRefresh()
  const intl = useIntl()
  // Signed out, the live feeds are rows of their own.
  const feeds = token ? feedItems(shortcuts) : []
  // A feed's row is square: the open one keeps its ground, without the
  // pill the places above have.
  const row = (item: NavItem, feed = false) => (
    <Link
      key={item.to}
      to={item.to}
      onClick={reclick(item.to)}
      aria-current={isCurrent(item, at ?? pathname) ? 'page' : undefined}
      className={
        cn(
          navLink,
          isCurrent(item, at ?? pathname) && activeNavLink,
          feed && 'rounded-none',
        )
      }
    >
      <item.icon className="size-5 shrink-0" /> <span className="truncate">{item.label}</span>
      <InviteCount count={item.inviteCount} />
      {item.badge ? (
        <span className="ml-auto">
          <Badge count={item.badge} />
        </span>
      ) : null}
    </Link>
  )

  return (
    <aside className="sidebar-frame">
      {/* Two halves, so that over the instance's background each can be a
          card of its own and the picture shows between them (styles.css). */}
      {/* Scrolls by itself when the window is too short for every row and
          feed, so the account stays at the foot. No rules divide it: the
          places, New post and the feeds are told apart by space alone, and
          what is the server's rather than the member's (About, invites,
          administration) is in the account's menu. */}
      <div className="rail-nav min-h-0 overflow-y-auto overscroll-contain">
        <ServerMark title={title} icon={icon} />

        <nav className="mt-5 flex flex-col gap-0.5">
          {rows.map((item) => row(item))}
          {/* 14px and the nav's 2px: New post stands 16px apart, under the
              places, so a long list of feeds never scrolls it away. A
              visitor's ways in stand in the same place, so that the
              administrator's links come after the buttons for everyone. */}
          <div className="mt-3.5">
            {token ? <ComposeActions token={token} /> : <SignedOutActions registrationsOpen={registrationsOpen} />}
          </div>
          {feeds.length > 0 && (
            <div
              role="group"
              aria-label={intl.formatMessage(messages.feeds)}
              className="mt-4 flex flex-col gap-0.5"
            >
              <FeedsHeading className="px-3 pb-1" />
              {feeds.map((item) => row(item, true))}
            </div>
          )}
          {sidebarLinks().length > 0 && (
            <div className="mt-4 flex flex-col gap-0.5">
              <SiteLinks className={navLink} />
            </div>
          )}
        </nav>

        {/* No server banner here, though Mastodon's signed-out sidebar shows
            one: with none uploaded the instance's thumbnail is eunha's own
            link-preview art, which read as out of place. The About page
            leads with it. */}
      </div>

      {/* The theme and language at the foot, over the account when signed
          in. Signed in before the account has loaded, there is no card at
          all, rather than an empty one over the background. */}
      {(token ? account : true) && (
        <div className="rail-account mt-auto flex shrink-0 flex-col gap-2.5 pt-4">
          <Preferences className="justify-center" />
          {token && account && <AccountCard account={account} server={server} />}
        </div>
      )}
    </aside>
  )
}

// The Feeds heading. The group it heads carries the name for a screen reader.
function FeedsHeading({ className }: { className?: string }) {
  return (
    <div aria-hidden className={cn('text-muted-foreground pt-1 text-xs font-semibold', className)}>
      <FormattedMessage {...messages.feeds} />
    </div>
  )
}

// The small-screen drawer: the shadcn Sidebar component, which renders inside a
// portaled Sheet that the header's avatar opens. Only rendered below `md`.
//
// Signed in, it lists Profile, Home, Search, Messages and Saved, then
// Scheduled posts while any wait, in one run. Explore and Notifications are
// left to the tab bar. Then Feeds, which name every list and every followed
// hashtag, and are left out while there are none (`empty-feeds-hidden`).
// Settings, installing and the server's pages (About, invites,
// administration) open with the accounts under the header, as they are in
// the rail's account menu. A visitor has no tab bar, so theirs lists every
// place, About last.
const drawerRow = 'h-11 gap-4 px-3 text-base [&>svg]:size-5'

// Whether the drawer is open across a change of language, which remounts it:
// the language button is at its foot.
let carriedDrawer = false

function MobileDrawer({
  token,
  title,
  icon,
  account,
  registrationsOpen,
  at,
}: {
  token: string | null
  title: string
  icon: string | null | undefined
  account: MeAccount | null
  registrationsOpen: boolean | undefined
  at?: string
}) {
  const intl = useIntl()
  const t = intl.formatMessage
  const { openMobile, setOpenMobile } = useSidebar()
  const location = useLocation()
  const navigate = useNavigate()
  const unread = useUnreadNotifications(token)
  const inviteCount = useAvailableInvites(token)
  const unreadMessages = useUnreadConversations(token)
  const shortcuts = useFeedShortcuts(token)
  const hasScheduled = useHasScheduled(token ?? '')
  const { rows, server, more } = useNav(token, unread, unreadMessages, account, inviteCount)
  const close = () => setOpenMobile(false)
  const reclick = useRowRefresh()
  const arriving = useDrawerSwipe(openMobile, setOpenMobile)
  useBackSwipe()
  // A back swipe closes the drawer rather than leaving the page under it.
  useBackDismiss(openMobile && !arriving, close, 'drawer')
  // Whether the accounts are open over the places. They are closed each time
  // the drawer is opened.
  const [accountsOpen, setAccountsOpen] = useState(false)
  useEffect(() => {
    if (openMobile) {
      carriedDrawer = false
      refreshSwitcher()
    } else setAccountsOpen(false)
  }, [openMobile])
  const openRef = useRef(openMobile)
  openRef.current = openMobile
  useEffect(() => {
    if (carriedDrawer) setOpenMobile(true)
    return () => {
      if (isLanguageRemount() && openRef.current) carriedDrawer = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // An app shows the next account's page in place of this one, which is kept
  // as it was left: without the drawer.
  const switchFromDrawer = (then: () => void) => {
    if (hostManagesAccounts()) close()
    then()
  }
  // Signing out asks first, in a dialog of its own once the drawer has
  // closed, so that only one window is ever open over the page.
  const signOutFromDrawer = (kind: SignOutKind) => {
    close()
    requestSignOut(kind)
  }
  // Installing too: the browser's window, or the iPhone steps, opens over
  // the page rather than over the drawer.
  const installKind = useInstallKind()
  const installFromDrawer = () => {
    close()
    void installApp()
  }
  // Following a link closes the drawer, in place of its history entry, so
  // that going back from where it leads lands on the page it was opened on.
  const follow = (to: string) => (event: MouseEvent) => {
    reclick(to)(event)
    if (!event.defaultPrevented && isOverlayEntry() && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      event.preventDefault()
      navigate(to, { replace: true })
    }
    close()
  }

  // The places, in the drawer's own order rather than the tab bar's. Search
  // is among `rows` or `more`, by whether Explore has something. A visitor
  // has every place, and no accounts to keep About behind, so it ends their
  // run.
  const all = [...rows, ...more]
  const main: NavItem[] = token
    ? [
        // Explore and Notifications are left to the tab bar, where there is one.
        ...(hostDrawsNavigation()
          ? [account && `/@${account.acct}`, '/', '/explore', '/search', '/notifications', '/messages', '/bookmarks']
          : [account && `/@${account.acct}`, '/', '/search', '/messages', '/bookmarks'])
          .flatMap((to) => all.find((item) => item.to === to) ?? []),
        ...(hasScheduled ? [{ to: '/scheduled', icon: Clock, label: t(messages.scheduled) }] : []),
      ]
    : all.filter((item) => !isFeed(item))
  const feeds: NavItem[] = token ? feedItems(shortcuts) : all.filter(isFeed)

  const menuRow = (item: NavItem, square = false) => (
    <SidebarMenuItem key={item.to}>
      <SidebarMenuButton
        className={cn(drawerRow, square && 'rounded-none')}
        isActive={isCurrent(item, at ?? location.pathname)}
        onClick={follow(item.to)}
        render={<Link to={item.to} aria-current={isCurrent(item, at ?? location.pathname) ? 'page' : undefined} />}
      >
        <item.icon />
        <span className="truncate">{item.label}</span>
        <InviteCount count={item.inviteCount} />
        {item.badge ? <Badge count={item.badge} /> : null}
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
  // What the rail's account menu holds besides the accounts: settings,
  // installing, and the server's own pages. Here they open with the accounts.
  const accountPlaces = (
    <>
      {menuRow({ to: '/settings', icon: Settings, label: t(messages.settings) })}
      {installKind && (
        <SidebarMenuItem>
          <SidebarMenuButton className={drawerRow} onClick={installFromDrawer}>
            <Download />
            <span className="truncate">{t(messages.installApp)}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      )}
      {server.map((item) => menuRow(item))}
    </>
  )
  const links = sidebarLinks()

  // No rules between the groups, and nothing pinned at the foot but the
  // theme and the language: the places, the feeds and the administrator's
  // links are told apart by space, and scroll as one list.
  return (
    <Sidebar>
      <SidebarHeader>
        {token && account ? (
          <DrawerProfile
            account={account}
            accountsOpen={accountsOpen}
            onToggleAccounts={() => setAccountsOpen((open) => !open)}
            onSwitch={switchFromDrawer}
            follow={follow}
          />
        ) : (
          <ServerMark title={title} icon={icon} onNavigate={close} />
        )}
      </SidebarHeader>
      <SidebarContent className="gap-2">
        {token && account && (
          <Collapsible open={accountsOpen} className="shrink-0">
            <CollapsibleContent className="drawer-accounts">
              <DrawerAccounts account={account} places={accountPlaces} onSwitch={switchFromDrawer} onSignOut={signOutFromDrawer} />
            </CollapsibleContent>
          </Collapsible>
        )}
        {main.length > 0 && (
          <SidebarGroup className="py-1">
            <SidebarMenu>{main.map((item) => menuRow(item))}</SidebarMenu>
          </SidebarGroup>
        )}
        {feeds.length > 0 && (
          <SidebarGroup role="group" aria-label={t(messages.feeds)} className="py-1">
            <FeedsHeading className="flex h-8 items-center px-2" />
            {/* Square, as the rail's are. */}
            <SidebarMenu>{feeds.map((item) => menuRow(item, true))}</SidebarMenu>
          </SidebarGroup>
        )}
        {links.length > 0 && (
          <SidebarGroup className="py-1">
            <SidebarMenu>
              {links.map((link) => (
                <SidebarMenuItem key={link.url + link.label}>
                  <SidebarMenuButton
                    className={drawerRow}
                    render={<a {...leavingLink(link.url)} onClick={() => whenLeft(close)} />}
                  >
                    <ExternalLink />
                    <span className="truncate">{link.label}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter className="gap-3 px-4 pt-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
        {!token && <SignedOutActions registrationsOpen={registrationsOpen} />}
        <Preferences className="drawer-preferences" />
      </SidebarFooter>
    </Sidebar>
  )
}

// What opens the drawer: the member's own avatar, as on X's phone app, where
// the drawer is "you" and everything that is yours. A visitor, who has none,
// gets the usual three lines.
function DrawerButton({ account }: { account: MeAccount | null }) {
  const intl = useIntl()
  const { toggleSidebar } = useSidebar()
  const otherUnread = useOthersUnread() && !!account
  // Held, it opens the app's own list of accounts.
  const choose = account && window.eunhaHost?.onChooseAccount
  const longPress = useLongPress(choose ? () => choose() : undefined)
  return (
    <button
      type="button"
      onClick={toggleSidebar}
      {...longPress}
      aria-label={intl.formatMessage(otherUnread ? messages.openMenuOtherUnread : messages.openMenu)}
      // 32px on the content margin, and a 40px target around it.
      // Held, the phone does not offer to save the picture.
      className="focus-visible:ring-ring relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none select-none [-webkit-touch-callout:none] after:absolute after:-inset-1 focus-visible:ring-2 [&_img]:pointer-events-none"
    >
      {account ? (
        <Avatar className="size-8">
          <AvatarImage src={account.avatarStatic ?? account.avatar} alt="" />
          <AvatarFallback acct={account.acct} />
          {otherUnread && <OtherUnreadDot />}
        </Avatar>
      ) : (
        <Menu className="size-6" />
      )}
    </button>
  )
}

// The rail's rows (`useNav`) that are tabs on a phone, which the drawer
// leaves out. Search is one only while it stands in for Explore.
function tabBarItems(rows: NavItem[], account: MeAccount | null): NavItem[] {
  const profile = account ? `/@${account.acct}` : null
  return rows.filter((item) =>
    ['/', '/explore', '/search', '/notifications', '/messages', profile].includes(item.to),
  )
}

// A phone's tab bar, signed in: the places people go most, with the unread
// counts on Notifications and Messages, so a new one shows without opening
// the menu. Its rows are the rail's own (`useNav`); the rest — search, saved
// posts, lists, invites, administration, settings — are in the drawer behind
// the header's button. Fixed to the foot of the screen; `--tab-bar-height` (styles.css)
// keeps the page, sticky composers and toasts clear of it.
function TabBar({ token, account, at }: { token: string; account: MeAccount | null; at?: string }) {
  const unread = useUnreadNotifications(token)
  const unreadMessages = useUnreadConversations(token)
  // Invites have no tab, so there is nothing to ask the server about them.
  const { rows } = useNav(token, unread, unreadMessages, account, { count: null, hasAvailable: false })
  const { pathname } = useLocation()
  const reclick = useRowRefresh()
  const tabs = tabBarItems(rows, account)

  return (
    <nav className="tab-bar bg-background fixed inset-x-0 bottom-0 z-30 flex border-t px-1 pb-[env(safe-area-inset-bottom)] md:hidden">
      {tabs.map((item) => {
        const current = isCurrent(item, at ?? pathname)
        return (
          <Link
            key={item.to}
            to={item.to}
            aria-current={current ? 'page' : undefined}
            onClick={reclick(item.to)}
            className={cn(
              'flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[0.6875rem] no-underline',
              current ? 'text-foreground font-semibold' : 'text-muted-foreground font-medium',
            )}
          >
            <span className="relative flex">
              <item.icon className="size-[1.375rem]" strokeWidth={current ? 2.25 : 1.75} />
              {item.badge ? <TabBadge count={item.badge} /> : null}
            </span>
            <span className="max-w-full truncate px-0.5">{item.label}</span>
          </Link>
        )
      })}
    </nav>
  )
}

/**
 * Publishes the bar's height as `--mobile-header-height` on the root, so a
 * page header that stays on screen (`.page-header-sticky`) stops under it.
 * Above `md` the bar is not drawn, its height is 0, and such a header stops
 * at the top of the window.
 */
function useMobileHeaderHeight() {
  const ref = useRef<HTMLElement>(null)
  // Before the first paint, as the installed app's page begins that far down.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const root = document.documentElement
    const update = () => root.style.setProperty('--mobile-header-height', `${el.offsetHeight}px`)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--mobile-header-height')
    }
  }, [])
  return ref
}

/**
 * Leaves the visitor's button in the phone's top bar its icon alone where its
 * words would push the server's name off the middle or cut it short, which
 * depends on the name, the language and the screen. Set on the element, as
 * what fits is measured with the words there.
 */
function useCompactWayIn(header: RefObject<HTMLElement | null>) {
  const name = useRef<HTMLAnchorElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  // On every render: the name and the language can change under it.
  useLayoutEffect(() => {
    const bar = header.current
    const link = name.current
    const way = button.current
    if (!bar || !link || !way) return
    const fit = () => {
      delete way.dataset.compact
      const { paddingLeft, paddingRight, columnGap } = getComputedStyle(bar)
      const width = bar.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
      // The name's own width, however much of it is cut off now.
      const wanted = link.firstElementChild!.scrollWidth
      if (way.offsetWidth > (width - wanted) / 2 - parseFloat(columnGap)) way.dataset.compact = ''
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(bar)
    observer.observe(link)
    return () => observer.disconnect()
  })
  return { name, button }
}

function MobileHeader({
  token,
  title,
  icon,
  account,
  registrationsOpen,
  tabs,
}: {
  token: string | null
  title: string
  icon: string | null | undefined
  account: MeAccount | null
  registrationsOpen: boolean | undefined
  tabs?: ReactNode
}) {
  const header = useMobileHeaderHeight()
  const { name, button } = useCompactWayIn(header)
  const intl = useIntl()
  const wayIn = intl.formatMessage(registrationsOpen ? messages.createAccount : messages.signIn)

  return (
    // Even padding rather than the old `pb-2` with none above: the bar's rule
    // sits directly on the column header's below it, and a row taller on one
    // side than the other reads as a mistake once there is nothing between
    // them. `.mobile-header` supplies the horizontal half — see styles.css,
    // which explains why it cannot simply be `px-3` here.
    //
    // Laid out as X's phone app is: the avatar that opens the drawer on the
    // left, the server's icon in the middle, and the page's tabs, if it has
    // any, under them as part of the same bar. Signed in, nothing sits on the
    // right: New post floats over the page (`ComposeFab`), and Search is a
    // row of the drawer.
    <header ref={header} data-member={token ? '' : undefined} className={cn('mobile-header grid grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-x-2 pt-2', tabs ? '' : 'border-b pb-2')}>
      <div className="flex items-center">
        <DrawerButton account={token ? account : null} />
      </div>
      <Link ref={name} to="/" aria-label={title} title={title} className="flex min-w-0 items-center justify-center no-underline">
        {icon === undefined ? (
          <Skeleton aria-hidden className="size-8 rounded-lg" />
        ) : icon ? (
          <img src={icon} alt="" className="size-8 rounded-lg object-cover" />
        ) : (
          <span className="min-w-0 truncate text-lg font-semibold">{title}</span>
        )}
      </Link>
      {/* As wide as the drawer's button at least, to keep the name centred. */}
      <div className="flex min-w-8 items-center justify-end gap-1">
        {!token && (
          // One way in fits beside the icon; the drawer has both.
          <Button
            ref={button}
            size="sm"
            title={wayIn}
            // Colours alone: a width under way would be measured as it is.
            className="group/way-in transition-colors data-compact:size-8 data-compact:p-0"
            onClick={() => (registrationsOpen ? startSignUp() : beginLogin())}
          >
            {registrationsOpen ? <UserPlus /> : <LogIn />}
            <span className="group-data-compact/way-in:sr-only">{wayIn}</span>
          </Button>
        )}
      </div>
      {/* 8px under the avatar row, as above it: flush, a tab's hover
          ground ran straight into the avatar and the icon. Its names'
          widths are kept out of the columns', which are the row's above. */}
      {tabs && <div className="col-span-3 -mx-3 mt-2 contain-inline-size">{tabs}</div>}
    </header>
  )
}

// A phone's button to write (`useComposeButton`): a round one floating over the
// page's bottom-right corner, just above the tab bar, where a thumb finds it,
// as on X's phone app, with the icon of what it starts. A page that is a
// composer (sharing) or has one of its own (a post's reply box, a private
// conversation's message box) turns it off.
function ComposeFab() {
  const { Icon, label, start } = useComposeButton()
  return (
    <Button
      onClick={start}
      aria-label={label}
      title={label}
      className="compose-fab fixed right-4 bottom-[calc(var(--tab-bar-height)+1rem)] z-30 size-14 rounded-full shadow-lg md:hidden [&_svg:not([class*='size-'])]:size-6"
    >
      <Icon />
    </Button>
  )
}

function TopBarInner({
  token,
  title,
  icon,
  account,
  registrationsOpen,
  tabs,
  compose,
  at,
}: {
  token: string | null
  title: string
  icon: string | null | undefined
  account: MeAccount | null
  registrationsOpen: boolean | undefined
  tabs?: ReactNode
  compose: boolean
  at?: string
}) {
  const { isMobile } = useSidebar()
  const narrow = useIsMobile()
  const wide = useRightSidebar()

  return (
    <>
      {wide && <RightSidebar token={token} />}
      {!hostDrawsSidebar() && (
        <DesktopRail
          token={token}
          title={title}
          icon={icon}
          account={account}
          registrationsOpen={registrationsOpen}
          at={at}
        />
      )}
      {isMobile ? (
        <MobileHeader
          token={token}
          title={title}
          icon={icon}
          account={account}
          registrationsOpen={registrationsOpen}
          tabs={tabs}
        />
      ) : (
        tabs
      )}
      {/* Straight after the header: in the installed app it holds the
          header's place in the page. */}
      {narrow && <PullToRefresh />}
      {isMobile && token && !hostDrawsNavigation() && <TabBar token={token} account={account} at={at} />}
      {isMobile && token && compose && !hostDrawsNavigation() && <ComposeFab />}
      {token && <SignOutConfirm account={account} />}
      {token && <InstallSteps />}
      {/* Below `xl` the Sidebar renders as a Sheet drawer; above it the
          DesktopRail handles navigation, so skip the component's own rail. */}
      {isMobile && (
        <MobileDrawer
          token={token}
          title={title}
            icon={icon}
          account={account}
          registrationsOpen={registrationsOpen}
          at={at}
        />
      )}
    </>
  )
}

// The site title the server wrote into the page, read when the app loads.
// Not `<title>`: on a profile or a post that names the page first, and the
// rail would show the page's name until `/api/v2/instance` answered.
const serverTitle =
  document.querySelector<HTMLMetaElement>('meta[name="application-name"]')?.content || null

// `title` is the page's, for the browser tab only; the rail and the mobile
// header always name the server. `tabs`, a timeline's switcher, goes in the
// phone's sticky header, and at the top of the column from `md`. `compose`
// off leaves out the phone's floating button to write, for a page that has a
// composer of its own. `at` is the place in the navigation the page belongs to
// where its address does not say, as a chat's is that of its last message.
export function TopBar({ title, tabs, compose = true, at }: { title?: string; tabs?: ReactNode; compose?: boolean; at?: string }) {
  const token = getToken()
  const [instance, setInstance] = useState(getCachedInstance)
  const [account, setAccount] = useState<MeAccount | null>(() => getMeAccount())
  const [failed, setFailed] = useState(false)
  const registrationsOpen =
    getLoadedInstance()?.registrations.enabled ??
    signUpsEnabled() ??
    (instance ? instance.registrations.enabled : failed ? false : undefined)
  // `icon` is a list of sizes; the largest still fits the 36px box.
  const icons = instance?.icon as { src?: string }[] | undefined
  const icon = icons?.at(-1)?.src ?? (instance || failed ? null : undefined)
  const siteTitle = instance?.title ?? serverTitle ?? ''
  // As the server writes it: the page's title before the site's.
  const documentTitle = title && siteTitle ? `${title} - ${siteTitle}` : (title ?? siteTitle)

  useEffect(() => {
    let cancelled = false
    getInstance()
      .then((instance) => {
        if (!cancelled) setInstance(instance)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!token) {
      setAccount(null)
      return
    }

    let cancelled = false
    loadMe(token)
      .then((me) => {
        if (!cancelled) setAccount(me)
      })
      .catch(() => {
        if (!cancelled) setAccount(null)
      })

    // The page stays where it is when the member's own profile is edited.
    const changed = () => setAccount(getMeAccount())
    window.addEventListener(ME_CHANGED, changed)
    return () => {
      cancelled = true
      window.removeEventListener(ME_CHANGED, changed)
    }
  }, [token])

  useEffect(() => {
    if (!documentTitle) return
    document.title = documentTitle
  }, [documentTitle])

  return (
    // `contents`, so the wrapper draws no box of its own. The small-screen
    // header sticks to the top of the screen, and a sticky element only moves
    // within its parent: inside a wrapper exactly as tall as the header it
    // scrolled away with the page, and the menu and New post went with it.
    // With no box here its parent is the page's own frame, the full length
    // of the page. The rail and the right sidebar are fixed, so they do not
    // notice, and the sidebar's custom properties still inherit through it.
    <SidebarProvider className="contents">
      <TopBarInner
        token={token}
        title={siteTitle}
        icon={icon}
        account={account}
        registrationsOpen={registrationsOpen}
        tabs={tabs}
        compose={compose}
        at={at}
      />
    </SidebarProvider>
  )
}
