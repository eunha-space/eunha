import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { refreshPage } from '@/lib/refresh.ts'
import {
  Bell,
  Bookmark,
  Clock,
  CircleUser,
  Compass,
  Globe,
  Hash,
  MessageCircle,
  Home,
  Info,
  List,
  LogIn,
  LogOut,
  MoreHorizontal,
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
import { getCachedInstance, getInstance } from '../api.ts'
import { beginLogin, getSavedAccounts, getToken, logout, switchAccount } from '../auth.ts'
import { clearMe, getMeAccount, loadMe, type MeAccount } from '../me.ts'
import { Button, buttonVariants } from '@/components/ui/button.tsx'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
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
import { LanguageButton, LanguageSubmenu } from '@/components/language-menu.tsx'
import { useComposeModal } from '@/components/compose-modal.tsx'
import { useAvailableInvites } from '../hooks/use-available-invites.ts'
import { useUnreadConversations } from '../hooks/use-unread-conversations.ts'
import { useHasScheduled } from '../hooks/use-has-scheduled.ts'
import { useOpenRegistrations } from '../hooks/use-open-registrations.ts'
import { useUnreadNotifications } from '../hooks/use-unread-notifications.ts'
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
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar.tsx'
import { cn } from '@/lib/utils.ts'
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
  local: { id: 'mastodon.admin.accounts.location.local', defaultMessage: 'Local' },
  federated: { id: 'eunha.navigation.federated', defaultMessage: 'Federated' },
  lists: { id: 'column.lists', defaultMessage: 'Lists' },
  followedTags: { id: 'search_results.hashtags', defaultMessage: 'Hashtags' },
  saved: { id: 'eunha.tabs_bar.saved', defaultMessage: 'Saved' },
  scheduled: { id: 'eunha.scheduled.title', defaultMessage: 'Scheduled posts' },
  invitePeople: { id: 'mastodon.invites.title', defaultMessage: 'Invite people' },
  moderation: { id: 'navigation_bar.administration', defaultMessage: 'Administration' },
  about: { id: 'column.about', defaultMessage: 'About' },
  footerAbout: { id: 'footer.about', defaultMessage: 'About' },
  more: { id: 'eunha.navigation_bar.more', defaultMessage: 'More' },
  morePlaces: { id: 'eunha.navigation.more_places', defaultMessage: 'More places' },
  newPost: { id: 'tabs_bar.publish', defaultMessage: 'New post' },
  poweredBy: { id: 'eunha.navigation.powered_by', defaultMessage: 'powered by eunha' },
  openMenu: { id: 'eunha.navigation.open_menu', defaultMessage: 'Open menu' },
  unread: { id: 'notifications.unread_with_count', defaultMessage: '{count} unread' },
  inviteCount: {
    id: 'eunha.navigation.invite_count',
    defaultMessage: '{count} available single-use invite links',
  },
  accountMenu: { id: 'eunha.account_menu.label', defaultMessage: 'Account menu' },
  addAccount: { id: 'eunha.account_menu.add_account', defaultMessage: 'Add account' },
  signInFailed: { id: 'eunha.account_menu.sign_in_failed', defaultMessage: 'Could not start sign-in' },
  profile: { id: 'eunha.account_menu.profile', defaultMessage: 'Profile' },
  settings: { id: 'tabs_bar.settings', defaultMessage: 'Settings' },
  signOutOf: { id: 'eunha.account_menu.sign_out_of', defaultMessage: 'Sign out @{acct}' },
  switchAccount: { id: 'eunha.account_menu.switch_account', defaultMessage: 'Switch account' },
  signIn: { id: 'sign_in_banner.sign_in', defaultMessage: 'Sign in' },
  createAccount: { id: 'sign_in_banner.create_account', defaultMessage: 'Create account' },
})

