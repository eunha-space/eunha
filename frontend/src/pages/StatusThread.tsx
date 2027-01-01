import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useLocation, useNavigate, useNavigationType, useParams } from 'react-router-dom'
import { MastoHttpError } from 'masto'
import { toast } from 'sonner'
import { UserPlus } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { afterOverlay } from '../hooks/use-back-dismiss.ts'
import { useStreamingSubscription } from '../hooks/use-streaming-subscription.ts'
import { useChatChanges } from '@/lib/chat-changes.ts'
import { markDeleted, useDeletedPosts } from '@/lib/deleted-posts.ts'
import { followRefresh } from '@/lib/follow-refresh.ts'
import { ListFetching } from '@/components/infinite-scroll.tsx'
import { getAccounts, getChatMessages, getStatus, getStatusContextWithRefresh, markChatRead, postStatus, type AsyncRefreshHeader } from '../api.ts'
import { reactionsOf } from '../eunha-api.ts'
import { getToken } from '../auth.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { PageBody, PageHeader } from '@/components/page-header.tsx'
import { AnimateEmoji, EmojiText, type EmojiList } from '@/components/emoji.tsx'
import { ReplyBox } from '@/components/reply-box.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { Button } from '@/components/ui/button.tsx'
import { audienceKey, chatKey, excerpt, MessageList, readerId } from '@/components/message-bubble.tsx'
import { useChatHeading } from '@/components/chat-name.tsx'
import { MessageComposer } from '@/components/message-composer.tsx'
import { useNewMessage } from '@/components/new-message.tsx'
import { useComposeModal } from '@/components/compose-modal.tsx'
import { statusToTextMentions } from '@/components/compose.tsx'
import { ChatLoading, ThreadSkeleton } from '@/components/skeletons.tsx'
import { accountIdsOf, aheadOf, byId, chatEmptied, keepChat, keptChat, knownMessage, withNewest, type Chat } from '@/lib/open-chats.ts'
import { useRefreshKey } from '@/lib/refresh.ts'
import { knownPost, knowPost, threads } from '@/lib/known.ts'
import { replyRuns } from '@/lib/statuses.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

const subscribeUser = (client: mastodon.streaming.Client) => client.user.subscribe()

// Whether the page is at its newest message, or as good as.
const atNewest = () =>
  window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 80
// And the reader there to see it.
const seesNewest = () =>
  document.visibilityState === 'visible' && document.hasFocus() && atNewest()

// Keeps the window where `place` scrolls it while a thread's images and cards
// load and grow the page, and lets go the moment the reader scrolls, taps or
// types — the same yield `NavigationScroll` gives when it restores a position.
function holdAt(place: () => void): () => void {
  const observer = new ResizeObserver(place)
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
  const stop = () => {
    observer.disconnect()
    window.clearTimeout(timer)
    for (const event of events) window.removeEventListener(event, stop)
  }
  place()
  observer.observe(document.body)
  const timer = window.setTimeout(stop, 10_000)
  for (const event of events) window.addEventListener(event, stop, { passive: true })
  return stop
}

const pinToBottom = () =>
  holdAt(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))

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

/** Whether the reader has liked and reacted to a post alike in both. */
const sameReaction = (a: mastodon.v1.Status, b: mastodon.v1.Status) => {
  const mine = (s: mastodon.v1.Status) => reactionsOf(s).find((r) => r.me)?.name
  return !!a.favourited === !!b.favourited && mine(a) === mine(b)
}

// The visit that last opened on its post, and how often the page had been
// refreshed by then: refreshed again, it stays where the reader is.
let landed = { entry: '', refreshes: 0 }

/** How long a thread waits for the posts missing from it. */
const REFRESH_PATIENCE_MS = 120_000

// Another post is another page, though the address has the same shape: it
// starts from what is known of it rather than from what this one showed.
export default function StatusThread() {
  const { id = '' } = useParams()
  return <Thread key={id} id={id} />
}

