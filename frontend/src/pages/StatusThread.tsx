import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigationType, useParams } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { followRefresh } from '@/lib/follow-refresh.ts'
import { ListFetched, ListFetching, useFetchedMark } from '@/components/infinite-scroll.tsx'
import { getStatus, getStatusContextWithRefresh, type AsyncRefreshHeader } from '../api.ts'
import { getToken } from '../auth.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { PageHeader } from '@/components/page-header.tsx'
import { AnimateEmoji, EmojiText, type EmojiList } from '@/components/emoji.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { excerpt, isOneConversation, MessageList, readerId } from '@/components/message-bubble.tsx'
import { MessageComposer } from '@/components/message-composer.tsx'
import { useComposeModal } from '@/components/compose-modal.tsx'
import { Users } from 'lucide-react'
import { FeedSkeleton } from '@/components/skeletons.tsx'
import { cn, errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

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
  const { openCompose } = useComposeModal()

  const [status, setStatus] = useState<mastodon.v1.Status | null>(null)
  const [context, setContext] = useState<mastodon.v1.Context | null>(null)
  const [contextDone, setContextDone] = useState(false)
  const [refresh, setRefresh] = useState<AsyncRefreshHeader | null>(null)
  // A checkmark in the fetching line's place, once the thread is all here.
  const [fetched, markFetched] = useFetchedMark()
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
      .then((finished) => {
        if (finished && !cancelled) markFetched()
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setRefresh(null)
      })
    return () => {
      cancelled = true
    }
  }, [refresh, id, token, markFetched])

  // A direct message's thread reads as a chat: every message in the order it
  // was sent, oldest at the top, newest at the bottom, rather than the
  // focused post with its ancestors above and its reply tree below.
  const direct = status?.visibility === 'direct'
  const messages = useMemo(() => {
    if (!direct || !status) return []
    const all = [...(context?.ancestors ?? []), status, ...(context?.descendants ?? [])]
    return all.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }, [direct, status, context])
  const latest = messages.at(-1)
  // The message the box at the foot answers, when the reader picked one with
  // a bubble's Reply; otherwise the newest.
  const [answeringId, setAnsweringId] = useState<string | null>(null)
  const answering = messages.find((m) => m.id === answeringId)

  useEffect(() => {
    if (!direct || !contextDone || pin === pinned.current) return
    pinned.current = pin
    // The observer, not a dependency on the messages, follows the thread as it
    // grows: rerunning this on every refetch would cut the pin short.
    return pinToBottom()
  }, [direct, contextDone, pin])

  const reloadAndPin = () => {
    load()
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
    const names = participantNames(messages, readerId())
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
        />

        {!contextDone ? (
          <FeedSkeleton count={3} />
        ) : (
          <>
            {isOneConversation(messages) ? (
              <MessageList
                messages={messages}
                token={token ?? ''}
                focusedId={status.id}
                onReply={(replyTo) => setAnsweringId(replyTo.id === latest?.id ? null : replyTo.id)}
              />
            ) : (
              <>
                {/* Mastodon has no group: each post goes to the people it
                    mentions. Once that changes partway, a chat would claim
                    everyone saw everything, so the thread is shown as posts,
                    each with its own audience. */}
                <p className="text-muted-foreground mb-2 flex items-start gap-1.5 text-xs">
                  <Users className="mt-0.5 size-3.5 shrink-0" />
                  {t({ id: 'eunha.messages.audience_changes', defaultMessage: 'Not everyone here was sent every message, so this thread is shown as posts.' })}
                </p>
                <TimelineStack>
                  {messages.map((s) => (
                    <div
                      key={s.id}
                      // The post the link pointed at keeps its highlight only
                      // when it is not simply the newest.
                      className={cn(s.id === status.id && s.id !== latest?.id && 'bg-primary/5')}
                    >
                      {render(s)}
                    </div>
                  ))}
                </TimelineStack>
              </>
            )}
          </>
        )}

        {token && latest && (
          // No rule above the box, as a chat window has none: the solid
          // ground is what keeps messages from showing through. The frame
          // drops its own bottom padding for it (above), so the gap under
          // the box is the same scrolled to the end as anywhere else.
          <div className="bg-background sticky bottom-(--tab-bar-height) z-20 mt-auto pt-3 pb-3">
            <MessageComposer
              token={token}
              replyTo={answering ?? latest}
              quoting={
                answering
                  ? (answering.account.id === readerId()
                      ? t({ id: 'eunha.messages.you', defaultMessage: 'You' })
                      : answering.account.displayName || answering.account.username) +
                    ': ' +
                    excerpt(answering.content)
                  : undefined
              }
              onCancelQuoting={() => setAnsweringId(null)}
              onPosted={() => {
                setAnsweringId(null)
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
      {fetched && !refresh && status && <ListFetched />}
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