type IconType = React.ComponentType<{ className?: string }>
type NavItem = {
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
 * `local_live_feed_access` and `remote_live_feed_access`, from the instance
 * the top bar last loaded.
 */
function liveFeedAccess(): { local?: string; remote?: string } {
  const configuration = getCachedInstance()?.configuration as
    | { timelinesAccess?: { liveFeeds?: { local?: string; remote?: string } } }
    | undefined
  return configuration?.timelinesAccess?.liveFeeds ?? {}
}

/**
 * Mastodon's `trendsEnabled`, from the `Setting.trends` the server writes into
 * the page, which the server also writes as off while nothing is allowed to
 * trend. A page without it (the dev server's) counts as on.
 */
function trendsEnabled(): boolean {
  return document.querySelector<HTMLMetaElement>('meta[name="trends-enabled"]')?.content !== 'false'
}

// A run of rows in the rail. Signed in, the `more` group is not rows but the
// More menu, which the rail draws above New post.
type NavGroup = { id?: 'more'; items: NavItem[] }

function useNavGroups(
  token: string | null,
  unread: number,
  unreadMessages: number,
  account: MeAccount | null,
  invites: { count: number | null; hasAvailable: boolean },
): NavGroup[] {
  const intl = useIntl()
  const t = intl.formatMessage
  const openRegistrations = useOpenRegistrations()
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
  const federated: NavItem[] = canViewFeed(!!token, account, access.remote)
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
    // rather than offering Search instead (`no-search-for-visitors`).
    return [
      {
        items: [
          // Signed out, "/" *is* the local timeline, so that row owns both paths.
          ...(local
            ? [{ to: '/local', icon: Users, label: t(messages.local), matchAlso: (p: string) => p === '/' }]
            : []),
          ...federated,
          ...(trends ? [explore] : []),
          { to: '/about', icon: Info, label: t(messages.about) },
        ],
      },
    ]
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
  const groups: NavGroup[] = [
    // Where you go most, in the order you go there: your timeline, finding
    // things, what is waiting for you, and what is yours.
    {
      items: [
        { to: '/', end: true, icon: Home, label: t(messages.home) },
        explore,
        { to: '/notifications', icon: Bell, label: t(messages.notifications), badge: unread },
        { to: '/messages', icon: MessageCircle, label: t(messages.messages), badge: unreadMessages },
        { to: '/bookmarks', icon: Bookmark, label: t(messages.saved) },
        ...(account
          ? [{ to: `/@${account.acct}`, icon: CircleUser, label: t(messages.profile) }]
          : []),
        { to: '/about', icon: Info, label: t(messages.about) },
        // Shown only while there are invites to give, with their count.
        // With open registrations an invite admits no one who could not sign
        // up anyway, so the entry goes, for staff too.
        ...(openRegistrations !== true && (invites.hasAvailable || moderation.length > 0) ? [{
          to: '/invites', icon: Ticket,
          label: t(messages.invitePeople), inviteCount: invites.count,
        }] : []),
      ],
    },
    // Staff tools, set apart from the member's own rows.
    { items: moderation },
    // The rest, folded into More above New post: searching and the other
    // timelines.
    {
      id: 'more',
      items: [
        ...(trends ? [{ to: '/search', icon: Search, label: t(messages.search) }] : []),
        ...(local ? [{ to: '/local', icon: Users, label: t(messages.local) }] : []),
        ...federated,
        { to: '/lists', icon: List, label: t(messages.lists), matchAlso: (path) => path.startsWith('/lists/') },
        { to: '/followed_tags', icon: Hash, label: t(messages.followedTags) },
      ],
    },
  ]
  return groups.filter((group) => group.items.length > 0)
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

// The server's name leads, not the software's. Mastodon 5.0 demotes its own
// logo so an instance reads as itself with a "powered by" line underneath;
// eunha has always shown the instance title here, and this gives it the weight
// that decision implies.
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
      <span className="min-w-0">
        <span className="block truncate text-lg font-semibold">{title}</span>
        <span className="text-muted-foreground block text-xs">
          <FormattedMessage {...messages.poweredBy} />
        </span>
      </span>
    </Link>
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
          <span className="truncate">@{account.acct}</span>
        </DropdownMenuItem>
      ))}
    </DropdownMenuGroup>
  )
}

