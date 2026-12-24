import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useLocation, useNavigate, useNavigationType, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { UserPlus, X } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { useStreamingSubscription } from '../hooks/use-streaming-subscription.ts'
import { useChatChanges } from '@/lib/chat-changes.ts'
import { markDeleted, useDeletedPosts } from '@/lib/deleted-posts.ts'
import { followRefresh } from '@/lib/follow-refresh.ts'
import { ListFetching } from '@/components/infinite-scroll.tsx'
import { findContinuedChat, getChatMessages, getStatus, getStatusContextWithRefresh, markChatRead, type AsyncRefreshHeader } from '../api.ts'
import { getToken } from '../auth.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { PageHeader } from '@/components/page-header.tsx'
import { AnimateEmoji, EmojiText, type EmojiList } from '@/components/emoji.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { Button } from '@/components/ui/button.tsx'
import { audienceKey, excerpt, MessageList, peopleOf, readerId } from '@/components/message-bubble.tsx'
import { AddPeopleDialog } from '@/components/add-people-dialog.tsx'
import { MessageComposer, type MessageDraft } from '@/components/message-composer.tsx'
import { useComposeModal } from '@/components/compose-modal.tsx'
import { FeedSkeleton } from '@/components/skeletons.tsx'
import { cn, errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

// The messages of a chat loaded so far, and the `maxId` of the page before.
type Chat = { messages: mastodon.v1.Status[]; next: string | null }

// Each message once, as the last of `messages` has it.
const byId = (messages: mastodon.v1.Status[]) =>
  [...new Map(messages.map((m) => [m.id, m])).values()]

// `before` with the chat's newest page in it. The page says what is there from
// its oldest message on, so one deleted since is gone; what was loaded further
// back stays, unless more came meanwhile than a page holds, and there is a gap.
function withNewest(before: Chat | null, page: Chat): Chat {
  if (!before || !page.next) return page
  const oldest = BigInt(page.next)
  const older = before.messages.filter((m) => BigInt(m.id) < oldest)
  const joined = older.length > 0 && before.messages.some((m) => BigInt(m.id) >= oldest)
  return joined ? { messages: [...page.messages, ...older], next: before.next } : page
}

const subscribeUser = (client: mastodon.streaming.Client) => client.user.subscribe()

// Whether the page is at its newest message, or as good as.
const atNewest = () =>
  window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 80
// And the reader there to see it.
const seesNewest = () =>
  document.visibilityState === 'visible' && document.hasFocus() && atNewest()

// Keeps the window scrolled to the bottom while a thread's images and cards
// load and grow the page, and lets go the moment the reader scrolls, taps or
// types — the same yield `NavigationScroll` gives when it restores a position.
function pinToBottom(): () => void {
  const bottom = () =>
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })
  const observer = new ResizeObserver(bottom)
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
  const stop = () => {
    observer.disconnect()
    window.clearTimeout(timer)
    for (const event of events) window.removeEventListener(event, stop)
  }
  bottom()
  observer.observe(document.body)
  const timer = window.setTimeout(stop, 10_000)
  for (const event of events) window.addEventListener(event, stop, { passive: true })
  return stop
}

// Everyone else in the thread, as the Messages list names them: by display
// name where they have posted in it, by username where they are only
// mentioned. The reader is left out, unless they are talking to themselves.
function participantNames(
  messages: mastodon.v1.Status[],
  me: string | null,
): [string, { name: string; emojis: EmojiList }][] {
  const seen = new Map<string, { name: string; emojis: EmojiList }>()
  for (const m of messages) {
    seen.set(m.account.id, { name: m.account.displayName || m.account.username, emojis: m.account.emojis })
  }
  for (const m of messages) {
    for (const x of m.mentions) if (!seen.has(x.id)) seen.set(x.id, { name: x.username, emojis: [] })
  }
  if (me && seen.size > 1) seen.delete(me)
  return [...seen.entries()]
}

/** How long a thread waits for the posts missing from it. */
const REFRESH_PATIENCE_MS = 120_000

