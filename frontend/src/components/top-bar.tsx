import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { isOverlayEntry, useBackDismiss } from '@/hooks/use-back-dismiss.ts'
import { useSwipe } from '@/hooks/use-swipe.ts'
import { refreshPage } from '@/lib/refresh.ts'
import {
  Bell,
  ChevronLeft,
  Bookmark,
  Clock,
  ExternalLink,
  CircleUser,
  Download,
  Compass,
  Globe,
  Hash,
  Home,
  Info,
  Languages,
  List,
  LogIn,
  LogOut,
  Mail,
  Menu,
  MoreHorizontal,
  PenLine,
  Plus,
  Search,
  Settings,
  Shield,
  SunMoon,
  Ticket,
  UserPlus,
  Users,
} from 'lucide-react'

import { toast } from 'sonner'
import { defineMessages, FormattedMessage, useIntl } from 'react-intl'
import { directoryHasPeople, sidebarLinks, trendsEnabled } from '@/lib/server-meta.ts'
import { getCachedInstance, getInstance, limitedFederation } from '../api.ts'
import { beginLogin, getSavedAccounts, getToken, logout, logoutAll, switchAccount } from '../auth.ts'
import { clearMe, getMeAccount, loadMe, type MeAccount } from '../me.ts'
import { Button, buttonVariants } from '@/components/ui/button.tsx'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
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
} from '@/components/ui/dropdown-menu.tsx'
import { ModeToggle, ThemeMenuRow } from '@/components/mode-toggle.tsx'
import { LanguageButton, LanguageSubmenu, LanguageToggle } from '@/components/language-menu.tsx'
import { useComposeModal } from '@/components/compose-modal.tsx'
import { useAvailableInvites } from '../hooks/use-available-invites.ts'
import { useUnreadConversations } from '../hooks/use-unread-conversations.ts'
import { useHasScheduled } from '../hooks/use-has-scheduled.ts'
import { useInvitesAdmit } from '../hooks/use-open-registrations.ts'
import { useUnreadNotifications } from '../hooks/use-unread-notifications.ts'
import { useFeedShortcuts, type FeedShortcuts } from '../hooks/use-feed-shortcuts.ts'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarSeparator,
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
import { fullAcct, handle } from '@/lib/handle.ts'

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
  // Not Mastodon's Local and Federated, which mean nothing to someone who
  // has not read about the fediverse: Mastodon's own live feed tabs' words
  // for the one, and the same plain words for the other
  // (`plain-live-feed-names`).
  local: { id: 'firehose.local', defaultMessage: 'This server' },
  federated: { id: 'eunha.navigation.other_servers', defaultMessage: 'Other servers' },
  feeds: { id: 'eunha.navigation.feeds', defaultMessage: 'Feeds' },
  allLists: { id: 'eunha.navigation.all_lists', defaultMessage: 'All lists' },
  allTags: { id: 'eunha.navigation.all_hashtags', defaultMessage: 'All followed hashtags' },
  lists: { id: 'column.lists', defaultMessage: 'Lists' },
  followedTags: { id: 'search_results.hashtags', defaultMessage: 'Hashtags' },
  saved: { id: 'eunha.tabs_bar.saved', defaultMessage: 'Saved' },
  scheduled: { id: 'eunha.scheduled.title', defaultMessage: 'Scheduled posts' },
  invitePeople: { id: 'mastodon.invites.title', defaultMessage: 'Invite people' },
  moderation: { id: 'navigation_bar.administration', defaultMessage: 'Administration' },
  about: { id: 'column.about', defaultMessage: 'About' },
  more: { id: 'eunha.navigation_bar.more', defaultMessage: 'More' },
  morePlaces: { id: 'eunha.navigation.more_places', defaultMessage: 'More places' },
  newPost: { id: 'tabs_bar.publish', defaultMessage: 'New post' },
  openMenu: { id: 'eunha.navigation.open_menu', defaultMessage: 'Open menu' },

  unread: { id: 'notifications.unread_with_count', defaultMessage: '{count} unread' },
  inviteCount: {
    id: 'eunha.navigation.invite_count',
    defaultMessage: '{count} available single-use invite links',
  },
  accountMenu: { id: 'eunha.account_menu.label', defaultMessage: 'Account menu' },
  account: { id: 'eunha.drawer.account', defaultMessage: 'Account' },
  signOut: { id: 'eunha.drawer.sign_out', defaultMessage: 'Sign out' },
  back: { id: 'column_back_button.label', defaultMessage: 'Back' },
  theme: { id: 'eunha.theme.label', defaultMessage: 'Theme' },
  language: { id: 'mastodon.admin.statuses.language', defaultMessage: 'Language' },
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
  signIn: { id: 'sign_in_banner.sign_in', defaultMessage: 'Sign in' },
  createAccount: { id: 'sign_in_banner.create_account', defaultMessage: 'Create account' },
})

