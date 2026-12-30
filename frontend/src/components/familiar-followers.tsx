import { useEffect, useState } from 'react'
import { FormattedMessage } from 'react-intl'
import { useLocation } from 'react-router-dom'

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
// Whether a visit had room for them before they were known, by its place in the
// history: gone back to, the page is as tall as it was left.
const rooms = kept<boolean>(50)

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
 * Who among those the reader follows follows this account, on its profile, as
 * Mastodon's `FamiliarFollowers`. Their line has its room while they are not
 * known, and keeps it for that visit if there turn out to be none, so that the
 * posts under it stay where they are; opened anew, such a profile has no such
 * line. Unlike Mastodon's, the others past the two named open a list of them
 * all.
 *
 * Keyed by the account where it is used, so it never shows another's.
 */
export function FamiliarFollowers({ accountId, token }: { accountId: string; token: string }) {
  const [accounts, setAccounts] = useState(() => familiar.get(accountId))
  const { key } = useLocation()
  const [room] = useState(() => rooms.get(key) ?? !accounts)
  useEffect(() => rooms.set(key, room), [key, room])
  const [asked, setAsked] = useState(false)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    getFamiliarFollowers(accountId, token)
      .then((found) => {
        familiar.set(accountId, found)
        if (!cancelled) setAccounts(found)
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setAsked(true)
      })
    return () => {
      cancelled = true
    }
  }, [accountId, token])

  if (!accounts?.length) {
    if (!room) return null
    return (
      <div aria-hidden className="mt-3 flex h-6 items-center gap-2">
        {!accounts && !asked && (
          <>
            <Skeleton className="size-6 rounded-full" />
            <Skeleton className="h-3 w-48" />
          </>
        )}
      </div>
    )
  }
  const name1 = <Name account={accounts[0]} />
  const name2 = accounts.length > 1 && <Name account={accounts[1]} />

  return (
    <div className="text-muted-foreground mt-3 flex items-center gap-2 text-sm">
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
