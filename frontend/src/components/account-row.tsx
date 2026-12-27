import { useEffect, type ReactNode } from 'react'
import { Link } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { DisplayName } from '@/components/emoji.tsx'
import { Handle } from '@/components/handle.tsx'
import { plainText } from '@/lib/content.ts'
import { knowAccount } from '@/lib/known.ts'
import { cn } from '@/lib/utils.ts'

/** What a list of `PersonRow`s among posts is inset by, so that its pictures
 *  and names are in the posts' columns: a row's own 0.5rem and this make a
 *  post's padding (`StatusCard`). */
export const AMONG_POSTS = 'px-1 sm:px-2'

export function AccountRow({
  account,
  action,
}: {
  account: mastodon.v1.Account
  // Optional trailing controls (e.g. accept/reject) rendered outside the link
  // so clicking them doesn't navigate to the profile.
  action?: ReactNode
}) {
  const name = account.displayName || account.username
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
        </div>
      </Link>
      {action && <div className="shrink-0 pr-2">{action}</div>}
    </div>
  )
}

/**
 * Someone offered to a stranger, with two lines of their bio. The picture and
 * the controls stand beside the name however long the bio is, and the bio runs
 * on under the controls. All of the row but the controls opens the profile.
 */
export function PersonRow({
  account,
  action,
  line = false,
}: {
  account: mastodon.v1.Account
  action?: ReactNode
  // A line above, from the names on, between this person and the one before.
  line?: boolean
}) {
  const name = account.displayName || account.username
  const about = plainText(account.note)
  const avatar = useAnimatedImage(account.avatar, account.avatarStatic)
  // Its profile starts from it.
  useEffect(() => knowAccount(account), [account])
  return (
    <div className="hover:bg-muted/50 relative flex gap-3 rounded-lg px-2 pointer-coarse:select-none" {...avatar.hover}>
      <Avatar className="mt-3 size-10">
        <AvatarImage src={avatar.src} alt="" />
        <AvatarFallback>{name.slice(0, 1).toUpperCase()}</AvatarFallback>
      </Avatar>
      <div className={cn('min-w-0 flex-1 py-3', line && 'border-t')}>
        <div className="flex items-start gap-2">
          {/* Stretched over the row, as the controls cannot be inside a link. */}
          <Link
            to={`/@${account.acct}`}
            className="after:ring-ring min-w-0 flex-1 no-underline outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-inset"
          >
            <DisplayName account={account} className="block truncate font-medium" />
            <Handle acct={account.acct} className="text-muted-foreground block text-sm" />
          </Link>
          {action && <div className="relative z-1 shrink-0">{action}</div>}
        </div>
        {about && <p className="text-foreground/80 mt-0.5 line-clamp-2 text-sm wrap-anywhere">{about}</p>}
      </div>
    </div>
  )
}