function Thread({ id }: { id: string }) {
  const token = getToken()
  const navigationType = useNavigationType()
  const location = useLocation()
  const { openCompose } = useComposeModal()

  // A message opened from Messages is drawn as the chat it is in from the
  // start, and with what was said in it if the chat was kept: with this
  // message in it, as one without has others missing too, which would then
  // come in among those on screen.
  const [known] = useState(() => (token ? knownMessage(id) : undefined))
  const [kept] = useState(() => known && keptChat(audienceKey(known.message)))
  const whole = !!kept?.chat.messages.some((m) => m.id === id)

  // Any other post is mostly opened from where it was drawn already, and gone
  // back to with its thread as it was.
  const [thread] = useState(() => (known ? undefined : threads.get(id)))

  const [status, setStatus] = useState<mastodon.v1.Status | null>(() => known?.message ?? knownPost(id) ?? null)
  const [context, setContext] = useState<mastodon.v1.Context | null>(kept?.context ?? thread ?? null)
  const [contextDone, setContextDone] = useState(whole || !!thread)
  const [refresh, setRefresh] = useState<AsyncRefreshHeader | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Bumped whenever the view should land on the newest message: on first load
  // and after the reader sends one.
  // Going back or forward leaves the position to `NavigationScroll`, which
  // restores where the reader was; a first load (also a POP, with the
  // location's `default` key) has nothing to restore.
  const [pin, setPin] = useState(navigationType === 'POP' && location.key !== 'default' ? 0 : 1)
  const pinned = useRef(0)

  // An answer about the post before this one is not shown in its place.
  const loads = useRef(0)
  const load = useCallback(() => {
    const mine = ++loads.current
    const current = () => mine === loads.current
    getStatus(id, token ?? undefined)
      .then((status) => {
        if (!current()) return
        setStatus(status)
        knowPost(status)
      })
      .catch((e) => {
        if (!current()) return
        // One drawn already goes, from its chat too; without an answer it stays.
        if (e instanceof MastoHttpError && e.statusCode === 404) {
          if (known) markDeleted(id)
          else setStatus(null)
        }
        setError(errorMessage(e))
      })
    const ahead = mine === 1 && known ? aheadOf(audienceKey(known.message), id) : undefined
    ;(ahead?.context ?? getStatusContextWithRefresh(id, token ?? undefined))
      .then(({ context, refresh }) => {
        if (!current()) return
        setContext(context)
        setRefresh((held) => (held && held.id === refresh?.id ? held : refresh))
      })
      .catch(() => {})
      .finally(() => {
        if (current()) setContextDone(true)
      })
  }, [id, token, known])

  useEffect(load, [load])

  useEffect(() => {
    if (contextDone && context && !known) threads.set(id, context)
  }, [contextDone, context, id, known])

  const opened = useRef(status)
  useEffect(() => {
    opened.current = status
  }, [status])

  // The posts missing from the thread, who reacted to the post, and its link
  // preview if it has none, are being fetched from other servers: show them as
  // they come.
  useEffect(() => {
    if (!refresh || !token) return
    let cancelled = false
    let shown = 0
    followRefresh(refresh, token, {
      patience: REFRESH_PATIENCE_MS,
      cancelled: () => cancelled,
      onLook: async (count) => {
        if (count <= shown) return
        const [{ context }, fresh] = await Promise.all([
          getStatusContextWithRefresh(id, token),
          getStatus(id, token),
        ])
        if (cancelled) return
        shown = count
        setContext(context)
        // Only these: the reader may have liked the post meanwhile, and then
        // the reactions on screen are the newer ones.
        setStatus((s) => s && {
          ...s,
          card: s.card ?? fresh.card,
          ...(sameReaction(s, fresh) ? { pleroma: (fresh as { pleroma?: unknown }).pleroma } : {}),
        })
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
  // own in Messages, and are left out. Its posts that are not messages, such as
  // a public one answered in private, go above the chat.
  const direct = status?.visibility === 'direct'
  const accountIds = direct ? accountIdsOf(status).join(',') : null
  const [chat, setChat] = useState<Chat | null>(kept?.chat ?? null)
  const [chatDone, setChatDone] = useState(whole)
  // Sent from the box below: shown at once, before the server has filed it.
  const [sent, setSent] = useState<mastodon.v1.Status[]>([])
  // Goes up with each message sent or received, for the chat to be asked for
  // again.
  const [changes, setChanges] = useState(0)
  // Whether the chat is loaded as far back as the message the address names.
  const reached = useRef(!!kept && (!kept.chat.next || BigInt(kept.chat.next) <= BigInt(id)))
  // Land on the newest message once what is being asked for is in.
  const follow = useRef(false)

  // Reading a chat changes it, which asks for it again while it is still on
  // its way. The first answer is drawn all the same, rather than keeping the
  // reader waiting for the last; only one older than what is drawn is not.
  const asked = useRef({ accountIds, turn: 0, answered: 0 })
  useEffect(() => {
    const now = asked.current
    now.accountIds = accountIds
    if (accountIds === null || !token) return
    const turn = ++now.turn
    const stale = () => now.accountIds !== accountIds || turn < now.answered
    const load = async () => {
      const ahead = turn === 1 && known ? aheadOf(audienceKey(known.message), id) : undefined
      let page = await (ahead?.page ?? getChatMessages(token, accountIds.split(',')))
      const messages = [...page.items]
      // At first, as far back as the message the address names, within reason.
      for (let i = 0; !reached.current && i < 10 && page.next && BigInt(page.next) > BigInt(id); i++) {
        page = await getChatMessages(token, accountIds.split(','), page.next)
        messages.push(...page.items)
      }
      if (stale()) return
      now.answered = turn
      reached.current = true
      setChat((before) => withNewest(before, { messages, next: page.next }))
      setChatDone(true)
      if (turn !== now.turn) return
      if (follow.current) setPin((n) => n + 1)
      follow.current = false
    }
    load().catch(() => {
      // Without it, the thread the message is in is still shown.
      if (!stale() && turn === now.turn) setChatDone(true)
    })
  }, [accountIds, id, token, changes, known])

  // A chat is between the people it is with, so with more of them it is another
  // one, which starts from nothing: the new message window's Create group, with
  // those here chosen and room for whoever the reader adds.
  const openNewMessage = useNewMessage()
  const [startingWider, setStartingWider] = useState(false)
  const startWider = async (ids: string[]) => {
    if (!token || startingWider) return
    setStartingWider(true)
    try {
      const found = await getAccounts(ids, token)
      openNewMessage(ids.flatMap((id) => found.find((a) => a.id === id) ?? []))
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setStartingWider(false)
    }
  }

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
    const found = chat?.messages.length ? chat.messages : thread
    return {
      messages: byId([status, ...sent, ...found])
        .filter((m) => m.visibility === 'direct' && audienceKey(m) === audience && !deleted.has(m.id))
        .sort(oldestFirst),
      posts: thread.filter((m) => m.visibility !== 'direct').sort(oldestFirst),
    }
  }, [direct, status, context, chat, sent, deleted])
  const latest = messages.at(-1)
  // The message the box at the foot answers, when the reader picked one with
  // a bubble's Reply; otherwise the newest.
  const [answeringId, setAnsweringId] = useState<string | null>(null)
  const answering = messages.find((m) => m.id === answeringId)

  const ready = contextDone && (chatDone || !token)
  // Before the messages are painted, or the oldest would show for a moment.
  useLayoutEffect(() => {
    if (!direct || !ready || pin === pinned.current) return
    pinned.current = pin
    // The observer, not a dependency on the messages, follows the thread as it
    // grows: rerunning this on every refetch would cut the pin short.
    const stop = pinToBottom()
    return () => {
      stop()
      pinned.current = 0
    }
  }, [direct, ready, pin])

  // The message the address names is ringed among newer ones: those there
  // when the chat opened, not those said since.
  const [ringed, setRinged] = useState(false)
  useLayoutEffect(() => {
    if (ready) setRinged(messages.at(-1)?.id !== id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, id])

  // Messages arriving in this chat are shown as they come, and are read when
  // the reader is there to see them: the window showing, at the newest
  // message. Until then the chat stays unread; and scrolled further up, the
  // page stays where it is.
  const unread = useRef<string[] | null>(null)
  const chatPeople = direct && status ? audienceKey(status) : null
  useEffect(() => {
    if (ready && chatPeople !== null && chat?.messages.length) keepChat(chatPeople, { chat, context })
  }, [ready, chatPeople, chat, context])
  const readSeen = useCallback(() => {
    if (!token || !unread.current || !seesNewest()) return
    markChatRead(token, unread.current).catch(() => {})
    unread.current = null
  }, [token])
  useChatChanges((conversation) => {
    if (chatPeople === null) return
    if (conversation && chatKey(conversation.accountIds) !== chatPeople) return
    const seen = seesNewest()
    follow.current ||= atNewest()
    setChanges((n) => n + 1)
    if (!conversation?.unread) return
    unread.current = conversation.accountIds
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

  // Edits, reactions and deletions come on the reader's own stream, not the
  // messages'.
  const shown = useRef(messages)
  useEffect(() => {
    shown.current = messages
  }, [messages])
  const onEvent = useCallback((event: mastodon.streaming.Event) => {
    if (event.event === 'delete') {
      if (shown.current.some((m) => m.id === event.payload)) markDeleted(event.payload)
    } else if (event.event === 'status.update') {
      const edited = event.payload
      // A reaction under the newest message makes it taller: a reader at the
      // end of the chat stays there.
      if (shown.current.some((m) => m.id === edited.id) && atNewest()) setPin((n) => n + 1)
      const swap = (m: mastodon.v1.Status) => (m.id === edited.id ? edited : m)
      setStatus((s) => s && swap(s))
      setSent((all) => all.map(swap))
      setChat((c) => c && { ...c, messages: c.messages.map(swap) })
    }
  }, [])
  useStreamingSubscription({ enabled: direct, token: token ?? undefined, subscribe: subscribeUser, onEvent })

  // With its last message the chat is gone too, and there is nothing to stay
  // for: the list of chats is next, and this page not one to come back to.
  const navigate = useNavigate()
  const onDeleted = (gone: string) => {
    if (chatPeople === null || !chat || chat.next || shown.current.some((m) => m.id !== gone)) return
    chatEmptied(chatPeople, gone)
    // Once the question's entry is off the history, or it would be the one left.
    afterOverlay(() => window.setTimeout(() => {
      if ((location.state as { fromList?: boolean } | null)?.fromList) navigate(-1)
      else navigate('/messages', { replace: true })
    }))
  }

  const reloadAndPin = () => {
    load()
    setChanges((n) => n + 1)
    setPin((n) => n + 1)
  }

  const ancestors = context?.ancestors ?? []
  // Drawn at once, unless it answers something: the posts above it would push
  // it down as they came. Nor are they, or the replies, drawn before it, as
  // the thread may turn out to be a chat; without it, they are what there is.
  const drawn = status
    ? contextDone || !status.inReplyToId
    : !!error && (!!ancestors.length || !!context?.descendants.length)

  // A reply opens with itself at the top of the window, and what it answers
  // above, to scroll up to. One gone back to is where it was left instead
  // (`NavigationScroll`).
  const focused = useRef<HTMLDivElement>(null)
  const refreshes = useRefreshKey()
  const landing = !direct && drawn && !!status
  useLayoutEffect(() => {
    if (!landing || (navigationType === 'POP' && location.key !== 'default')) return
    if (landed.entry === location.key && landed.refreshes !== refreshes) return
    landed = { entry: location.key, refreshes }
    const land = () => {
      // With nothing above it, it is at the top already, under the heading.
      if (focused.current?.previousElementSibling) {
        focused.current.scrollIntoView({ block: 'start', behavior: 'instant' })
      }
    }
    const stop = holdAt(land)
    // `NavigationScroll` takes a new page to its top after this. Before the
    // page is seen, or slides in on a phone, it is back on the post.
    let left = false
    queueMicrotask(() => { if (!left) land() })
    return () => {
      left = true
      stop()
    }
  }, [landing, navigationType, location.key, refreshes])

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

  const others = (chatPeople ?? '').split(',').filter(Boolean)
  // As the Messages list named them. Without it, the names of those who are
  // only mentioned come with the messages, and none is shown until then
  // rather than one that changes.
  const names: [string, { name: string; emojis: EmojiList }][] = known?.people.length
    ? known.people.map((a) => [a.id, { name: a.displayName || a.username, emojis: a.emojis }])
    : status && (ready || others.join() === status.account.id)
      ? participantNames(messages.length ? messages : [status], readerId())
      : []
  const heading = useChatHeading(
    token,
    chatPeople,
    // Every name with its emoji, as the Messages list draws them.
    <AnimateEmoji as="span">
      {names.map(([key, { name, emojis }], i) => (
        <span key={key}>
          {i > 0 && ', '}
          <EmojiText text={name} emojis={emojis} />
        </span>
      ))}
    </AnimateEmoji>,
    token && latest
      ? async (name) => {
          // Everyone in the chat reads who renamed it, in whatever they read
          // it with, so the server takes the name only from a message with it.
          const said = t({ id: 'eunha.chat_name.changed', defaultMessage: 'Changed the group name to “{name}”.' }, { name })
          const posted = await postStatus(token, {
            status: statusToTextMentions(latest, readerId()) + said,
            visibility: 'direct',
            inReplyToId: latest.id,
            quoteApprovalPolicy: 'nobody',
            onlyMention: others,
            chatName: name,
          })
          setSent((held) => [...held, posted])
          reloadAndPin()
        }
      : undefined,
  )

  if (direct && status) {
    return (
      <div className={cn('page-frame flex flex-col', token && latest && 'pb-(--tab-bar-height)')}>
        <TopBar compose={false} at="/messages" />
        <PageHeader
          title={heading.title}
          back="/messages"
        >
          {heading.action}
          {token && others.length > 0 && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t({ id: 'eunha.messages.new_with_more_people', defaultMessage: 'Start a new chat with more people' })}
              title={t({ id: 'eunha.messages.new_with_more_people', defaultMessage: 'Start a new chat with more people' })}
              disabled={startingWider}
              onClick={() => void startWider(others)}
            >
              <UserPlus />
            </Button>
          )}
        </PageHeader>

        {!ready ? (
          <ChatLoading />
        ) : (
          <>
            {posts.length > 0 && <TimelineStack>{posts.map((s) => render(s))}</TimelineStack>}
            <PageBody className="flex flex-col">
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
                  onDeleted={onDeleted}
                />
              )}
            </PageBody>
          </>
        )}

        {token && latest && (
          // No rule above the box, as a chat window has none: the solid
          // ground is what keeps messages from showing through. The frame
          // drops its own bottom padding for it (above), so the gap under
          // the box is the same scrolled to the end as anywhere else.
          <div data-at-foot className="bg-background sticky bottom-(--tab-bar-height) z-20 mt-auto pt-3 pb-3">
            <MessageComposer
              token={token}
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
                setAnsweringId(null)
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
      {/* What is written here is a reply, which has its own box. */}
      <TopBar compose={false} />
      <PageHeader title={t({ id: 'eunha.status_thread.post', defaultMessage: 'Post' })} back="/" />
      {error && (
        <PageBody>
          <p className="text-destructive text-sm">{error}</p>
        </PageBody>
      )}

      {!drawn && !error && <ThreadSkeleton />}
      {drawn && (
        <TimelineStack>
          {/* The posts above lead into the focused one, each joined to the
              next by a line between their avatars, as on X. */}
          <div>
            {ancestors.map((s, i) =>
              render(s, false, (ancestors[i + 1] ?? status)?.inReplyToId === s.id),
            )}
            {/* The focused post needs no frame: X marks it by its larger
                text and the full date under it. */}
            {status && <div ref={focused}>{render(status, true)}</div>}
          </div>
          {status && token && <ReplyBox key={status.id} status={status} token={token} onPosted={load} />}
          {/* Replies come in runs: a reply to the post just above it joins
              that post's run, with a line between them and no rule. */}
          {replyRuns(context?.descendants ?? []).map((run, n) => (
            <div key={run[0].id} data-replies={n === 0 || undefined}>
              {run.map((s, i) => render(s, false, i < run.length - 1))}
            </div>
          ))}
        </TimelineStack>
      )}
      {refresh && status && (
        <ListFetching>
          {t({ id: 'eunha.status_thread.fetching_posts', defaultMessage: 'Fetching the rest of this thread from other sites' })}
        </ListFetching>
      )}
    </div>
  )
}