// Everything about the signed-in person, in one card at the foot of the rail:
// who you are, and the menu that used to be four separate controls.
function AccountCard({
  account,
  onNavigate,
}: {
  account: MeAccount
  onNavigate?: () => void
}) {
  const intl = useIntl()
  const cardRef = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  // An account cached before the still avatar was stored has none to show
  // until `loadMe` fills it in, and the animated one is not shown in its place.
  const avatar = useAnimatedImage(
    account.avatarStatic === undefined ? null : account.avatar,
    account.avatarStatic,
  )
  return (
    // While the menu is open the card squares its top corners and takes the
    // menu's surface, so the two read as one panel grown up out of the card
    // (see `.account-menu` in styles.css).
    // The whole card is the menu's button: Profile is the menu's first row,
    // and a rail row of its own.
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger
        ref={cardRef}
        data-menu-open={menuOpen || undefined}
        aria-label={intl.formatMessage(messages.accountMenu)}
        className="account-card hover:bg-muted/60 focus-visible:ring-ring flex w-full cursor-pointer items-center gap-2 rounded-lg border p-2 text-left outline-none focus-visible:ring-2"
      >
        <Avatar className="size-8" {...avatar.hover}>
          <AvatarImage src={avatar.src} alt="" />
          <AvatarFallback>
            {account.displayName.slice(0, 1).toUpperCase()}
          </AvatarFallback>
        </Avatar>
        <span className="min-w-0 flex-1">
          <DisplayName
            account={{ displayName: account.displayName, username: account.acct, emojis: account.emojis }}
            className="block truncate text-sm font-medium"
          />
          <span className="text-muted-foreground block truncate text-xs">
            @{account.acct}
          </span>
        </span>
        <MoreHorizontal className="text-muted-foreground mx-2 size-5 shrink-0" />
      </DropdownMenuTrigger>
        <DropdownMenuContent
          anchor={cardRef}
          side="top"
          align="center"
          sideOffset={-1}
          className="account-menu"
        >
          <DropdownMenuItem render={<Link to={`/@${account.acct}`} onClick={onNavigate} />}>
            <CircleUser /> <FormattedMessage {...messages.profile} />
          </DropdownMenuItem>
          <DropdownMenuItem render={<Link to="/settings" onClick={onNavigate} />}>
            <Settings /> <FormattedMessage {...messages.settings} />
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <ThemeMenuRow />
          <LanguageSubmenu />
          <DropdownMenuSeparator />
          <OtherAccounts current={account.id} />
          <DropdownMenuItem onClick={() => beginLogin(true).catch(() => toast.error(intl.formatMessage(messages.signInFailed)))}>
            <Plus /> <FormattedMessage {...messages.addAccount} />
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onClick={async () => {
              await logout()
              clearMe()
              location.assign('/')
            }}
          >
            <LogOut />
            <span className="truncate">
              <FormattedMessage {...messages.signOutOf} values={{ acct: account.acct }} />
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
    </DropdownMenu>
  )
}

