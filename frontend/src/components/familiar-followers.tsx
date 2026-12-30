import { useEffect, useState } from 'react'
import { FormattedMessage } from 'react-intl'

import type { mastodon } from '../masto.ts'
import { getFamiliarFollowers } from '../api.ts'
import { AccountLink } from '@/components/account-hover-card.tsx'
import { AccountRow } from '@/components/account-row.tsx'
import { DisplayName } from '@/components/emoji.tsx'
import { Avatar, AvatarFallback, AvatarGroup, AvatarImage } from '@/components/ui/avatar.tsx'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx'
import { kept } from '@/lib/kept.ts'
import { Skeleton } from '@/components/ui/skeleton.tsx'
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
 * `FamiliarFollowers`. Their line has its room while they are not known, and
 * there is no line if there are none: the posts under it wait to be drawn until
 * then, so that they stay where they are. Unlike Mastodon's, the others past
 * the two named open a list of them all.
 */
export function FamiliarFollowers({ accounts }: { accounts: mastodon.v1.Account[] | undefined }) {
  const [open, setOpen] = useState(false)

  if (!accounts) {
    return (
      <div aria-hidden data-familiar-followers className="mt-3 flex h-6 items-center gap-2">
        <Skeleton className="size-6 rounded-full" />
        <Skeleton className="h-3 w-48" />
      </div>
    )
  }
  if (accounts.length === 0) return null
  const name1 = <Name account={accounts[0]} />
  const name2 = accounts.length > 1 && <Name account={accounts[1]} />

  return (
    <div data-familiar-followers className="text-muted-foreground mt-3 flex items-center gap-2 text-sm">
      {/* The names beside them say who they are. */}
      <AvatarGroup aria-hidden className="shrink-0">
        {accounts.slice(0, AVATARS).map((account) => (
          <Avatar key={account.id} size="sm">
            <AvatarImage src={account.avatarStatic} alt="" />
            <AvatarFallback acct={account.acct} />
          </Avatar>
        ))}
      </AvatarGroup>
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
                <button
                  type="button"
                  className="text-foreground cursor-pointer font-medium hover:underline"
                  onClick={() => setOpen(true)}
                >
                  {text}
                </button>
              ),
            }}
          />
        )}
      </p>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[80dvh] grid-rows-[auto_minmax(0,1fr)]">
          <DialogHeader>
            <DialogTitle>
              {t({ id: 'eunha.profile.followers_you_know', defaultMessage: 'Followers you know' })}
            </DialogTitle>
          </DialogHeader>
          <div className="-mx-2 overflow-y-auto">
            {accounts.map((account) => (
              <AccountRow key={account.id} account={account} />
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
