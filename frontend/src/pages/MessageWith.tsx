import { useEffect, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { findConversationWith, lookupAccount, markConversationRead } from '../api.ts'
import { beginLogin, getToken } from '../auth.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { PageHeader } from '@/components/page-header.tsx'
import { DisplayName } from '@/components/emoji.tsx'
import { MessageComposer } from '@/components/message-composer.tsx'
import { FeedSkeleton } from '@/components/skeletons.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Card, CardContent } from '@/components/ui/card.tsx'
import { t } from '@/i18n.tsx'
import { errorMessage } from '@/lib/utils.ts'

/**
 * `/messages/@acct`: the conversation with one account, where a profile's
 * Message button leads. A conversation the reader already has with that
 * account alone opens as its thread, the chat view the Messages list opens;
 * without one, this is that view with nothing in it yet, and the first
 * message sent moves to the thread it starts.
 */
export default function MessageWith() {
  const { acct = '' } = useParams()
  const handle = acct.replace(/^@/, '')
  const token = getToken()
  const navigate = useNavigate()
  // The profile hands over the account it shows, so the page need not look
  // it up again.
  const handed = (useLocation().state as { account?: mastodon.v1.Account } | null)?.account
  const [account, setAccount] = useState<mastodon.v1.Account | null>(
    handed && handed.acct === handle ? handed : null,
  )
  const [fresh, setFresh] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!token) return
    let active = true
    setError(null)
    setFresh(false)
    const found = account?.acct === handle ? Promise.resolve(account) : lookupAccount(handle, token)
    found
      .then(async (acc) => {
        if (!active) return
        setAccount(acc)
        const conversation = await findConversationWith(token, acc.id)
        if (!active) return
        const last = conversation?.lastStatus
        if (conversation && last) {
          if (conversation.unread) markConversationRead(token, conversation.id).catch(() => {})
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
    // The account is looked up again only when the address changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, token, navigate])

  const name = account ? account.displayName || account.username : `@${handle}`

  return (
    <div className="page-frame flex flex-col pb-(--tab-bar-height)">
      <TopBar compose={false} />
      <PageHeader title={account ? <DisplayName account={account} /> : name} back="/messages" />
      {!token ? (
        <Card>
          <CardContent className="space-y-3 py-6 text-center">
            <p className="text-muted-foreground text-sm">
              {t({ id: 'eunha.messages.sign_in_to_read_your_messages', defaultMessage: 'Sign in to read your messages.' })}
            </p>
            <Button onClick={() => void beginLogin()}>{t({ id: 'mastodon.user_mailer.welcome.sign_in_action', defaultMessage: 'Sign in' })}</Button>
          </CardContent>
        </Card>
      ) : error ? (
        <p className="text-destructive text-sm">{error}</p>
      ) : !fresh || !account ? (
        <FeedSkeleton count={2} />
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
              to={account}
              onPosted={(posted) => navigate(`/@${posted.account.acct}/${posted.id}`, { replace: true })}
            />
          </div>
        </>
      )}
    </div>
  )
}
