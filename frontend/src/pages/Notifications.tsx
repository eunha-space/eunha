import { useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { EmptyNote, FeedError, SignInNote } from '@/components/page-notes.tsx'
import { AccountLink } from '@/components/account-hover-card.tsx'
import {
  AtSign,
  Bell,
  ChevronRight,
  Flag,
  Gavel,
  Heart,
  Pencil,
  Repeat2,
  Reply,
  UserPlus,
  UserX,
} from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { getNotifications, markNotificationsRead } from '../api.ts'
import { getToken } from '../auth.ts'
import { getMeId } from '../me.ts'
import { can } from '../admin-api.ts'
import { useMyPermissions } from '../hooks/use-my-permissions.ts'
import { useInfiniteFeed } from '../hooks/use-infinite-feed.ts'
import { useStreamingSubscription } from '../hooks/use-streaming-subscription.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { PageHeader } from '@/components/page-header.tsx'
import { HeadingTabs } from '@/components/heading-tabs.tsx'
import { tabsFloor } from '@/components/profile-tabs.tsx'
import { TimelinePager } from '@/components/timeline-pager.tsx'
import { isIos } from '@/lib/install.ts'
import { PeekContext } from '@/lib/resume.ts'
import { PushPrompt } from '@/components/push-prompt.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { useComposeModal } from '@/components/compose-modal.tsx'
import { FollowRequestActions } from '@/components/follow-request-actions.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { Card, CardContent } from '@/components/ui/card.tsx'
import { Button } from '@/components/ui/button.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { groupNotifications, type NotificationGroup } from '@/lib/notification-groups.ts'
import { openedNotifications } from '@/lib/known.ts'
import { cn } from '@/lib/utils.ts'
import { useTurnedOn } from '@/lib/motion.ts'
import { DisplayName } from '@/components/emoji.tsx'
import { Handle } from '@/components/handle.tsx'
import { NotificationsSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'
import { FormattedMessage } from 'react-intl'

/**
 * What a `status` notification's post is, when it is not just a new post. The
 * server sends one for a reply to or quote of a post that mentions the reader,
 * as well as for the posts of an account they asked to hear from, which never
 * include its replies to others.
 */
type PostKind = 'reply' | 'own_reply' | 'quote'

function postKind(n: mastodon.v1.Notification): PostKind | undefined {
  if (n.type !== 'status' || !n.status) return undefined
  const { status } = n
  if (status.inReplyToId) {
    // One to their own post may be either; the words are true of both.
    return status.inReplyToAccountId === status.account.id ? 'own_reply' : 'reply'
  }
  const quoted = status.quote && 'quotedStatus' in status.quote ? status.quote.quotedStatus : null
  return quoted?.mentions.some((mention) => mention.id === getMeId()) ? 'quote' : undefined
}

function iconFor(type: string, kind?: PostKind): ReactNode {
  if (kind) return kind === 'quote' ? <Repeat2 className="size-4" /> : <Reply className="size-4" />
  switch (type) {
    case 'mention':
      return <AtSign className="size-4" />
    case 'reblog':
    case 'quote':
      return <Repeat2 className="size-4" />
    case 'favourite':
      return <Heart className="size-4" />
    case 'follow':
    case 'follow_request':
    case 'admin.sign_up':
      return <UserPlus className="size-4" />
    case 'update':
    case 'quoted_update':
      return <Pencil className="size-4" />
    case 'admin.report':
      return <Flag className="size-4" />
    default:
      return <Bell className="size-4" />
  }
}

function AccountName({ account }: { account: mastodon.v1.Account }) {
  return (
    <AccountLink
      account={account}
      // Over the link to the group's page, which its header is stretched with.
      className="text-foreground relative z-1 font-medium no-underline hover:underline"
    >
      <DisplayName account={account} />
    </AccountLink>
  )
}

/**
 * What happened, as a sentence that names who did it. Several people are
 * named as X names them: both of two, and the newest and how many others of
 * more ("A and 3 others"), their faces above showing the rest.
 */
function Sentence({ type, kind, accounts }: { type: string; kind?: PostKind; accounts: mastodon.v1.Account[] }) {
  const name = <AccountName account={accounts[0]} />
  if (accounts.length > 1) {
    const values = { name, second: <AccountName account={accounts[1]} />, others: accounts.length - 1 }
    switch (type) {
      case 'reblog':
        return <FormattedMessage id='eunha.notifications.group.reblog' defaultMessage='{others, plural, =1 {{name} and {second} reposted your post} other {{name} and # others reposted your post}}' values={values} />
      case 'favourite':
        return <FormattedMessage id='eunha.notifications.group.favourite' defaultMessage='{others, plural, =1 {{name} and {second} liked your post} other {{name} and # others liked your post}}' values={values} />
      case 'follow':
        return <FormattedMessage id='eunha.notifications.group.follow' defaultMessage='{others, plural, =1 {{name} and {second} followed you} other {{name} and # others followed you}}' values={values} />
      case 'admin.sign_up':
        return <FormattedMessage id='eunha.notifications.group.sign_up' defaultMessage='{others, plural, =1 {{name} and {second} signed up} other {{name} and # others signed up}}' values={values} />
    }
  }
  switch (kind) {
    case 'reply':
      return <FormattedMessage id='eunha.notifications.mentioned_post_reply' defaultMessage='{name} replied to a post you’re mentioned in' values={{ name }} />
    case 'own_reply':
      return <FormattedMessage id='eunha.notifications.own_reply' defaultMessage='{name} replied to their own post' values={{ name }} />
    case 'quote':
      return <FormattedMessage id='eunha.notifications.mentioned_post_quote' defaultMessage='{name} quoted a post you’re mentioned in' values={{ name }} />
  }
  switch (type) {
    case 'mention':
      return <FormattedMessage id='notification.mentioned_you' defaultMessage='{name} mentioned you' values={{ name }} />
    case 'reblog':
      return <FormattedMessage id='notification.reblog' defaultMessage='{name} reposted your post' values={{ name }} />
    case 'quote':
      return <FormattedMessage id='notification.label.quote' defaultMessage='{name} quoted your post' values={{ name }} />
    case 'favourite':
      return <FormattedMessage id='notification.favourite' defaultMessage='{name} liked your post' values={{ name }} />
    case 'follow':
      return <FormattedMessage id='notification.follow' defaultMessage='{name} followed you' values={{ name }} />
    case 'follow_request':
      return <FormattedMessage id='notification.follow_request' defaultMessage='{name} has requested to follow you' values={{ name }} />
    case 'status':
      return <FormattedMessage id='notification.status' defaultMessage='{name} just posted' values={{ name }} />
    case 'update':
      return <FormattedMessage id='notification.update' defaultMessage='{name} edited a post' values={{ name }} />
    case 'quoted_update':
      return <FormattedMessage id='notification.quoted_update' defaultMessage='{name} edited a post you have quoted' values={{ name }} />
    case 'poll':
      return <FormattedMessage id='eunha.notifications.poll_ended' defaultMessage='{name} ran a poll that ended' values={{ name }} />
    case 'admin.sign_up':
      return <FormattedMessage id='notification.admin.sign_up' defaultMessage='{name} signed up' values={{ name }} />
    case 'admin.report':
      return <FormattedMessage id='eunha.notifications.filed_a_report' defaultMessage='{name} filed a report' values={{ name }} />
    default:
      return <FormattedMessage id='eunha.notifications.unknown_type' defaultMessage='{name} · {type}' values={{ name, type }} />
  }
}

// The faces of a group, newest first, as many as fit a line.
const FACES = 8

function Faces({ accounts }: { accounts: mastodon.v1.Account[] }) {
  return (
    <div className="flex flex-wrap gap-1">
      {accounts.slice(0, FACES).map((account) => (
        <AccountLink key={account.id} account={account} className="relative z-1 rounded-full">
          <Avatar size="sm">
            <AvatarImage src={account.avatarStatic} alt="" />
            <AvatarFallback>
              {(account.displayName || account.username).slice(0, 1).toUpperCase()}
            </AvatarFallback>
          </Avatar>
        </AccountLink>
      ))}
    </div>
  )
}

/**
 * The line over a notification: its icon, and who did what. A group shows
 * its people's faces over the words, as X does. `indented` puts the icon
 * over the avatar of the post below and the words over its text.
 *
 * All of a group's line but the people in it opens the page that lists them
 * all (`NotificationGroup`).
 */
function Header({ group, indented }: { group: NotificationGroup; indented?: boolean }) {
  const { notification, accounts } = group
  const { type } = notification
  const kind = postKind(notification)
  const grouped = accounts.length > 1
  return (
    <div
      className={cn(
        'text-muted-foreground flex items-start text-sm pointer-coarse:select-none',
        indented ? 'relative gap-3 px-3 pt-3 sm:px-4' : 'gap-1.5',
      )}
    >
      <span className={cn('flex shrink-0 items-center justify-end', grouped ? 'h-6' : 'h-5', indented && 'w-10')}>
        {iconFor(type, kind)}
      </span>
      <div className="min-w-0 flex-1 space-y-1.5">
        {grouped && <Faces accounts={accounts} />}
        <p>
          <Sentence type={type} kind={kind} accounts={accounts} />
        </p>
      </div>
      {grouped && (
        <Link
          to={`/notifications/groups/${notification.id}`}
          // The page starts from it.
          onClick={() => openedNotifications.set(notification.id, notification)}
          aria-label={t({ id: 'eunha.notifications.see_everyone', defaultMessage: 'See everyone' })}
          className="hover:text-foreground after:ring-ring flex h-6 shrink-0 items-center outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset"
        >
          <ChevronRight className="size-4" />
        </Link>
      )}
    </div>
  )
}

// Mastodon's `notification.moderation_warning.action_*`.
const WARNING_TEXT: Record<mastodon.v1.AccountWarningAction, string> = {
  get none() { return t({ id: 'mastodon.notification_fallbacks.moderation_warning.title', defaultMessage: 'You have received a moderation warning.' }) },
  get disable() { return t({ id: 'notification.moderation_warning.action_disable', defaultMessage: 'Your account has been disabled.' }) },
  get mark_statuses_as_sensitive() { return t({ id: 'notification.moderation_warning.action_mark_statuses_as_sensitive', defaultMessage: 'Some of your posts have been marked as sensitive.' }) },
  get delete_statuses() { return t({ id: 'notification.moderation_warning.action_delete_statuses', defaultMessage: 'Some of your posts have been removed.' }) },
  get sensitive() { return t({ id: 'notification.moderation_warning.action_sensitive', defaultMessage: 'Your posts will be marked as sensitive from now on.' }) },
  get silence() { return t({ id: 'notification.moderation_warning.action_silence', defaultMessage: 'Your account has been limited.' }) },
  get suspend() { return t({ id: 'notification.moderation_warning.action_suspend', defaultMessage: 'Your account has been suspended.' }) },
}

// Mastodon's `notification.relationships_severance_event.*`.
function severanceText(event: mastodon.v1.RelationshipSeveranceEvent): string {
  const lost = t(
    { id: 'eunha.notifications.lost_relationships', defaultMessage: '{followers} of your followers and {following, plural, one {# account} other {# accounts}} you follow' },
    { followers: event.followersCount, following: event.followingCount },
  )
  switch (event.type) {
    case 'account_suspension':
      return t({ id: 'eunha.notifications.a_moderator_has_suspended_so_you', defaultMessage: 'A moderator has suspended {targetName}, so you can no longer receive updates from them or interact with them.' }, { targetName: event.targetName })
    case 'domain_block':
      return t({ id: 'eunha.notifications.a_moderator_has_blocked_including', defaultMessage: 'A moderator has blocked {targetName}, including {lost}.' }, { targetName: event.targetName, lost })
    case 'user_domain_block':
      return t({ id: 'eunha.notifications.you_have_blocked_removing', defaultMessage: 'You have blocked {targetName}, removing {lost}.' }, { targetName: event.targetName, lost })
    default:
      return t({ id: 'eunha.notifications.relationships_with_were_severed', defaultMessage: 'Relationships with {targetName} were severed.' }, { targetName: event.targetName })
  }
}

/**
 * The notifications that are about the server rather than a person: a warning
 * or action from its moderators, and follows lost to a block or suspension.
 * Neither has someone to name at its head, so they read as a sentence.
 */
function SystemNotice({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <Card className="rounded-none border-0 py-3 shadow-none ring-0">
      <CardContent className="space-y-1 px-3 sm:px-4">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          {icon}
          <span>{title}</span>
        </div>
        {children}
      </CardContent>
    </Card>
  )
}

const CATEGORY_LABELS: Record<string, string> = {
  get spam() { return t({ id: 'report.categories.spam', defaultMessage: 'Spam' }) },
  get legal() { return t({ id: 'report.categories.legal', defaultMessage: 'Legal' }) },
  get violation() { return t({ id: 'report_notification.categories.violation', defaultMessage: 'Rule violation' }) },
  get other() { return t({ id: 'report.categories.other', defaultMessage: 'Other' }) },
}

function NotificationItem({
  group,
  token,
  onResolve,
  onReply,
}: {
  group: NotificationGroup
  token: string
  // Removes this notification once its follow request is accepted/rejected.
  onResolve: (id: string) => void
  // Opens the reply composer inline instead of navigating to the thread.
  onReply: (status: mastodon.v1.Status) => void
}) {
  const n = group.notification
  if (n.type === 'moderation_warning') {
    const w = n.moderationWarning
    return (
      <SystemNotice icon={<Gavel className="size-4" />} title={WARNING_TEXT[w.action] ?? w.action}>
        {w.text && <p className="text-muted-foreground text-sm whitespace-pre-wrap">{w.text}</p>}
        <Link to={`/disputes/strikes/${w.id}`} className="text-sm">
          {t({ id: 'learn_more_link.learn_more', defaultMessage: 'Learn more' })}
        </Link>
      </SystemNotice>
    )
  }
  if (n.type === 'severed_relationships') {
    return (
      <SystemNotice
        icon={<UserX className="size-4" />}
        title={t({ id: 'eunha.notifications.relationships_with_severed', defaultMessage: 'Relationships with {targetName} severed' }, { targetName: n.event.targetName })}
      >
        <p className="text-muted-foreground text-sm">{severanceText(n.event)}</p>
      </SystemNotice>
    )
  }

  if (n.status) {
    return (
      <div>
        {/* The icon sits over the post's avatar and the words over its
            text, as the post below is indented past its avatar. */}
        <Header group={group} indented />
        <StatusCard
          status={n.status.reblog ?? n.status}
          token={token}
          boostedBy={n.status.reblog ? n.status.account : undefined}
          filterContext="notifications"
          mediaThumbnail
          onReply={onReply}
        />
      </div>
    )
  }
  return (
    <Card className="relative rounded-none border-0 py-3 shadow-none ring-0">
      <CardContent className="space-y-2 px-3 sm:px-4">
        <Header group={group} />
        {n.type === 'admin.report' && (
          <Link
            to={`/admin/reports/${n.report.id}`}
            className="hover:bg-muted/40 block space-y-0.5 rounded-lg border p-2 text-sm no-underline"
          >
            <span className="block">
              <FormattedMessage
                id='eunha.notifications.report_on'
                defaultMessage='Report on {target}'
                values={{ target: <Handle acct={n.report.targetAccount.acct} className="font-medium" /> }}
              />
              {' · '}
              {CATEGORY_LABELS[n.report.category] ?? n.report.category}
              {n.report.statusIds?.length
                ? ' · ' + t({ id: 'account_edit_tags.tag_status_count', defaultMessage: '{count, plural, one {# post} other {# posts}}' }, { count: n.report.statusIds.length })
                : ''}
            </span>
            {n.report.comment && (
              <span className="text-muted-foreground line-clamp-2 block">{n.report.comment}</span>
            )}
          </Link>
        )}
        {n.type === 'follow_request' && (
          <FollowRequestActions
            account={n.account}
            token={token}
            onResolved={() => onResolve(n.id)}
          />
        )}
      </CardContent>
    </Card>
  )
}

// What the Mentions tab holds: what people say to the member, as X's does,
// replies and quotes included. A reply comes as a mention.
//
// Moderation holds what staff are told of: reports, which go to those who
// manage them, and sign-ups, which go to those who manage users. A warning the
// member was given is about them, not their work, so it is not there.
const ONLY = {
  mentions: ['mention', 'quote'],
  moderation: ['admin.report', 'admin.sign_up'],
} as const satisfies Record<string, readonly mastodon.v1.NotificationType[]>

type Only = keyof typeof ONLY

function emptyText(only: Only | undefined): string {
  switch (only) {
    case 'mentions':
      return t({ id: 'eunha.notifications.no_mentions_yet', defaultMessage: 'No mentions yet.' })
    case 'moderation':
      return t({ id: 'eunha.notifications.no_moderation_yet', defaultMessage: 'No reports or sign-ups yet.' })
    default:
      return t({ id: 'eunha.notifications.no_notifications_yet', defaultMessage: 'No notifications yet.' })
  }
}

/** The member's notifications: all of them, or `only` those of one tab. */
export function NotificationsFeed({ only }: { only?: Only }) {
  const token = getToken()
  const { openCompose } = useComposeModal()
  const feed = useInfiniteFeed<mastodon.v1.Notification>(
    (maxId) => (token ? getNotifications(token, maxId, only && ONLY[only]) : Promise.resolve([])),
    [token, only],
    'notifications',
  )
  const { mutate, peek, reload } = feed
  // Brought in beside the other tab by a finger, it may yet go back unread.
  const peeking = useContext(PeekContext) !== null
  const latest = useRef(feed)
  latest.current = feed

  // Moving the notifications marker to the newest item on screen is what makes
  // the nav badge clear — the server counts everything after it. Only ever
  // forward: a reader who scrolls back through older pages has not unread
  // them, and `useInfiniteFeed` appends, so `items[0]` stays the newest. Not
  // from the other tabs, whose newest says nothing of the likes and follows
  // under it.
  const newestId = feed.items?.[0]?.id
  const markedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!token || !newestId || only || peeking) return
    const mark = () => {
      // One that comes in while the page is out of sight is read on coming
      // back to it.
      if (document.visibilityState !== 'visible') return
      // Ids are numeric strings of no fixed width, so compare them as numbers:
      // "9" sorts after "10" as text, which would move the marker backwards.
      if (markedRef.current && BigInt(newestId) <= BigInt(markedRef.current)) return
      markedRef.current = newestId
      markNotificationsRead(token, newestId).catch(() => {})
    }
    mark()
    document.addEventListener('visibilitychange', mark)
    return () => document.removeEventListener('visibilitychange', mark)
  }, [token, newestId, only, peeking])
  const handleReply = useCallback(
    (status: mastodon.v1.Status) => openCompose({ replyTo: status }),
    [openCompose],
  )
  const removeNotification = useCallback(
    (id: string) => mutate((items) => items.filter((item) => item.id !== id)),
    [mutate],
  )
  const subscribeNotifications = useCallback(
    (client: mastodon.streaming.Client) => client.user.notification.subscribe(),
    [],
  )
  const handleStreamingEvent = useCallback(
    (event: mastodon.streaming.Event) => {
      if (event.event === 'notification') {
        // As the list is asked for: a direct message belongs to Messages.
        if (event.payload.type === 'mention' && event.payload.status?.visibility === 'direct') {
          return
        }
        if (only && !(ONLY[only] as readonly string[]).includes(event.payload.type)) return
        mutate((items) =>
          items.some((item) => item.id === event.payload.id)
            ? items
            : [event.payload, ...items],
        )
        return
      }

      if (event.event === 'status.update') {
        mutate((items) =>
          items.map((item) => {
            if (!('status' in item) || item.status?.id !== event.payload.id) {
              return item
            }
            return { ...item, status: event.payload } as mastodon.v1.Notification
          }),
        )
        return
      }

      if (event.event === 'delete') {
        mutate((items) =>
          items.filter(
            (item) => !('status' in item) || item.status?.id !== event.payload,
          ),
        )
      }
    },
    [mutate, only],
  )

  // What came while the connection was down is gone from the stream, so each
  // time it is made again the newest page is fetched, as `useStatusStreaming`
  // does for a timeline.
  const catchUp = useRef(0)
  useEffect(() => () => clearTimeout(catchUp.current), [])
  const handleOpen = useCallback(
    (again: boolean) => {
      const newest = latest.current.items?.[0]?.id
      if (!latest.current.items || !(again || latest.current.restored)) return
      clearTimeout(catchUp.current)
      // Once the subscription has been made too, so nothing falls between the
      // page and the stream; and not all at once when a server comes back.
      catchUp.current = window.setTimeout(() => {
        peek()
          .then((page) => {
            const missed = page.filter((item) => !newest || BigInt(item.id) > BigInt(newest))
            if (missed.length === 0) return
            // More came than a page holds.
            if (newest && missed.length === page.length) return reload()
            mutate((items) => {
              const known = new Set(items.map((item) => item.id))
              return [...missed.filter((item) => !known.has(item.id)), ...items].sort((a, b) =>
                BigInt(a.id) < BigInt(b.id) ? 1 : -1,
              )
            })
          })
          .catch(() => {})
      }, 1000 + Math.random() * 2000)
    },
    [mutate, peek, reload],
  )

  useStreamingSubscription({
    enabled: !!token && !peeking,
    token: token ?? undefined,
    subscribe: subscribeNotifications,
    onEvent: handleStreamingEvent,
    onOpen: handleOpen,
  })
  const items = feed.items
  const groups = useMemo(() => (items ? groupNotifications(items) : []), [items])
  // The first page takes its placeholder's place with a fade.
  const settle = useTurnedOn(items !== null) > 0

  if (!token) {
    return (
      <SignInNote>
        {t({ id: 'eunha.notifications.sign_in_to_see_your_notifications', defaultMessage: 'Sign in to see your notifications.' })}
      </SignInNote>
    )
  }

  return (
    <>
          {feed.error && <FeedError onRetry={feed.reload}>{feed.error}</FeedError>}
          {items === null && !feed.error && (
            <NotificationsSkeleton />
          )}
          {!!items?.length && (
            <TimelineStack className={settle ? 'motion-settle' : undefined}>
              {groups.map((group) => (
                <NotificationItem
                  key={group.key}
                  group={group}
                  token={token}
                  onResolve={removeNotification}
                  onReply={handleReply}
                />
              ))}
            </TimelineStack>
          )}
          {items?.length === 0 && (
            <EmptyNote>{emptyText(only)}</EmptyNote>
          )}
          <InfiniteScroll
            onLoadMore={feed.loadMore}
            loading={feed.loadingMore}
            done={feed.done}
            hasItems={!!items?.length}
          />
    </>
  )
}