type IconType = React.ComponentType<{ className?: string; strokeWidth?: number }>
export type NavItem = {
  to: string
  end?: boolean
  icon: IconType
  label: string
  inviteCount?: number | null
  badge?: number
  // For a row that owns more than its own path — signed out, Local owns "/".
  matchAlso?: (pathname: string) => boolean
}

// The unread count, capped by the server. Past 99 the exact number stops
// meaning anything a badge can use.
function Badge({ count }: { count: number }) {
  const intl = useIntl()
  if (count <= 0) return null
  return (
    <span
      className="bg-primary text-primary-foreground ml-auto rounded-full px-1.5 py-0.5 text-xs leading-none font-medium"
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
  return !limitedFederation() && canViewFeed(signedIn, account, liveFeedAccess().remote)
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
 * the top bar last loaded.
 */
function liveFeedAccess(): { local?: string; remote?: string } {
  const configuration = getCachedInstance()?.configuration as
    | { timelinesAccess?: { liveFeeds?: { local?: string; remote?: string } } }
    | undefined
  return configuration?.timelinesAccess?.liveFeeds ?? {}
}

// The rail's rows, and those folded into the More menu, which the rail draws
// under them and above New post. Signed out there is no More menu.
type Nav = { rows: NavItem[]; more: NavItem[] }

export function useNav(
  token: string | null,
  unread: number,
  unreadMessages: number,
  account: MeAccount | null,
  invites: { count: number | null; hasAvailable: boolean },
  // Given, Lists and Hashtags are left out once it says there are none.
  shortcuts?: FeedShortcuts,
): Nav {
  const intl = useIntl()
  const t = intl.formatMessage
  const invitesAdmit = useInvitesAdmit()
  // The rail lists the places you read. On Mastodon that middle section is
  // custom feeds. eunha also links home and local timelines, which were a
  // tab strip inside the column — a leftover
  // from a thinner sidebar, and on a small invite-only server the local feed
  // is the community rather than a curiosity. So they live here. Local and
  // federated are shown as Mastodon shows its live feeds: to whoever the
  // server's `local_live_feed_access` and `remote_live_feed_access` let read
  // them.
  const access = liveFeedAccess()
  const local = canViewFeed(!!token, account, access.local)
  const federated: NavItem[] = canViewFederated(!!token, account)
    ? [{ to: '/public', icon: Globe, label: t(messages.federated) }]
    : []
  // As in Mastodon's rail, Explore while the instance has trends, and Search
  // in its place while it has none to show.
  const trends = trendsEnabled()
  const explore: NavItem = trends
    ? { to: '/explore', icon: Compass, label: t(messages.explore) }
    : { to: '/search', icon: Search, label: t(messages.search) }
  if (!token) {
    // Search is a member's: signed out, an empty Explore leaves its row out
    // rather than offering Search instead (`no-search-for-visitors`). A
    // visitor's Explore has the directory's people too, so it is offered
    // while either has something (`people-for-visitors`).
    const visitorExplore = trends || directoryHasPeople(false)
    return {
      rows: [
        // Signed out, "/" *is* the local timeline, so that row owns both paths.
        ...(local
          ? [{ to: '/local', icon: Users, label: t(messages.local), matchAlso: (p: string) => p === '/' }]
          : []),
        ...federated,
        ...(visitorExplore ? [{ to: '/explore', icon: Compass, label: t(messages.explore) }] : []),
        { to: '/about', icon: Info, label: t(messages.about) },
      ],
      more: [],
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
    // things, what is waiting for you, and what is yours; staff tools last.
    rows: [
      { to: '/', end: true, icon: Home, label: t(messages.home) },
      explore,
      { to: '/notifications', icon: Bell, label: t(messages.notifications), badge: unread },
      { to: '/messages', icon: Mail, label: t(messages.messages), badge: unreadMessages },
      { to: '/bookmarks', icon: Bookmark, label: t(messages.saved) },
      ...(account
        ? [{ to: `/@${account.acct}`, icon: CircleUser, label: t(messages.profile) }]
        : []),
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
    // The rest, folded into More above New post: searching and the other
    // timelines.
    more: [
      ...(trends ? [{ to: '/search', icon: Search, label: t(messages.search) }] : []),
      ...(local ? [{ to: '/local', icon: Users, label: t(messages.local) }] : []),
      ...federated,
      ...(shortcuts?.noLists
        ? []
        : [{ to: '/lists', icon: List, label: t(messages.lists), matchAlso: (path: string) => path.startsWith('/lists/') }]),
      ...(shortcuts?.noTags
        ? []
        : [{ to: '/followed_tags', icon: Hash, label: t(messages.followedTags) }]),
    ],
  }
}

// Clicking the row for the page already open reloads it in place.
function useReclickRefresh() {
  const location = useLocation()
  return (to: string) => (event: MouseEvent) => {
    if (location.pathname !== to || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
    event.preventDefault()
    refreshPage()
  }
}

const isCurrent = (item: NavItem, pathname: string) =>
  (item.end ? pathname === item.to : pathname === item.to || pathname.startsWith(`${item.to}/`)) ||
  !!item.matchAlso?.(pathname)

// The rows the rail folds away: searching and the timelines other than
// home. The trigger reads as a row, and as the current one while
// one of its entries is open.
function MoreMenu({
  items,
  className,
  onNavigate,
}: {
  items: NavItem[]
  className: (active: boolean) => string
  onNavigate?: () => void
}) {
  const { pathname } = useLocation()
  const intl = useIntl()
  const active = items.some((item) => isCurrent(item, pathname))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={intl.formatMessage(messages.morePlaces)}
        className={className(active)}
      >
        <MoreHorizontal className="size-5" /> <FormattedMessage {...messages.more} />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="min-w-56">
        {items.map((item) => (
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
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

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

// New post, and under it Scheduled posts while any are waiting.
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
      {icon && (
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
              : t(messages.signOutTitle, { acct: fullAcct(account?.acct ?? '') })}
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

// The other accounts saved in this browser, to switch to. The current one is
// left out: the card the menu grows from already shows it.
function OtherAccounts({ current }: { current: string }) {
  const others = getSavedAccounts().filter((saved) => saved.account.id !== current)
  if (others.length === 0) return null
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>
        <FormattedMessage {...messages.switchAccount} />
      </DropdownMenuLabel>
      {others.map(({ account }) => (
        <DropdownMenuItem key={account.id} onClick={() => switchAccount(account.id)}>
          <Avatar className="size-5" aria-hidden>
            <AvatarImage src={account.avatarStatic ?? account.avatar} alt="" />
            <AvatarFallback className="text-[10px]">
              {account.displayName.slice(0, 1).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          <span className="truncate">{handle(account.acct)}</span>
        </DropdownMenuItem>
      ))}
    </DropdownMenuGroup>
  )
}

// A handle that may break onto a second line only at its second `@`, so a
// long one reads as `@user` over `@domain` rather than being cut mid-word.
function HandleLines({ acct }: { acct: string }) {
  const full = fullAcct(acct)
  const at = full.indexOf('@')
  if (at < 0) return <span className="whitespace-nowrap">@{full}</span>
  return (
    <>
      <span className="whitespace-nowrap">@{full.slice(0, at)}</span>
      <wbr />
      <span className="whitespace-nowrap">{full.slice(at)}</span>
    </>
  )
}

// The account menu, which the rail's card and the drawer's profile header
// both open. It is headed by who you are, with the full handle the card
// itself has no room for.
function AccountMenuItems({
  account,
  onNavigate,
}: {
  account: MeAccount
  onNavigate?: () => void
}) {
  const intl = useIntl()
  return (
    <>
      <div className="account-menu-header mb-1.5 border-b px-2 pt-1.5 pb-2.5">
        <DisplayName
          account={{ displayName: account.displayName, username: account.acct, emojis: account.emojis }}
          className="block truncate text-sm font-semibold"
        />
        <span className="text-muted-foreground block text-xs leading-snug">
          <HandleLines acct={account.acct} />
        </span>
      </div>
      <DropdownMenuItem render={<Link to={`/@${account.acct}`} onClick={onNavigate} />}>
        <CircleUser /> <FormattedMessage {...messages.profile} />
      </DropdownMenuItem>
      <DropdownMenuItem render={<Link to="/settings" onClick={onNavigate} />}>
        <Settings /> <FormattedMessage {...messages.settings} />
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <ThemeMenuRow />
      <LanguageSubmenu />
      <InstallMenuItem />
      <DropdownMenuSeparator />
      <OtherAccounts current={account.id} />
      <DropdownMenuItem onClick={() => beginLogin(true).catch(() => toast.error(intl.formatMessage(messages.signInFailed)))}>
        <Plus /> <FormattedMessage {...messages.addAccount} />
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => requestSignOut('one')}>
        <LogOut />
        <span className="truncate">
          <FormattedMessage {...messages.signOutOf} values={{ acct: fullAcct(account.acct) }} />
        </span>
      </DropdownMenuItem>
      {getSavedAccounts().length > 1 && (
        <DropdownMenuItem variant="destructive" onClick={() => requestSignOut('all')}>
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
// rows: avatar, name and `@username`. The whole card is the menu's button,
// and the menu, which floats above it, heads with the full handle, which
// does not fit beside the avatar in the rail's width.
function AccountCard({
  account,
  onNavigate,
}: {
  account: MeAccount
  onNavigate?: () => void
}) {
  const intl = useIntl()
  const [menuOpen, setMenuOpen] = useState(false)
  // An account cached before the still avatar was stored has none to show
  // until `loadMe` fills it in, and the animated one is not shown in its place.
  const avatar = useAnimatedImage(
    account.avatarStatic === undefined ? null : account.avatar,
    account.avatarStatic,
  )
  const username = account.acct.split('@')[0]
  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger
        data-menu-open={menuOpen || undefined}
        aria-label={intl.formatMessage(messages.accountMenu)}
        className="account-card bg-muted/60 hover:bg-muted data-menu-open:bg-accent focus-visible:ring-ring flex w-full cursor-pointer items-center gap-2.5 rounded-full py-2 pr-3 pl-2 text-left outline-none focus-visible:ring-2"
      >
        <Avatar className="size-9" {...avatar.hover}>
          <AvatarImage src={avatar.src} alt="" />
          <AvatarFallback>
            {account.displayName.slice(0, 1).toUpperCase()}
          </AvatarFallback>
        </Avatar>
        <span className="min-w-0 flex-1">
          <DisplayName
            account={{ displayName: account.displayName, username: account.acct, emojis: account.emojis }}
            className="block truncate text-[0.95rem] font-semibold"
          />
          <span className="text-muted-foreground block truncate text-[0.8125rem]">@{username}</span>
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" sideOffset={6} className="account-menu min-w-56">
        <AccountMenuItems account={account} onNavigate={onNavigate} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// The top of the phone's drawer, signed in: who you are, as X's drawer opens,
// with `@username` as the rail's card has it; the account panel, as the
// card's menu, has the full handle. The avatar and name lead to the profile; the button beside them slides the
// drawer over to the account panel (`DrawerAccountPanel`), which holds what
// the rail's card menu holds on a wider screen. A menu opened over the
// drawer read as a second window stacked on the first.
function DrawerProfile({
  account,
  onNavigate,
  onOpenAccount,
}: {
  account: MeAccount
  onNavigate: () => void
  onOpenAccount: () => void
}) {
  const intl = useIntl()
  const avatar = useAnimatedImage(
    account.avatarStatic === undefined ? null : account.avatar,
    account.avatarStatic,
  )
  return (
    <div className="flex items-start gap-2 px-2 pt-2">
      <Link to={`/@${account.acct}`} onClick={onNavigate} className="flex min-w-0 flex-1 flex-col gap-2.5 no-underline">
        <Avatar className="size-12" {...avatar.hover}>
          <AvatarImage src={avatar.src} alt="" />
          <AvatarFallback>{account.displayName.slice(0, 1).toUpperCase()}</AvatarFallback>
        </Avatar>
        <span className="min-w-0">
          <DisplayName
            account={{ displayName: account.displayName, username: account.acct, emojis: account.emojis }}
            className="block truncate text-[1.0625rem] font-semibold"
          />
          <span className="text-muted-foreground block truncate text-sm">@{account.acct.split('@')[0]}</span>
        </span>
      </Link>
      <Button
        variant="outline"
        size="icon"
        className="shrink-0 rounded-full"
        onClick={onOpenAccount}
        aria-label={intl.formatMessage(messages.accountMenu)}
      >
        <MoreHorizontal />
      </Button>
    </div>
  )
}

// The drawer's account panel: the account menu's rows as rows of the drawer
// itself, which it slides over to and back from with the arrow at its top.
// Theme and language are switches in their rows rather than menus, so
// nothing opens over the drawer here either.
function DrawerAccountPanel({
  account,
  onBack,
  onFollow,
  onSignOut,
}: {
  account: MeAccount
  onBack: () => void
  onFollow: (to: string) => (event: MouseEvent) => void
  onSignOut: (kind: SignOutKind) => void
}) {
  const intl = useIntl()
  const t = intl.formatMessage
  const avatar = useAnimatedImage(
    account.avatarStatic === undefined ? null : account.avatar,
    account.avatarStatic,
  )
  const others = getSavedAccounts().filter((saved) => saved.account.id !== account.id)
  const row = (to: string, icon: ReactNode, label: ReactNode, extra?: ReactNode) => (
    <SidebarMenuItem>
      <SidebarMenuButton className={drawerRow} onClick={onFollow(to)} render={<Link to={to} />}>
        {icon}
        <span className="truncate">{label}</span>
        {extra}
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
  return (
    <div className="drawer-account-panel flex min-h-0 flex-1 flex-col">
      <SidebarHeader className="flex-row items-center gap-1 border-b px-2 py-2">
        <Button variant="ghost" size="icon" onClick={onBack} aria-label={t(messages.back)}>
          <ChevronLeft className="size-5" />
        </Button>
        <span className="text-base font-semibold">{t(messages.account)}</span>
      </SidebarHeader>
      <SidebarContent className="gap-0 pb-[env(safe-area-inset-bottom)]">
        <div className="flex flex-col gap-2 px-4 pt-4 pb-2">
          <Avatar className="size-13" {...avatar.hover}>
            <AvatarImage src={avatar.src} alt="" />
            <AvatarFallback>{account.displayName.slice(0, 1).toUpperCase()}</AvatarFallback>
          </Avatar>
          <span className="min-w-0">
            <DisplayName
              account={{ displayName: account.displayName, username: account.acct, emojis: account.emojis }}
              className="block truncate text-[1.0625rem] font-semibold"
            />
            <span className="text-muted-foreground block text-sm leading-snug">
              <HandleLines acct={account.acct} />
            </span>
          </span>
        </div>
        <SidebarGroup className="py-1">
          <SidebarMenu>
            {row('/settings', <Settings />, t(messages.settings))}
            <SidebarMenuItem className="flex h-11 items-center gap-4 px-3 text-base [&>svg]:size-5">
              <SunMoon aria-hidden />
              <span className="flex-1">{t(messages.theme)}</span>
              <ModeToggle />
            </SidebarMenuItem>
            <SidebarMenuItem className="flex h-11 items-center gap-4 px-3 text-base [&>svg]:size-5">
              <Languages aria-hidden />
              <span className="flex-1">{t(messages.language)}</span>
              <LanguageToggle />
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
        <SidebarSeparator className="bg-border mx-3 my-1 shrink-0" />
        <SidebarGroup className="py-1">
          {others.length > 0 && <SidebarGroupLabel>{t(messages.switchAccount)}</SidebarGroupLabel>}
          <SidebarMenu>
            {others.map(({ account: other }) => (
              <SidebarMenuItem key={other.id}>
                <SidebarMenuButton className={drawerRow} onClick={() => switchAccount(other.id)}>
                  <Avatar className="size-5" aria-hidden>
                    <AvatarImage src={other.avatarStatic ?? other.avatar} alt="" />
                    <AvatarFallback className="text-[10px]">{other.displayName.slice(0, 1).toUpperCase()}</AvatarFallback>
                  </Avatar>
                  <span className="truncate">{handle(other.acct)}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
            <SidebarMenuItem>
              <SidebarMenuButton
                className={drawerRow}
                onClick={() => beginLogin(true).catch(() => toast.error(t(messages.signInFailed)))}
              >
                <Plus /> <span>{t(messages.addAccount)}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                className={cn(drawerRow, 'text-destructive hover:text-destructive')}
                onClick={() => onSignOut('one')}
              >
                <LogOut />
                {/* Plain: the panel's head already names the account, and in
                    Korean the handle comes first, so truncating cut off the
                    words that say what the row does. */}
                <span className="truncate">{t(messages.signOut)}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            {others.length > 0 && (
              <SidebarMenuItem>
                <SidebarMenuButton className={cn(drawerRow, 'text-destructive hover:text-destructive')} onClick={() => onSignOut('all')}>
                  <LogOut />
                  <span className="truncate">{t(messages.signOutAll)}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
    </div>
  )
}

// A visitor's two ways in, stacked full width and shaped like New post, which
// takes their place once signed in. Creating an account leads while the
// server takes sign-ups; otherwise signing in is the only way in, and leads.
// The sign-up form is a server page, as Mastodon's is, so apps and links
// made for Mastodon reach the same one.
function SignedOutActions({
  registrationsOpen,
  className,
}: {
  registrationsOpen: boolean
  className?: string
}) {
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {registrationsOpen && (
        <Button size="lg" className="w-full rounded-full" onClick={() => window.location.assign('/auth/signup')}>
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

// A visitor's theme and language, kept in this browser. Signed in, both are
// rows of the account menu instead.
function VisitorPreferences() {
  return (
    <div className="flex items-center gap-2">
      <ModeToggle />
      <LanguageButton />
    </div>
  )
}

function DesktopRail({
  token,
  title,
  icon,
  account,
  registrationsOpen,
}: {
  token: string | null
  title: string
  icon: string | null
  account: MeAccount | null
  registrationsOpen: boolean
}) {
  const unread = useUnreadNotifications(token)
  const inviteCount = useAvailableInvites(token)
  const unreadMessages = useUnreadConversations(token)
  const shortcuts = useFeedShortcuts(token)
  const { rows, more } = useNav(token, unread, unreadMessages, account, inviteCount, shortcuts)
  const { pathname } = useLocation()
  const reclick = useReclickRefresh()

  return (
    <aside className="sidebar-frame">
      {/* Two halves, so that over the instance's background each can be a
          card of its own and the picture shows between them (styles.css). */}
      <div className="rail-nav">
        <ServerMark title={title} icon={icon} />

        <nav className="mt-5 flex flex-col gap-0.5">
          {rows.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={reclick(item.to)}
              className={({ isActive }) =>
                cn(
                  navLink,
                  (isActive || item.matchAlso?.(pathname)) && activeNavLink,
                )
              }
            >
              <item.icon className="size-5" /> {item.label}
              <InviteCount count={item.inviteCount} />
              {item.badge ? (
                <span className="ml-auto">
                  <Badge count={item.badge} />
                </span>
              ) : null}
            </NavLink>
          ))}
          {more.length > 0 && (
            // Where the right sidebar shows, it carries these instead. A row
            // like those above it, with only the nav's own 2px between; New
            // post stands apart below.
            <div className="rail-more">
              <MoreMenu
                items={more}
                className={(active) => cn(navLink, 'cursor-pointer outline-none', active && activeNavLink)}
              />
            </div>
          )}
          {sidebarLinks().length > 0 && (
            <div className="border-border mt-2 flex flex-col gap-0.5 border-t pt-2">
              <SiteLinks className={navLink} />
            </div>
          )}
          {token && (
            // 14px and the nav's 2px: New post stands 16px apart.
            <div className="mt-3.5">
              <ComposeActions token={token} />
            </div>
          )}
        </nav>

        {/* No server banner here, though Mastodon's signed-out sidebar shows
            one: with none uploaded the instance's thumbnail is eunha's own
            link-preview art, which read as out of place. The About page
            leads with it. */}
        {!token && <SignedOutActions registrationsOpen={registrationsOpen} className="mt-5" />}
      </div>

      {/* The account, or a visitor's theme and language, at the foot. Nothing
          else: About is a row above, and its page links the privacy policy.
          Signed in before the account has loaded, there is no card at all,
          rather than an empty one over the background. */}
      {(token ? account : true) && (
        <div className="rail-account mt-auto pt-4">
          {token && account ? <AccountCard account={account} /> : <VisitorPreferences />}
        </div>
      )}
    </aside>
  )
}

// The small-screen drawer: the shadcn Sidebar component, which renders inside a
// portaled Sheet that the header's avatar opens. Only rendered below `md`.
//
// Nothing is folded away here, as it is in the rail's More menu: a phone's
// drawer has the height for every place, so it lists them in three sections
// ruled apart — where you go, what you read, and the rest — with the
// account at the foot. The feeds name each list and followed hashtag, and say
// nothing of lists or hashtags while there are none (`empty-feeds-hidden`).
const drawerRow = 'h-11 gap-4 px-3 text-base [&>svg]:size-5'
const SHORTCUTS = 5

// The tab bar's pages; a member's own profile is one too (`TabBar`).
const MEMBER_ROOTS = ['/', '/explore', '/search', '/notifications', '/messages']
const VISITOR_ROOTS = ['/', '/explore', '/about']

// The drawer's panel, while a change of language remounts it open.
let carriedDrawer: 'places' | 'account' | null = null

function MobileDrawer({
  token,
  title,
  icon,
  account,
  registrationsOpen,
}: {
  token: string | null
  title: string
  icon: string | null
  account: MeAccount | null
  registrationsOpen: boolean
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
  const { rows, more } = useNav(token, unread, unreadMessages, account, inviteCount, shortcuts)
  const close = () => setOpenMobile(false)
  const reclick = useReclickRefresh()
  // A back swipe closes the drawer rather than leaving the page under it.
  useBackDismiss(openMobile, close)
  // On the pages the tab bar leads to, which nothing leads back from, a swipe
  // right opens the drawer, as on X. A timeline's later tabs go to the tab
  // before instead (`TimelineTabs`).
  const ownProfile = token && account ? [`/@${account.acct}`] : []
  const roots = token ? [...MEMBER_ROOTS, ...ownProfile] : VISITOR_ROOTS
  useSwipe(!openMobile && roots.includes(location.pathname), (direction) => {
    if (direction === 'right') setOpenMobile(true)
  })
  // Which of the drawer's two panels shows: the places, or the account panel
  // the profile header's button slides over to. It opens on the places.
  const [panel, setPanel] = useState<'places' | 'account'>('places')
  // Back from the account panel the places slide in from the left, as the
  // panel slid in from the right; opened afresh, the drawer just opens.
  const [cameBack, setCameBack] = useState(false)
  useEffect(() => {
    if (openMobile) carriedDrawer = null
    else if (!carriedDrawer) {
      setPanel('places')
      setCameBack(false)
    }
  }, [openMobile])
  // Open across a change of language, on the panel it was on.
  const openRef = useRef({ open: openMobile, panel })
  openRef.current = { open: openMobile, panel }
  useEffect(() => {
    // The remounted drawer renders before the one it replaces has carried
    // its panel over, so it takes the panel up here.
    if (carriedDrawer) {
      setPanel(carriedDrawer)
      setOpenMobile(true)
    }
    return () => {
      if (isLanguageRemount() && openRef.current.open) carriedDrawer = openRef.current.panel
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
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

  const all = [...rows, ...more]
  const profile = account ? `/@${account.acct}` : null
  const isFeed = (to: string) => to === '/local' || to === '/public'
  const isOther = (to: string) => ['/about', '/invites', '/admin'].includes(to)
  const main: NavItem[] = [
    // The member's own profile leads, under their name; the rest follows.
    ...all.filter((item) => item.to === profile),
    ...all.filter(
      (item) => !isFeed(item.to) && !isOther(item.to) && item.to !== profile &&
        item.to !== '/lists' && item.to !== '/followed_tags',
    ),
    ...(token && hasScheduled ? [{ to: '/scheduled', icon: Clock, label: t(messages.scheduled) }] : []),
  ]
  const feeds: NavItem[] = [
    ...all.filter((item) => isFeed(item.to)),
    ...shortcuts.lists.slice(0, SHORTCUTS).map((list) => ({ to: `/lists/${list.id}`, icon: List, label: list.title })),
    ...(shortcuts.lists.length > SHORTCUTS ? [{ to: '/lists', end: true, icon: List, label: t(messages.allLists) }] : []),
    ...shortcuts.tags.slice(0, SHORTCUTS).map((tag) => ({ to: `/tags/${encodeURIComponent(tag.name)}`, icon: Hash, label: `#${tag.name}` })),
    ...(shortcuts.tags.length > SHORTCUTS ? [{ to: '/followed_tags', icon: Hash, label: t(messages.allTags) }] : []),
  ]
  // About, Invite people and Moderation: the server's, not the member's, so
  // they sit apart at the foot, under the server's name.
  const other: NavItem[] = all.filter((item) => isOther(item.to))

  const section = (items: NavItem[], label?: string, extra?: ReactNode) => (
    <SidebarGroup className="py-1">
      {label && <SidebarGroupLabel>{label}</SidebarGroupLabel>}
      <SidebarMenu>
        {items.map((item) => (
          <SidebarMenuItem key={item.to}>
            <SidebarMenuButton
              className={drawerRow}
              isActive={isCurrent(item, location.pathname)}
              onClick={follow(item.to)}
              render={<NavLink to={item.to} end={item.end} />}
            >
              <item.icon />
              <span className="truncate">{item.label}</span>
              <InviteCount count={item.inviteCount} />
              {item.badge ? <Badge count={item.badge} /> : null}
            </SidebarMenuButton>
          </SidebarMenuItem>
        ))}
        {extra}
      </SidebarMenu>
    </SidebarGroup>
  )
  const links = sidebarLinks()
  const sections = [
    main.length > 0 && section(main),
    feeds.length > 0 && section(feeds, t(messages.feeds)),
    links.length > 0 && (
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
    ),
  ].filter(Boolean)

  if (panel === 'account' && token && account) {
    return (
      <Sidebar>
        <DrawerAccountPanel
          account={account}
          onBack={() => {
            setPanel('places')
            setCameBack(true)
          }}
          onFollow={follow}
          onSignOut={signOutFromDrawer}
        />
      </Sidebar>
    )
  }

  return (
    <Sidebar>
      <div className="drawer-places flex min-h-0 flex-1 flex-col" data-came-back={cameBack || undefined}>
      <SidebarHeader>
        {token && account ? (
          <DrawerProfile account={account} onNavigate={close} onOpenAccount={() => setPanel('account')} />
        ) : (
          <ServerMark title={title} icon={icon} onNavigate={close} />
        )}
      </SidebarHeader>
      {token && <SidebarSeparator className="bg-border mx-3 my-1 shrink-0" />}
      <SidebarContent className="gap-0">
        {sections.map((part, index) => (
          <div key={index}>
            {index > 0 && <SidebarSeparator className="bg-border mx-3 my-1" />}
            {part}
          </div>
        ))}
      </SidebarContent>
      {(other.length > 0 || !token || account) && (
        <SidebarFooter className="bg-muted/50 gap-2 border-t p-0 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
          {/* Settings sits with About and the rest at the foot too, so it
              takes no trip to the account panel. Signing out is only there. */}
          {(other.length > 0 || (token && account)) &&
            section(other, title || undefined, token && account && (
              <>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    className={drawerRow}
                    isActive={location.pathname === '/settings' || location.pathname.startsWith('/settings/')}
                    onClick={follow('/settings')}
                    render={<NavLink to="/settings" />}
                  >
                    <Settings />
                    <span className="truncate">{t(messages.settings)}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                {installKind && (
                  <SidebarMenuItem>
                    <SidebarMenuButton className={drawerRow} onClick={installFromDrawer}>
                      <Download />
                      <span className="truncate">{t(messages.installApp)}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )}
              </>
            ))}
          {!token && (
            <div className="flex flex-col gap-3 px-2 pb-1">
              <SignedOutActions registrationsOpen={registrationsOpen} />
              <VisitorPreferences />
            </div>
          )}
        </SidebarFooter>
      )}
      </div>
    </Sidebar>
  )
}

// What opens the drawer: the member's own avatar, as on X's phone app, where
// the drawer is "you" and everything that is yours. A visitor, who has none,
// gets the usual three lines.
function DrawerButton({ account }: { account: MeAccount | null }) {
  const intl = useIntl()
  const { toggleSidebar } = useSidebar()
  return (
    <button
      type="button"
      onClick={toggleSidebar}
      aria-label={intl.formatMessage(messages.openMenu)}
      // 32px on the content margin, and a 40px target around it.
      className="focus-visible:ring-ring relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none after:absolute after:-inset-1 focus-visible:ring-2"
    >
      {account ? (
        <Avatar className="size-8">
          <AvatarImage src={account.avatarStatic ?? account.avatar} alt="" />
          <AvatarFallback>{account.displayName.slice(0, 1).toUpperCase()}</AvatarFallback>
        </Avatar>
      ) : (
        <Menu className="size-6" />
      )}
    </button>
  )
}

// A phone's tab bar, signed in: the places people go most, with the unread
// counts on Notifications and Messages, so a new one shows without opening
// the menu. Its rows are the rail's own (`useNav`); the rest — More, lists,
// invites, administration, settings — stay in the menu behind the header's
// button. Fixed to the foot of the screen; `--tab-bar-height` (styles.css)
// keeps the page, sticky composers and toasts clear of it.
function TabBar({ token, account }: { token: string; account: MeAccount | null }) {
  const unread = useUnreadNotifications(token)
  const unreadMessages = useUnreadConversations(token)
  // Invites have no tab, so there is nothing to ask the server about them.
  const { rows } = useNav(token, unread, unreadMessages, account, { count: null, hasAvailable: false })
  const { pathname } = useLocation()
  const reclick = useReclickRefresh()
  const profile = account ? `/@${account.acct}` : null
  const tabs = rows.filter((item) =>
    ['/', '/explore', '/search', '/notifications', '/messages', profile].includes(item.to),
  )

  return (
    <nav className="tab-bar bg-background fixed inset-x-0 bottom-0 z-30 flex border-t px-1 pb-[env(safe-area-inset-bottom)] md:hidden">
      {tabs.map((item) => {
        const current = isCurrent(item, pathname)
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
  icon: string | null
  account: MeAccount | null
  registrationsOpen: boolean
  tabs?: ReactNode
}) {
  const header = useMobileHeaderHeight()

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
    <header ref={header} className={cn('mobile-header grid grid-cols-[1fr_auto_1fr] items-center gap-x-2 pt-2 md:hidden', tabs ? '' : 'border-b pb-2')}>
      <div className="flex items-center">
        <DrawerButton account={token ? account : null} />
      </div>
      <Link to="/" aria-label={title} title={title} className="flex min-w-0 items-center justify-center no-underline">
        {icon ? (
          <img src={icon} alt="" className="size-8 rounded-lg object-cover" />
        ) : (
          <span className="max-w-[45vw] truncate text-lg font-semibold">{title}</span>
        )}
      </Link>
      <div className="flex items-center justify-end gap-1">
        {!token && (
          // One way in fits beside the icon; the drawer has both.
          <Button
            size="sm"
            onClick={() => (registrationsOpen ? window.location.assign('/auth/signup') : beginLogin())}
          >
            {registrationsOpen ? <UserPlus /> : <LogIn />}
            <FormattedMessage {...(registrationsOpen ? messages.createAccount : messages.signIn)} />
          </Button>
        )}
      </div>
      {/* 8px under the avatar row, as above it: flush, a tab's hover
          ground ran straight into the avatar and the icon. */}
      {tabs && <div className="col-span-3 -mx-3 mt-2">{tabs}</div>}
    </header>
  )
}

// A phone's New post: a round pencil button floating over the page's
// bottom-right corner, just above the tab bar, where a thumb finds it, as on
// X's phone app. A page that is a composer (sharing) or has one at the foot
// of the screen (a private conversation's message box) turns it off.
function ComposeFab() {
  const { openCompose } = useComposeModal()
  const intl = useIntl()
  return (
    <Button
      onClick={() => openCompose()}
      aria-label={intl.formatMessage(messages.newPost)}
      title={intl.formatMessage(messages.newPost)}
      className="compose-fab fixed right-4 bottom-[calc(var(--tab-bar-height)+1rem)] z-30 size-14 rounded-full shadow-lg md:hidden [&_svg:not([class*='size-'])]:size-6"
    >
      <PenLine />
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
}: {
  token: string | null
  title: string
  icon: string | null
  account: MeAccount | null
  registrationsOpen: boolean
  tabs?: ReactNode
  compose: boolean
}) {
  const { isMobile } = useSidebar()
  const wide = useRightSidebar()
  const access = liveFeedAccess()

  return (
    <>
      {wide && (
        <RightSidebar
          token={token}
          local={canViewFeed(!!token, account, access.local)}
          federated={canViewFederated(!!token, account)}
        />
      )}
      <DesktopRail
        token={token}
        title={title}
        icon={icon}
        account={account}
        registrationsOpen={registrationsOpen}
      />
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
      {isMobile && <PullToRefresh />}
      {isMobile && token && <TabBar token={token} account={account} />}
      {isMobile && token && compose && <ComposeFab />}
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
// off leaves out the phone's floating New post, for a page that has a
// composer of its own.
export function TopBar({ title, tabs, compose = true }: { title?: string; tabs?: ReactNode; compose?: boolean }) {
  const token = getToken()
  const [instance, setInstance] = useState(getCachedInstance)
  const [account, setAccount] = useState<MeAccount | null>(() => getMeAccount())
  const registrationsOpen = instance?.registrations.enabled ?? false
  // `icon` is a list of sizes; the largest still fits the 36px box.
  const icons = instance?.icon as { src?: string }[] | undefined
  const icon = icons?.at(-1)?.src ?? null
  const siteTitle = instance?.title ?? serverTitle ?? ''
  // As the server writes it: the page's title before the site's.
  const documentTitle = title && siteTitle ? `${title} - ${siteTitle}` : (title ?? siteTitle)

  useEffect(() => {
    let cancelled = false
    getInstance()
      .then((instance) => {
        if (!cancelled) setInstance(instance)
      })
      .catch(() => {})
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

    return () => {
      cancelled = true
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
      />
    </SidebarProvider>
  )
}