// The server's name and its About page, under everything else. Signed in it
// is inset to line up with the account card's avatar; signed out, with the
// edge of the controls above it.
function RailFooter({
  domain,
  inset = true,
  onNavigate,
}: {
  domain: string
  inset?: boolean
  onNavigate?: () => void
}) {
  return (
    <p className={cn('text-muted-foreground flex flex-wrap items-center gap-x-2 text-xs', inset && 'px-2')}>
      <span className="truncate">{domain}</span>
      <Link to="/about" onClick={onNavigate} className="no-underline hover:underline">
        <FormattedMessage {...messages.footerAbout} />
      </Link>
    </p>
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
  domain,
  icon,
  account,
  registrationsOpen,
}: {
  token: string | null
  title: string
  domain: string
  icon: string | null
  account: MeAccount | null
  registrationsOpen: boolean
}) {
  const unread = useUnreadNotifications(token)
  const inviteCount = useAvailableInvites(token)
  const unreadMessages = useUnreadConversations(token)
  const navGroups = useNavGroups(token, unread, unreadMessages, account, inviteCount)
  const { pathname } = useLocation()
  const reclick = useReclickRefresh()

  return (
    <aside className="sidebar-frame">
      <ServerMark title={title} icon={icon} />

      <nav className="mt-5 flex flex-col gap-0.5">
        {navGroups.map((group, index) =>
          group.id === 'more' ? (
            <div key="more" className="flex flex-col">
              {/* Where the right sidebar shows, it carries these instead.
                  A row like those above it, with only the nav's own 2px
                  between; New post stands apart below. */}
              <div className="rail-more">
              <MoreMenu
                items={group.items}
                className={(active) => cn(navLink, 'cursor-pointer outline-none', active && activeNavLink)}
              />
              </div>
              {token && (
                <div className="mt-4">
                  <ComposeActions token={token} />
                </div>
              )}
            </div>
          ) : (
            <div
              key={index}
              role="group"
              className={cn('flex flex-col gap-0.5', index > 0 && 'mt-4')}
            >
              {group.items.map((item) => (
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
            </div>
          ),
        )}
      </nav>

      {/* No server banner here, though Mastodon's signed-out sidebar shows
          one: with none uploaded the instance's thumbnail is eunha's own
          link-preview art, which read as out of place. The About page
          leads with it. */}
      {!token && <SignedOutActions registrationsOpen={registrationsOpen} className="mt-5" />}

      <div className="mt-auto flex flex-col gap-3 pt-4">
        {token && account ? <AccountCard account={account} /> : !token && <VisitorPreferences />}
        <RailFooter domain={domain} inset={!!token} />
      </div>
    </aside>
  )
}

// The small-screen drawer: the shadcn Sidebar component, which renders inside a
// portaled Sheet toggled by `SidebarTrigger`. Only rendered below `xl`.
function MobileDrawer({
  token,
  title,
  domain,
  icon,
  account,
  registrationsOpen,
}: {
  token: string | null
  title: string
  domain: string
  icon: string | null
  account: MeAccount | null
  registrationsOpen: boolean
}) {
  const { setOpenMobile } = useSidebar()
  const location = useLocation()
  const unread = useUnreadNotifications(token)
  const inviteCount = useAvailableInvites(token)
  const unreadMessages = useUnreadConversations(token)
  const navGroups = useNavGroups(token, unread, unreadMessages, account, inviteCount)
  const close = () => setOpenMobile(false)
  const reclick = useReclickRefresh()

  return (
    <Sidebar>
      <SidebarHeader>
        <ServerMark title={title} icon={icon} onNavigate={close} />
      </SidebarHeader>
      <SidebarContent>
        {navGroups.map((group, index) =>
          group.id === 'more' ? (
            <SidebarGroup key="more" className="gap-3">
              <SidebarMenu>
                <SidebarMenuItem>
                  <MoreMenu
                    items={group.items}
                    onNavigate={close}
                    className={(active) =>
                      cn(
                        'hover:bg-sidebar-accent hover:text-sidebar-accent-foreground flex h-8 w-full items-center gap-2 rounded-md p-2 text-left text-sm outline-none [&>svg]:size-4',
                        active && 'bg-sidebar-accent text-sidebar-accent-foreground font-medium',
                      )
                    }
                  />
                </SidebarMenuItem>
              </SidebarMenu>
              {token && <ComposeActions token={token} onNavigate={close} />}
            </SidebarGroup>
          ) : (
            <SidebarGroup key={index}>
              <SidebarMenu>
                {group.items.map((item) => (
                  <SidebarMenuItem key={item.to}>
                    <SidebarMenuButton
                      isActive={isCurrent(item, location.pathname)}
                      onClick={(event) => {
                        reclick(item.to)(event)
                        close()
                      }}
                      render={<NavLink to={item.to} end={item.end} />}
                    >
                      <item.icon />
                      <span>{item.label}</span>
                      <InviteCount count={item.inviteCount} />
                      {item.badge ? <Badge count={item.badge} /> : null}
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroup>
          ),
        )}
      </SidebarContent>
      <SidebarFooter>
        <div className="flex flex-col gap-3">
          {token && account ? (
            <AccountCard account={account} onNavigate={close} />
          ) : (
            !token && (
              <>
                <SignedOutActions registrationsOpen={registrationsOpen} />
                <VisitorPreferences />
              </>
            )
          )}
          <RailFooter domain={domain} inset={!!token} onNavigate={close} />
        </div>
      </SidebarFooter>
    </Sidebar>
  )
}

function MobileHeader({
  token,
  title,
  registrationsOpen,
}: {
  token: string | null
  title: string
  registrationsOpen: boolean
}) {
  const { openCompose } = useComposeModal()
  const intl = useIntl()

  return (
    // Even padding rather than the old `pb-2` with none above: the bar's rule
    // sits directly on the column header's below it, and a row taller on one
    // side than the other reads as a mistake once there is nothing between
    // them. `.mobile-header` supplies the horizontal half — see styles.css,
    // which explains why it cannot simply be `px-3` here.
    <header className="mobile-header flex items-center gap-2 border-b py-2 md:hidden">
      <SidebarTrigger aria-label={intl.formatMessage(messages.openMenu)} />
      <Link to="/" className="min-w-0 truncate text-lg font-semibold no-underline">
        {title}
      </Link>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {token ? (
          <Button size="sm" onClick={() => openCompose()}>
            <PenLine /> <FormattedMessage {...messages.newPost} />
          </Button>
        ) : (
          <>
            {registrationsOpen && (
              <Button size="sm" onClick={() => window.location.assign('/auth/signup')}>
                <UserPlus /> <FormattedMessage {...messages.createAccount} />
              </Button>
            )}
            <Button
              variant={registrationsOpen ? 'ghost' : 'default'}
              size="sm"
              onClick={() => beginLogin()}
            >
              <LogIn /> <FormattedMessage {...messages.signIn} />
            </Button>
          </>
        )}
      </div>
    </header>
  )
}

function TopBarInner({
  token,
  title,
  domain,
  icon,
  account,
  registrationsOpen,
}: {
  token: string | null
  title: string
  domain: string
  icon: string | null
  account: MeAccount | null
  registrationsOpen: boolean
}) {
  const { isMobile } = useSidebar()
  const wide = useRightSidebar()
  const access = liveFeedAccess()

  return (
    <>
      {wide && (
        <RightSidebar
          token={token}
          domain={domain}
          local={canViewFeed(!!token, account, access.local)}
          federated={canViewFeed(!!token, account, access.remote)}
        />
      )}
      <DesktopRail
        token={token}
        title={title}
        domain={domain}
        icon={icon}
        account={account}
        registrationsOpen={registrationsOpen}
      />
      <MobileHeader
        token={token}
        title={title}
        registrationsOpen={registrationsOpen}
      />
      {/* Below `xl` the Sidebar renders as a Sheet drawer; above it the
          DesktopRail handles navigation, so skip the component's own rail. */}
      {isMobile && (
        <MobileDrawer
          token={token}
          title={title}
          domain={domain}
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
// header always name the server.
export function TopBar({ title }: { title?: string }) {
  const token = getToken()
  const [instance, setInstance] = useState(getCachedInstance)
  const [account, setAccount] = useState<MeAccount | null>(() => getMeAccount())
  const registrationsOpen = instance?.registrations.enabled ?? false
  const domain = instance?.domain ?? ''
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
    <SidebarProvider className="block min-h-0 w-full">
      <TopBarInner
        token={token}
        title={siteTitle}
        domain={domain}
        icon={icon}
        account={account}
        registrationsOpen={registrationsOpen}
      />
    </SidebarProvider>
  )
}
