import { koreanBreaks } from '@/lib/korean.ts'
import { cn } from '@/lib/utils.ts'
import { useEffect, useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { FormattedMessage } from 'react-intl'
import { ExternalLink } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { getAccount, getRelationship } from '../api.ts'
import { getToken } from '../auth.ts'
import { getMeId } from '../me.ts'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { Badge } from '@/components/ui/badge.tsx'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card.tsx'
import { DisplayName, EmojiHtml } from '@/components/emoji.tsx'
import { Handle } from '@/components/handle.tsx'
import { useProfileTranslation, useTranslationLanguages } from '@/components/translation.tsx'
import { FollowButton } from '@/components/follow-button.tsx'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { useContentLinks } from '@/hooks/use-content-links.ts'
import { hasWords, localizeLinks } from '@/lib/content.ts'
import { t } from '@/i18n.tsx'
import { originalPage } from '@/lib/handle.ts'

/** A link to an account's profile that, hovered for a moment, shows a card
 *  of the account with a follow button, as Mastodon's web client does
 *  (`HoverCardController`). A tap or a click still just follows the link.
 *
 *  Unlike Mastodon's, a remote account's card ends in a link to its profile
 *  on its own server, which the profile page otherwise keeps in its menu. */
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
      {/* As wide as what it says, within limits, so that a short bio stays
          on one line in a wide font too. */}
      <HoverCardContent
        align="start"
        className="w-max max-w-[min(24rem,var(--available-width))] min-w-[min(18rem,var(--available-width))] p-3"
      >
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
  // An account that came with a post does not say what language its profile is
  // in, so it is asked for where there may be a translation to offer.
  const translates = Object.keys(useTranslationLanguages(!!token)).length > 0
  const [profile, setProfile] = useState<mastodon.v1.Account | null>(null)
  const translation = useProfileTranslation(profile, token)
  const bio = translation.shown?.content ?? account.note
  const note = useMemo(() => localizeLinks(bio), [bio])
  const [relationship, setRelationship] = useState<mastodon.v1.Relationship | null>(null)
  const avatar = useAnimatedImage(account.avatar, account.avatarStatic)
  const name = account.displayName || account.username
  // Every link on the card opens a page here; this one says where else it
  // goes, by the host that serves the profile, which may not be the
  // handle's domain.
  const remote = originalPage(account)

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

  useEffect(() => {
    setProfile(null)
    if (!token || !translates || !hasWords(account.note)) return
    let cancelled = false
    getAccount(account.id, token)
      .then((a) => {
        if (!cancelled) setProfile(a)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [account.id, account.note, token, translates])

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
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-1.5">
          <Handle acct={account.acct} />
          {/* As on the profile: beside the handle, and hidden by a block. */}
          {relationship?.followedBy && !relationship.blocking && !relationship.blockedBy && (
            <Badge variant="secondary">
              {t({ id: 'account.follows_you', defaultMessage: 'Follows you' })}
            </Badge>
          )}
        </div>
      </div>
      {account.note && (
        <EmojiHtml
          html={note}
          emojis={account.emojis}
          onClick={onLinkClick}
          className={cn('prose-sm line-clamp-4 break-words [&_p]:m-0', koreanBreaks(note))}
        />
      )}
      {translation.line('text-xs')}
      <div className="text-muted-foreground flex flex-wrap gap-x-3">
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
      {remote && (
        <a
          href={remote.href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-muted-foreground hover:text-foreground flex flex-wrap items-center justify-between gap-x-3 border-t pt-2 no-underline"
        >
          {/* The host goes under the words where the two do not fit on a line,
              rather than both being squeezed into it. */}
          <span className="flex max-w-full items-center gap-1.5">
            <ExternalLink className="size-3.5 shrink-0" aria-hidden />
            <span className="hover:underline">{t({ id: 'account.open_original_page', defaultMessage: 'Open original page' })}</span>
          </span>
          <span className="max-w-full truncate text-xs">{remote.host}</span>
        </a>
      )}
    </div>
  )
}