export default function StatusThread() {
  const { id = '' } = useParams()
  const token = getToken()
  const navigationType = useNavigationType()
  const location = useLocation()
  const navigate = useNavigate()
  const { openCompose } = useComposeModal()

  const [status, setStatus] = useState<mastodon.v1.Status | null>(null)
  const [context, setContext] = useState<mastodon.v1.Context | null>(null)
  const [contextDone, setContextDone] = useState(false)
  const [refresh, setRefresh] = useState<AsyncRefreshHeader | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Bumped whenever the view should land on the newest message: on first load
  // and after the reader sends one.
  // Going back or forward leaves the position to `NavigationScroll`, which
  // restores where the reader was; a first load (also a POP, with the
  // location's `default` key) has nothing to restore.
  const [pin, setPin] = useState(navigationType === 'POP' && location.key !== 'default' ? 0 : 1)
  const pinned = useRef(0)

  const load = useCallback(() => {
    getStatus(id, token ?? undefined).then(setStatus).catch((e) => setError(errorMessage(e)))
    getStatusContextWithRefresh(id, token ?? undefined)
      .then(({ context, refresh }) => {
        setContext(context)
        setRefresh((held) => (held && held.id === refresh?.id ? held : refresh))
      })
      .catch(() => {})
      .finally(() => setContextDone(true))
  }, [id, token])

  useEffect(() => {
    setStatus(null)
    setContext(null)
    setContextDone(false)
    setRefresh(null)
    setError(null)
    load()
  }, [load])

  // The posts missing from the thread are being fetched from other servers:
  // show them as they come.
  useEffect(() => {
    if (!refresh || !token) return
    let cancelled = false
    let shown = 0
    followRefresh(refresh, token, {
      patience: REFRESH_PATIENCE_MS,
      cancelled: () => cancelled,
      onLook: async (count) => {
        if (count <= shown) return
        const { context } = await getStatusContextWithRefresh(id, token)
        if (cancelled) return
        shown = count
        setContext(context)
      },
    })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setRefresh(null)
      })
    return () => {
      cancelled = true
    }
  }, [refresh, id, token])

  // A direct message opens the chat it is in: every message between the same
  // people, whichever threads they are in, oldest at the top and newest at the
  // bottom, rather than the focused post with its ancestors above and its
  // reply tree below. The thread may hold messages to other people, as when
  // somebody takes a chat to a group: those are another chat, with a row of its
  // own in Messages, and are left out. A group that took more people in has
  // the messages from before they joined, which the server puts in
  // (`chats.rs`). Its posts that are not messages, such as
  // a public one answered in private, go above the chat.
  const direct = status?.visibility === 'direct'
  const accountIds = direct
    ? [...new Set([status.account.id, ...status.mentions.map((m) => m.id)])].join(',')
    : null
  const [chat, setChat] = useState<Chat | null>(null)
  const [chatDone, setChatDone] = useState(false)
  // Sent from the box below: shown at once, before the server has filed it.
  const [sent, setSent] = useState<mastodon.v1.Status[]>([])
  // Goes up with each message sent or received, for the chat to be asked for
  // again.
  const [changes, setChanges] = useState(0)
  const held = useRef(chat)
  useEffect(() => {
    held.current = chat
  }, [chat])
  // Land on the newest message once what is being asked for is in.
  const follow = useRef(false)

  useEffect(() => {
    setChat(null)
    setChatDone(false)
    setSent([])
  }, [id, token])

  useEffect(() => {
    if (accountIds === null || !token) return
    let cancelled = false
    const load = async () => {
      let page = await getChatMessages(token, accountIds.split(','))
      const messages = [...page.items]
      // At first, as far back as the message the address names, within reason.
      for (let i = 0; !held.current && i < 10 && page.next && BigInt(page.next) > BigInt(id); i++) {
        page = await getChatMessages(token, accountIds.split(','), page.next)
        messages.push(...page.items)
      }
      if (cancelled) return
      setChat((before) => withNewest(before, { messages, next: page.next }))
      if (follow.current) setPin((n) => n + 1)
      follow.current = false
    }
    load()
      // Without it, the thread the message is in is still shown.
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setChatDone(true)
      })
    return () => {
      cancelled = true
    }
  }, [accountIds, id, token, changes])

  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const loadEarlier = async () => {
    if (!token || !accountIds || !chat?.next || loadingEarlier) return
    setLoadingEarlier(true)
    try {
      const page = await getChatMessages(token, accountIds.split(','), chat.next)
      // The messages go in above what is being read, which stays where it is.
      const height = document.documentElement.scrollHeight
      const top = window.scrollY
      flushSync(() =>
        setChat((held) => held && { messages: byId([...held.messages, ...page.items]), next: page.next }),
      )
      window.scrollTo({ top: top + document.documentElement.scrollHeight - height, behavior: 'instant' })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setLoadingEarlier(false)
    }
  }

  const deleted = useDeletedPosts()
  const { messages, posts } = useMemo(() => {
    if (!direct || !status) return { messages: [], posts: [] }
    const thread = [...(context?.ancestors ?? []), ...(context?.descendants ?? [])]
    const audience = audienceKey(status)
    const oldestFirst = (a: mastodon.v1.Status, b: mastodon.v1.Status) =>
      a.createdAt.localeCompare(b.createdAt)
    // A chat the reader took off their list has no messages to give, and a
    // link to one of them still opens its thread.
    const found = chat?.messages.length ? chat.messages : thread.filter((m) => audienceKey(m) === audience)
    return {
      messages: byId([status, ...sent, ...found])
        .filter((m) => m.visibility === 'direct' && !deleted.has(m.id))
        .sort(oldestFirst),
      posts: thread.filter((m) => m.visibility !== 'direct').sort(oldestFirst),
    }
  }, [direct, status, context, chat, sent, deleted])
  const latest = messages.at(-1)
  // The message the box at the foot answers, when the reader picked one with
  // a bubble's Reply; otherwise the newest.
  const [answeringId, setAnsweringId] = useState<string | null>(null)
  const answering = messages.find((m) => m.id === answeringId)

  // Whom the box writes to: everyone in the chat, and anyone being added to it,
  // who joins with the message.
  const members = useMemo(() => (direct && status ? peopleOf(status) : []), [direct, status])
  const isGroup = members.length > 1
  const [addOpen, setAddOpen] = useState(false)
  const [adding, setAdding] = useState<mastodon.v1.Account[]>([])
  // A chat gone to from this one opens at its newest message.
  const landing = useRef<string | null>(null)
  useEffect(() => {
    setAddOpen(false)
    setAdding([])
    setAnsweringId(null)
    if (landing.current === id) setPin((n) => n + 1)
    landing.current = null
  }, [id])
  // What is in the box goes along to the chat this one goes on in.
  const draft = useRef<MessageDraft | undefined>(undefined)
  const keepDraft = useCallback((d: MessageDraft) => {
    draft.current = d
  }, [])
  const carried = useRef<{ id: string; draft?: MessageDraft } | null>(null)
  const goTo = (next: mastodon.v1.Conversation) => {
    const last = next.lastStatus
    if (!token || !last) return
    if (next.unread) markChatRead(token, next.id).catch(() => {})
    carried.current = { id: last.id, draft: draft.current }
    landing.current = last.id
    navigate(`/@${last.account.acct}/${last.id}`, { replace: true })
  }

  // Somebody added people to this group, which goes on in another chat. The
  // reader goes there themself: what they are writing was for those here.
  const [continued, setContinued] = useState<mastodon.v1.Conversation | null>(null)
  const [grown, setGrown] = useState(0)
  useEffect(() => {
    setContinued(null)
  }, [id])
  useEffect(() => {
    if (!token || !accountIds || !isGroup) return
    let cancelled = false
    const here = new Set(accountIds.split(','))
    findContinuedChat(token, [...here])
      .then((next) => {
        if (!cancelled) setContinued(next?.lastStatus && next.accounts.some((a) => !here.has(a.id)) ? next : null)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [token, accountIds, isGroup, id, changes, grown])

  const ready = contextDone && (chatDone || !token)
  useEffect(() => {
    if (!direct || !ready || pin === pinned.current) return
    pinned.current = pin
    // The observer, not a dependency on the messages, follows the thread as it
    // grows: rerunning this on every refetch would cut the pin short.
    return pinToBottom()
  }, [direct, ready, pin])

  // The message the address names is ringed among newer ones: those there
  // when the chat opened, not those said since.
  const [ringed, setRinged] = useState(false)
  useEffect(() => {
    if (ready) setRinged(messages.at(-1)?.id !== id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, id])

  // Messages arriving in this chat are shown as they come, and are read when
  // the reader is there to see them: the window showing, at the newest
  // message. Until then the chat stays unread; and scrolled further up, the
  // page stays where it is.
  const unread = useRef<string | null>(null)
  const chatPeople = direct && status ? audienceKey(status) : null
  const readSeen = useCallback(() => {
    if (!token || !unread.current || !seesNewest()) return
    markChatRead(token, unread.current).catch(() => {})
    unread.current = null
  }, [token])
  useChatChanges((conversation) => {
    if (chatPeople === null) return
    const people = conversation?.accounts.map((a) => a.id).sort().join(',')
    if (conversation && people !== chatPeople) {
      // One with everyone here and more may be where this group goes on.
      const there = new Set(conversation.accounts.map((a) => a.id))
      if (isGroup && members.every((a) => there.has(a.id))) setGrown((n) => n + 1)
      return
    }
    const seen = seesNewest()
    follow.current ||= atNewest()
    setChanges((n) => n + 1)
    if (!conversation?.unread) return
    unread.current = conversation.id
    readSeen()
    return seen
  })
  useEffect(() => {
    if (chatPeople === null) return
    unread.current = null
    window.addEventListener('scroll', readSeen, { passive: true })
    document.addEventListener('visibilitychange', readSeen)
    window.addEventListener('focus', readSeen)
    return () => {
      window.removeEventListener('scroll', readSeen)
      document.removeEventListener('visibilitychange', readSeen)
      window.removeEventListener('focus', readSeen)
    }
  }, [chatPeople, readSeen])

  // Edits and deletions come on the reader's own stream, not the messages'.
  const shown = useRef(messages)
  useEffect(() => {
    shown.current = messages
  }, [messages])
  const onEvent = useCallback((event: mastodon.streaming.Event) => {
    if (event.event === 'delete') {
      if (shown.current.some((m) => m.id === event.payload)) markDeleted(event.payload)
    } else if (event.event === 'status.update') {
      const edited = event.payload
      const swap = (m: mastodon.v1.Status) => (m.id === edited.id ? edited : m)
      setStatus((s) => s && swap(s))
      setSent((all) => all.map(swap))
      setChat((c) => c && { ...c, messages: c.messages.map(swap) })
    }
  }, [])
  useStreamingSubscription({ enabled: direct, token: token ?? undefined, subscribe: subscribeUser, onEvent })

  const reloadAndPin = () => {
    load()
    setChanges((n) => n + 1)
    setPin((n) => n + 1)
  }

  const ancestors = context?.ancestors ?? []

  const render = (s: mastodon.v1.Status, detailed = false, threadLine = false) => (
    <StatusCard
      key={s.id}
      status={s.reblog ?? s}
      token={token ?? ''}
      filterContext="thread"
      boostedBy={s.reblog ? s.account : undefined}
      detailed={detailed}
      threadLine={threadLine}
      onReply={(replyTo) =>
        openCompose({
          replyTo,
          onPosted: direct ? reloadAndPin : () => load(),
        })
      }
    />
  )

  if (direct && status) {
    const names = participantNames(messages.length ? messages : [status], readerId())
    return (
      <div className={cn('page-frame flex flex-col', token && latest && 'pb-(--tab-bar-height)')}>
        <TopBar compose={false} />
        <PageHeader
          title={
            // Every name with its emoji, as the Messages list draws them.
            <AnimateEmoji as="span">
              {names.map(([key, { name, emojis }], i) => (
                <span key={key}>
                  {i > 0 && ', '}
                  <EmojiText text={name} emojis={emojis} />
                </span>
              ))}
            </AnimateEmoji>
          }
          back="/messages"
        >
          {token && isGroup && !continued && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t({ id: 'eunha.add_people.title', defaultMessage: 'Add people' })}
              title={t({ id: 'eunha.add_people.title', defaultMessage: 'Add people' })}
              onClick={() => setAddOpen(true)}
            >
              <UserPlus />
            </Button>
          )}
        </PageHeader>
        {token && isGroup && (
          <AddPeopleDialog
            token={token}
            members={[...members, ...adding].map((a) => a.id).concat(readerId() ?? [])}
            open={addOpen}
            onOpenChange={setAddOpen}
            onAdd={(people) => setAdding((held) => [...held, ...people])}
            onExisting={(existing) => {
              toast.info(t({ id: 'eunha.add_people.existing', defaultMessage: 'You already have a chat with these people.' }))
              goTo(existing)
            }}
          />
        )}

        {!ready ? (
          <FeedSkeleton count={3} />
        ) : (
          <>
            {posts.length > 0 && <TimelineStack>{posts.map((s) => render(s))}</TimelineStack>}
            {chat?.next && (
              <Button
                variant="ghost"
                size="sm"
                className="self-center"
                disabled={loadingEarlier}
                onClick={() => void loadEarlier()}
              >
                {t({ id: 'eunha.messages.show_earlier', defaultMessage: 'Show earlier messages' })}
              </Button>
            )}
            {messages.length > 0 && (
              <MessageList
                messages={messages}
                token={token ?? ''}
                focusedId={ringed ? status.id : undefined}
                onReply={(replyTo) => setAnsweringId(replyTo.id === latest?.id ? null : replyTo.id)}
              />
            )}
          </>
        )}

        {token && latest && (
          // No rule above the box, as a chat window has none: the solid
          // ground is what keeps messages from showing through. The frame
          // drops its own bottom padding for it (above), so the gap under
          // the box is the same scrolled to the end as anywhere else.
          <div className="bg-background sticky bottom-(--tab-bar-height) z-20 mt-auto pt-3 pb-3">
            {continued && (
              <div role="status" className="bg-muted mb-2 flex items-center gap-2 rounded-lg px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  {t(
                    { id: 'eunha.messages.continued', defaultMessage: 'This group now includes {people}. What you send here will not reach them.' },
                    {
                      people: continued.accounts
                        .filter((a) => !members.some((m) => m.id === a.id))
                        .map((a) => a.displayName || a.username)
                        .join(', '),
                    },
                  )}
                </span>
                <Button size="sm" variant="outline" onClick={() => goTo(continued)}>
                  {t({ id: 'eunha.messages.open_continued', defaultMessage: 'Open' })}
                </Button>
              </div>
            )}
            {adding.length > 0 && (
              <div role="status" className="text-muted-foreground mb-2 flex items-center gap-1 text-xs">
                <UserPlus className="size-3 shrink-0" />
                <span className="min-w-0 flex-1">
                  {t(
                    { id: 'eunha.add_people.pending', defaultMessage: '{people} will join with your next message, and will not see earlier ones.' },
                    { people: adding.map((a) => a.displayName || a.username).join(', ') },
                  )}
                </span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t({ id: 'eunha.add_people.cancel', defaultMessage: 'Do not add them' })}
                  onClick={() => setAdding([])}
                >
                  <X />
                </Button>
              </div>
            )}
            <MessageComposer
              token={token}
              to={[...members, ...adding]}
              draft={carried.current?.id === id ? carried.current.draft : undefined}
              onDraftChange={keepDraft}
              replyTo={answering ?? latest}
              quoting={
                answering
                  ? (answering.account.id === readerId()
                      ? t({ id: 'eunha.messages.you', defaultMessage: 'You' })
                      : answering.account.displayName || answering.account.username) +
                    ': ' +
                    excerpt(answering)
                  : undefined
              }
              onCancelQuoting={() => setAnsweringId(null)}
              onPosted={(posted) => {
                carried.current = null
                setAnsweringId(null)
                // With people added, it is in the chat with them.
                if (adding.length > 0) {
                  landing.current = posted.id
                  navigate(`/@${posted.account.acct}/${posted.id}`, { replace: true })
                  return
                }
                setSent((held) => [...held, posted])
                reloadAndPin()
              }}
            />
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={t({ id: 'eunha.status_thread.post', defaultMessage: 'Post' })} back="/" />
      {error && <p className="text-destructive text-sm">{error}</p>}

      {!status && !error && <FeedSkeleton count={2} />}
      {(status || !!context?.ancestors.length || !!context?.descendants.length) && (
        <TimelineStack>
          {/* The posts above lead into the focused one, each joined to the
              next by a line between their avatars, as on X. */}
          <div>
            {ancestors.map((s, i) =>
              render(s, false, (ancestors[i + 1] ?? status)?.inReplyToId === s.id),
            )}
            {/* The focused post needs no frame: X marks it by its larger
                text and the full date under it. */}
            {status && render(status, true)}
          </div>
          {/* Replies come in runs: a reply to the post just above it joins
              that post's run, with a line between them and no rule. */}
          {replyRuns(context?.descendants ?? []).map((run) => (
            <div key={run[0].id}>
              {run.map((s, i) => render(s, false, i < run.length - 1))}
            </div>
          ))}
        </TimelineStack>
      )}
      {refresh && status && (
        <ListFetching>
          {t({ id: 'eunha.status_thread.fetching_posts', defaultMessage: 'Fetching the rest of this thread from other servers' })}
        </ListFetching>
      )}
    </div>
  )
}

// Splits a thread's replies, in the order the server sends them, into runs in
// which each post replies to the one before it.
function replyRuns(statuses: mastodon.v1.Status[]): mastodon.v1.Status[][] {
  const runs: mastodon.v1.Status[][] = []
  for (const s of statuses) {
    const run = runs.at(-1)
    if (run && s.inReplyToId === run.at(-1)!.id) run.push(s)
    else runs.push([s])
  }
  return runs
}
