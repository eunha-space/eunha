import { useEffect, type ReactNode } from 'react'
import { Link } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { DisplayName } from '@/components/emoji.tsx'
import { Handle } from '@/components/handle.tsx'
import { plainText } from '@/lib/content.ts'
import { knowAccount } from '@/lib/known.ts'

/** What a list of `AccountRow`s among posts is inset by, so that its pictures
 *  and names are in the posts' columns: a row's own 0.5rem and this make a
 *  post's padding (`StatusCard`). */
export const AMONG_POSTS = 'px-1 sm:px-2'

export function AccountRow({
  account,
  action,
  bio = false,
}: {
  account: mastodon.v1.Account
  // Optional trailing controls (e.g. accept/reject) rendered outside the link
  // so clicking them doesn't navigate to the profile.
  action?: ReactNode
  // Two lines of the account's bio, where people are offered to a stranger.
  bio?: boolean
}) {
  const name = account.displayName || account.username
  const about = bio ? plainText(account.note) : ''
  const avatar = useAnimatedImage(account.avatar, account.avatarStatic)
  // Its profile starts from it.
  useEffect(() => knowAccount(account), [account])
  return (
    <div className="flex items-center gap-2 pointer-coarse:select-none">
      <Link
        to={`/@${account.acct}`}
        className="hover:bg-muted/50 flex min-w-0 flex-1 items-center gap-3 rounded-lg p-2 no-underline"
      >
        <Avatar className="size-10" {...avatar.hover}>
          <AvatarImage src={avatar.src} alt="" />
          <AvatarFallback>{name.slice(0, 1).toUpperCase()}</AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <DisplayName account={account} className="block truncate font-medium" />
          <Handle acct={account.acct} className="text-muted-foreground block text-sm" />
          {about && <p className="text-foreground/80 mt-0.5 line-clamp-2 text-sm wrap-anywhere">{about}</p>}
        </div>
      </Link>
      {action && <div className="shrink-0 pr-2">{action}</div>}
    </div>
  )
}
