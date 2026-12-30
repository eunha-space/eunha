import { useEffect, useState } from 'react'
import { FormattedMessage } from 'react-intl'
import { Link } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { getFamiliarFollowers } from '../api.ts'
import { AccountLink } from '@/components/account-hover-card.tsx'
import { DisplayName } from '@/components/emoji.tsx'
import { Avatar, AvatarFallback, AvatarGroup, AvatarImage } from '@/components/ui/avatar.tsx'
import { kept } from '@/lib/kept.ts'
import { t } from '@/i18n.tsx'

const AVATARS = 3

const familiar = kept<mastodon.v1.Account[]>(50)

function Name({ account }: { account: mastodon.v1.Account }) {
  return (
    <AccountLink
      account={account}
      className="text-foreground font-medium wrap-anywhere no-underline hover:underline"
    >
      <DisplayName account={account} />
    </AccountLink>
  )
}

/**
 * Who among those the reader follows follows an account, for its profile:
 * undefined while that is not known, and nobody if the server does not say, or
 * without an account to ask about.
 */
export function useFamiliarFollowers(accountId: string | null, token: string | null) {
  const [answer, setAnswer] = useState<{ id: string; accounts: mastodon.v1.Account[] }>()

  useEffect(() => {
    if (!accountId || !token) return
    let cancelled = false
    getFamiliarFollowers(accountId, token)
      .then((accounts) => {
        familiar.set(accountId, accounts)
        if (!cancelled) setAnswer({ id: accountId, accounts })
      })
      .catch(() => {
        if (!cancelled) setAnswer({ id: accountId, accounts: familiar.get(accountId) ?? [] })
      })
    return () => {
      cancelled = true
    }
  }, [accountId, token])

  if (!accountId || !token) return []
  return answer?.id === accountId ? answer.accounts : familiar.get(accountId)
}

/**
 * Those `useFamiliarFollowers` found, on the profile, as Mastodon's
 * `FamiliarFollowers`. Nothing while they are not known, as there are often
 * none: the posts under it wait to be drawn until then, so that they stay where
 * they are. Unlike Mastodon's, their pictures and the others past the two named
 * lead to a list of them all (`AccountList`).
 */
export function FamiliarFollowers({
  acct,
  accounts,
}: {
  acct: string
  accounts: mastodon.v1.Account[] | undefined
}) {
  if (!accounts?.length) return null
  const list = `/@${acct}/followers_you_know`
  const name1 = <Name account={accounts[0]} />
  const name2 = accounts.length > 1 && <Name account={accounts[1]} />

  return (
    <div className="text-muted-foreground mt-3 flex items-center gap-2 text-sm">
      <Link
        to={list}
        aria-label={t({ id: 'eunha.profile.followers_you_know', defaultMessage: 'Followers you know' })}
        className="shrink-0 no-underline"
      >
        <AvatarGroup>
          {accounts.slice(0, AVATARS).map((account) => (
            <Avatar key={account.id} size="sm">
              <AvatarImage src={account.avatarStatic} alt="" />
              <AvatarFallback acct={account.acct} />
            </Avatar>
          ))}
        </AvatarGroup>
      </Link>
      <p className="min-w-0">
        {accounts.length === 1 ? (
          <FormattedMessage
            id="account.familiar_followers_one"
            defaultMessage="Followed by {name1}"
            values={{ name1 }}
          />
        ) : accounts.length === 2 ? (
          <FormattedMessage
            id="account.familiar_followers_two"
            defaultMessage="Followed by {name1} and {name2}"
            values={{ name1, name2 }}
          />
        ) : (
          <FormattedMessage
            id="account.familiar_followers_many"
            defaultMessage="Followed by {name1}, {name2}, and <others>{othersCount, plural, one {one other you know} other {# others you know}}</others>"
            values={{
              name1,
              name2,
              othersCount: accounts.length - 2,
              others: (text) => (
                <Link to={list} className="text-foreground font-medium no-underline hover:underline">
                  {text}
                </Link>
              ),
            }}
          />
        )}
      </p>
    </div>
  )
}