// In the column's title bar, at its end: where filtered notifications wait,
// and the policy that decides which are filtered.
export function NotificationRequestsButton() {
  return (
    <Button variant="outline" size="xs" render={<Link to="/notifications/requests" />}>
      {t({ id: 'eunha.notifications.notification_requests_and_policy', defaultMessage: 'Notification requests and policy' })}
    </Button>
  )
}

// The tabs, and the page of each.
const ALL = '/notifications'
const MENTIONED = '/notifications/mentions'
const MODERATION = '/notifications/moderation'

const drawFeed = (path: string) => (
  <NotificationsFeed only={path === MENTIONED ? 'mentions' : path === MODERATION ? 'moderation' : undefined} />
)

// One page for all the tabs, so that on iPhone and iPad the row they are swiped
// along stays the same element as the page goes from one to the other (`Home`).
export default function Notifications() {
  const token = getToken()
  const { pathname } = useLocation()
  const mark = useRef<HTMLDivElement>(null)
  const floor = useCallback(() => tabsFloor(mark.current), [])
  const title = t({ id: 'column.notifications', defaultMessage: 'Notifications' })
  const { permissions, known } = useMyPermissions(token)
  const moderates = can(permissions, 'manage_reports') || can(permissions, 'manage_users')
  if (token && pathname === MODERATION && known && !moderates) return <Navigate to={ALL} replace />
  const tabs = [
    { to: ALL, label: t({ id: 'notifications.filter.all', defaultMessage: 'All' }) },
    { to: MENTIONED, label: t({ id: 'notifications.filter.mentions', defaultMessage: 'Mentions' }) },
  ]
  // On its own page before the role is known, so that the row has it.
  if (moderates || pathname === MODERATION) {
    tabs.push({ to: MODERATION, label: t({ id: 'navigation_bar.moderation', defaultMessage: 'Moderation' }) })
  }
  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={title} rule={!token}>
        <NotificationRequestsButton />
      </PageHeader>
      {token ? (
        <>
          {/* Over the tabs, so that it stays as they go from one to the other. */}
          <PushPrompt key={token} token={token} />
          <HeadingTabs
            mark={mark}
            label={title}
            tabs={tabs}
          />
          {/* Keyed, so that none shows another's while it loads. The row
              on iPhone and iPad does so itself. */}
          <TimelinePager key={isIos() ? 'row' : pathname} paths={tabs.map((tab) => tab.to)} draw={drawFeed} floor={floor}>
            {drawFeed(pathname)}
          </TimelinePager>
        </>
      ) : (
        <NotificationsFeed />
      )}
    </div>
  )
}
