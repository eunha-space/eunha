import { useEffect, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { findChatWith, lookupAccount, markChatRead } from '../api.ts'
import { getActiveAccountId, getToken } from '../auth.ts'
import { SignInNote } from '@/components/page-notes.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { PageBody, PageHeader } from '@/components/page-header.tsx'
import { DisplayName } from '@/components/emoji.tsx'
import { Handle } from '@/components/handle.tsx'
import { useChatHeading } from '@/components/chat-name.tsx'
import { MessageComposer } from '@/components/message-composer.tsx'
import { ChatLoading } from '@/components/skeletons.tsx'
import { knowMessage } from '@/lib/open-chats.ts'
import { t } from '@/i18n.tsx'
import { errorMessage } from '@/lib/utils.ts'

/**
 * `/messages/@acct`: the chat with one account, where a profile's Message
 * button leads, or `/messages/@acct,@acct` with several, where the new message
 * window does. One the reader already has with exactly those people opens as
 * the Messages list opens it; without one, this is that view with nothing in
 * it yet, and the first message sent moves to the chat it starts.
 */
export default function MessageWith() {
  const { acct = '' } = useParams()
  const handles = [...new Set(acct.split(',').map((h) => h.trim().replace(/^@/, '')).filter(Boolean))]
  const people = handles.join()
  const token = getToken()
  const navigate = useNavigate()
  // Whoever leads here hands over the accounts it shows, so the page need not
  // look them up again.
  const handed = (useLocation().state as { accounts?: mastodon.v1.Account[] } | null)?.accounts
  const [found, setFound] = useState<{ people: string; accounts: mastodon.v1.Account[] } | null>(null)
  const accounts =
    handed && handed.map((a) => a.acct).join() === people
      ? handed
      : found?.people === people ? found.accounts : null
  const [fresh, setFresh] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!token) return
    let active = true
    setError(null)
    setFresh(false)
    Promise.resolve(accounts ?? Promise.all(handles.map((h) => lookupAccount(h, token))))
      .then(async (accounts) => {
        if (!active) return
        setFound({ people, accounts })
        const chat = await findChatWith(token, accounts.map((a) => a.id))
        if (!active) return
        const last = chat?.lastStatus
        if (chat && last) {
          if (chat.unread) markChatRead(token, chat.id).catch(() => {})
          knowMessage(last, chat.accounts)
          navigate(`/@${last.account.acct}/${last.id}`, { replace: true })
        } else {
          setFresh(true)
        }
      })
      .catch((e) => {
        if (active) setError(errorMessage(e))
      })
    return () => {
      active = false
    }
    // The accounts are looked up again only when the address changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [people, token, navigate])

  const name = accounts
    ? accounts.map((a) => a.displayName || a.username).join(', ')
    : handles.map((h) => `@${h}`).join(', ')

  const ids = accounts?.map((a) => a.id).filter((id) => id !== getActiveAccountId())
  const heading = useChatHeading(
    token,
    ids ? [...new Set(ids)].sort().join(',') : null,
    handles.map((h, i) => (
      <span key={h}>
        {i > 0 && ', '}
        {accounts ? <DisplayName account={accounts[i]} /> : <Handle acct={h} />}
      </span>
    )),
    // One with a message in it is opened at that instead.
    false,
  )

  return (
    <div className="page-frame flex flex-col pb-(--tab-bar-height)">
      <TopBar compose={false} />
      <PageHeader
        title={heading.title}
        back="/messages"
      >
        {heading.action}
      </PageHeader>
      {!token ? (
        <PageBody>
          <SignInNote>
            {t({ id: 'eunha.messages.sign_in_to_read_your_messages', defaultMessage: 'Sign in to read your messages.' })}
          </SignInNote>
        </PageBody>
      ) : error ? (
        <PageBody>
          <p className="text-destructive text-sm">{error}</p>
        </PageBody>
      ) : !fresh || !accounts ? (
        <ChatLoading />
      ) : (
        <>
          <p className="text-muted-foreground py-8 text-center text-sm">
            {t(
              { id: 'eunha.messages.no_messages_with', defaultMessage: 'No messages with {name} yet.' },
              { name },
            )}
          </p>
          {/* At the foot, as in a thread: the box the chat is answered from. */}
          <div className="bg-background sticky bottom-(--tab-bar-height) z-20 mt-auto pt-3 pb-3">
            <MessageComposer
              token={token}
              to={accounts}
              onPosted={(posted) => {
                knowMessage(posted, accounts)
                navigate(`/@${posted.account.acct}/${posted.id}`, { replace: true })
              }}
            />
          </div>
        </>
      )}
    </div>
  )
}
