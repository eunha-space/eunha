import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { ChevronRight, Inbox, Plus, Trash2 } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { deleteChat, getChats, markChatRead } from '../api.ts'
import { getToken } from '../auth.ts'
import { useMessageRequestCount } from '../hooks/use-message-request-count.ts'
import { preloadList, useInfinitePaginator } from '../hooks/use-infinite-paginator.ts'
import { useAnimatedImage } from '../hooks/use-animated-image.ts'
import { EmptyNote, FeedError, SignInNote } from '@/components/page-notes.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { PageBody, PageHeader } from '@/components/page-header.tsx'
import { RelativeTime } from '@/components/relative-time.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { useComposeModal } from '@/components/compose-modal.tsx'
import { useConfirm } from '@/components/confirm.tsx'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { Button } from '@/components/ui/button.tsx'
import { useChatChanges } from '@/lib/chat-changes.ts'
import { fetchAhead, knowMessage } from '@/lib/open-chats.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { AnimateEmoji, EmojiText } from '@/components/emoji.tsx'
import { audienceKey, excerpt } from '@/components/message-bubble.tsx'
import { AccountListSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

function participants(accounts: mastodon.v1.Account[]): string {
  if (accounts.length === 0) return t({ id: 'eunha.messages.you', defaultMessage: 'You' })
  return accounts.map((a) => a.displayName || a.username).join(', ')
}

function ConversationRow({
  conversation,
  token,
  onRead,
  onRemoved,
}: {
  conversation: mastodon.v1.Conversation
  token: string
  onRead: (id: string) => void
  onRemoved: (id: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const confirm = useConfirm()
  const last = conversation.lastStatus
  const accounts = conversation.accounts
  const lead = accounts[0]
  const avatar = useAnimatedImage(lead?.avatar, lead?.avatarStatic)
  const name = participants(accounts)
  // Without a last status there is no thread to open and nothing to preview,
  // so the row is a dead end — the server can return one after its only post
  // was deleted.
  const href = last ? `/@${last.account.acct}/${last.id}` : null

  const open = () => {
    if (last) knowMessage(last, accounts)
    if (conversation.unread) {
      // At once, so that the list has it as read on coming back to it.
      onRead(conversation.id)
      markChatRead(token, conversation.id).catch(() => {})
    }
  }

  const remove = async () => {
    if (busy) return
    const sure = await confirm({
      title: t({ id: 'eunha.messages.delete_title', defaultMessage: 'Delete your conversation with {name}?' }, { name }),
      // The server takes it off the list and leaves the messages where they are.
      description: t({ id: 'eunha.messages.delete_description', defaultMessage: 'It leaves your list only. The people in it keep their messages.' }),
      confirm: t({ id: 'confirmations.delete.confirm', defaultMessage: 'Delete' }),
      destructive: true,
    })
    if (!sure) return
    setBusy(true)
    try {
      await deleteChat(token, conversation.id)
      onRemoved(conversation.id)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const inner = (
    <>
      <div className="relative shrink-0">
        <Avatar className="size-10" {...avatar.hover}>
          <AvatarImage src={avatar.src} alt="" />
          <AvatarFallback>{name.slice(0, 1).toUpperCase()}</AvatarFallback>
        </Avatar>
        {conversation.unread && (
          <span
            className="bg-primary absolute -top-0.5 -right-0.5 size-2.5 rounded-full"
            aria-label={t({ id: 'eunha.messages.unread', defaultMessage: 'Unread' })}
          />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          {/* Mastodon's `conversation__content__names`: every name, with its
              emoji, animating together on hover. */}
          <AnimateEmoji
            as="span"
            className={cn('truncate text-sm', conversation.unread && 'font-semibold')}
          >
            {accounts.length === 0
              ? name
              : accounts.map((a, i) => (
                  <span key={a.id}>
                    {i > 0 && ', '}
                    <EmojiText text={a.displayName || a.username} emojis={a.emojis} />
                  </span>
                ))}
          </AnimateEmoji>
          {last && (
            <span className="text-muted-foreground shrink-0 text-xs">
              <RelativeTime value={last.createdAt} />
            </span>
          )}
        </div>
        <p className="text-muted-foreground truncate text-sm">
          {last ? (
            <EmojiText text={excerpt(last)} emojis={last.emojis} />
          ) : (
            t({ id: 'eunha.messages.no_messages_left', defaultMessage: 'No messages left in this thread.' })
          )}
        </p>
      </div>
    </>
  )

  return (
    <div className="flex items-center gap-2">
      {href ? (
        <Link
          to={href}
          onPointerDown={() => last && fetchAhead(audienceKey(last), last)}
          onClick={open}
          className="hover:bg-muted/50 flex min-w-0 flex-1 items-center gap-3 rounded-lg p-2 no-underline"
        >
          {inner}
        </Link>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-3 p-2">{inner}</div>
      )}
      <Button
        variant="ghost"
        size="icon"
        aria-label={t({ id: 'eunha.messages.delete_conversation_with', defaultMessage: 'Delete conversation with {name}' }, { name })}
        disabled={busy}
        onClick={() => void remove()}
      >
        <Trash2 />
      </Button>
    </div>
  )
}

// In the column's title bar, at its end, for someone signed in. Opening with
// `messageTo: []` starts an unaddressed message, whose To field comes first.
export function NewMessageButton() {
  const { openCompose } = useComposeModal()
  if (!getToken()) return null
  return (
    <Button size="xs" onClick={() => openCompose({ messageTo: [] })}>
      <Plus /> {t({ id: 'messages.new', defaultMessage: 'New' })}
    </Button>
  )
}

// Whom a chat is with, which is what makes it the same chat.
const peopleIn = (c: mastodon.v1.Conversation) => c.accounts.map((a) => a.id).sort().join(',')

// Messages from people the reader does not follow and has not written to are
// held as requests, so the list says that they are there.
function MessageRequestsLink({ token }: { token: string }) {
  const count = useMessageRequestCount(token)
  if (count === 0) return null
  return (
    <Link
      to="/notifications/requests"
      className="hover:bg-muted/50 mb-1 flex items-center gap-3 rounded-lg p-2 text-sm font-medium no-underline"
    >
      <span className="bg-muted flex size-10 shrink-0 items-center justify-center rounded-full">
        <Inbox className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        {t(
          { id: 'eunha.messages.message_requests', defaultMessage: '{count, plural, one {Message request from # person} other {Message requests from # people}}' },
          { count },
        )}
      </span>
      <ChevronRight className="text-muted-foreground size-4 shrink-0" />
    </Link>
  )
}

/** Fetches the newest chats before the page is opened. */
export const preloadMessages = (token: string) =>
  preloadList<mastodon.v1.Conversation>(() => getChats(token), [token], 'messages')

export function MessagesFeed() {
  const token = getToken()
  const feed = useInfinitePaginator<mastodon.v1.Conversation>(
    () => getChats(token ?? ''),
    [token],
    'messages',
  )
  const conversations = feed.items

  // A message arrived, or a chat was read: the newest chats go in at the top,
  // each in place of what the list had of it. A burst is asked about once.
  const { mutate } = feed
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  useChatChanges(() => {
    if (!token) return
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      getChats(token)
        .next()
        .then(({ value }) => {
          const newest: mastodon.v1.Conversation[] = value ?? []
          const people = new Set(newest.map(peopleIn))
          const ids = new Set(newest.map((c) => c.id))
          mutate((items) => [...newest, ...items.filter((c) => !people.has(peopleIn(c)) && !ids.has(c.id))])
        })
        .catch(() => {})
    }, 200)
  })

  if (!token) {
    return (
      <SignInNote>
        {t({ id: 'eunha.messages.sign_in_to_read_your_messages', defaultMessage: 'Sign in to read your messages.' })}
      </SignInNote>
    )
  }

  return (
    <>
      <MessageRequestsLink token={token} />
      {feed.error && <FeedError onRetry={feed.reload}>{feed.error}</FeedError>}
      <div className="space-y-1">
        {conversations === null && !feed.error && (
          <AccountListSkeleton />
        )}
        {conversations?.map((c) => (
          <ConversationRow
            key={c.id}
            conversation={c}
            token={token}
            onRead={(id) =>
              feed.mutate((items) =>
                items.map((item) => (item.id === id ? { ...item, unread: false } : item)),
              )
            }
            onRemoved={(id) => feed.mutate((items) => items.filter((i) => i.id !== id))}
          />
        ))}
        {conversations?.length === 0 && (
          <EmptyNote>
            {t({ id: 'eunha.messages.no_messages_yet_a_message_you', defaultMessage: 'No messages yet. A message you send or receive shows up here.' })}
          </EmptyNote>
        )}
        <InfiniteScroll
          onLoadMore={feed.loadMore}
          loading={feed.loadingMore}
          done={feed.done}
          hasItems={!!conversations?.length}
        />
      </div>
    </>
  )
}

export default function Messages() {
  return (
    <>
      <div className="page-frame">
        <TopBar />
        <PageHeader title={t({ id: 'tabs_bar.messages', defaultMessage: 'Messages' })}>
          <NewMessageButton />
        </PageHeader>
        <PageBody>
          <MessagesFeed />
        </PageBody>
      </div>
    </>
  )
}
