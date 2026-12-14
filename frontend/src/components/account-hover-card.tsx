import { useEffect, useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { FormattedMessage } from 'react-intl'

import type { mastodon } from '../masto.ts'
import { getRelationship } from '../api.ts'
import { getToken } from '../auth.ts'
import { getMeId } from '../me.ts'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card.tsx'
import { DisplayName, EmojiHtml } from '@/components/emoji.tsx'
import { FollowButton } from '@/components/follow-button.tsx'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { useContentLinks } from '@/hooks/use-content-links.ts'
import { localizeLinks } from '@/lib/content.ts'

/** A link to an account's profile that, hovered for a moment, shows a card
 *  of the account with a follow button, as Mastodon's web client does
 *  (`HoverCardController`). A tap or a click still just follows the link. */
export function AccountLink({
  account,
  children,
  ...props
}: { account: mastodon.v1.Account; children: ReactNode } & Omit<
  ComponentProps<typeof Link>,
  'to'
>) {
  return (
    <HoverCard>
      <HoverCardTrigger
        delay={500}
        closeDelay={200}
        render={<Link to={`/@${account.acct}`} {...props} />}
      >
        {children}
      </HoverCardTrigger>
      <HoverCardContent align="start" className="w-72 p-3">
        <AccountCard account={account} />
      </HoverCardContent>
    </HoverCard>
  )
}

// Mounted only while the card is open, so the relationship is asked for when
// someone looks, not for every name on the page.
function AccountCard({ account }: { account: mastodon.v1.Account }) {
  const token = getToken()
  const isSelf = account.id === getMeId()
  const onLinkClick = useContentLinks()
  const note = useMemo(() => localizeLinks(account.note), [account.note])
  const [relationship, setRelationship] = useState<mastodon.v1.Relationship | null>(null)
  const avatar = useAnimatedImage(account.avatar, account.avatarStatic)
  const name = account.displayName || account.username

  useEffect(() => {
    if (!token || isSelf) return
    let cancelled = false
    getRelationship(account.id, token)
      .then((r) => {
        if (!cancelled && r) setRelationship(r)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [account.id, token, isSelf])

  return (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-2">
        <Link to={`/@${account.acct}`} className="shrink-0" {...avatar.hover}>
          <Avatar className="size-12">
            <AvatarImage src={avatar.src} alt="" />
            <AvatarFallback>{name.slice(0, 1).toUpperCase()}</AvatarFallback>
          </Avatar>
        </Link>
        {token && relationship && (
          <FollowButton
            account={account}
            relationship={relationship}
            token={token}
            onChange={setRelationship}
          />
        )}
      </div>
      <div className="min-w-0">
        <Link
          to={`/@${account.acct}`}
          className="block truncate font-semibold no-underline hover:underline"
        >
          <DisplayName account={account} />
        </Link>
        <div className="text-muted-foreground truncate">@{account.acct}</div>
      </div>
      {account.note && (
        <EmojiHtml
          html={note}
          emojis={account.emojis}
          onClick={onLinkClick}
          className="prose-sm line-clamp-4 break-words [&_p]:m-0"
        />
      )}
      <div className="text-muted-foreground flex gap-3">
        <Link to={`/@${account.acct}/following`} className="no-underline hover:underline">
          <FormattedMessage
            id='account.following_counter'
            defaultMessage='{count, plural, one {{counter} following} other {{counter} following}}'
            values={{ count: account.followingCount, counter: <b className="text-foreground">{account.followingCount}</b> }}
          />
        </Link>
        <Link to={`/@${account.acct}/followers`} className="no-underline hover:underline">
          <FormattedMessage
            id='account.followers_counter'
            defaultMessage='{count, plural, one {{counter} follower} other {{counter} followers}}'
            values={{ count: account.followersCount, counter: <b className="text-foreground">{account.followersCount}</b> }}
          />
        </Link>
      </div>
    </div>
  )
}
