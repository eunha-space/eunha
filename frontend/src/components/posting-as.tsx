import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { getMeAccount, type MeAccount } from '../me.ts'
import { t } from '@/i18n.tsx'
import { handle } from '@/lib/handle.ts'
import { cn } from '@/lib/utils.ts'

/**
 * Whose post is being written. A browser can hold several accounts, and on a
 * phone the composer covers everything else that would say which one it is.
 */
export function PostingAs({ className }: { className?: string }) {
  const me = getMeAccount()
  return me && <Account me={me} className={className} />
}

function Account({ me, className }: { me: MeAccount; className?: string }) {
  const avatar = useAnimatedImage(me.avatar, me.avatarStatic)
  const name = handle(me.acct)
  return (
    <span
      className={cn('text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs', className)}
      title={t({ id: 'eunha.compose.posting_as', defaultMessage: 'Posting as {name}' }, { name })}
      data-testid="posting-as"
      {...avatar.hover}
    >
      <Avatar className="size-6 shrink-0">
        <AvatarImage src={avatar.src} alt="" />
        <AvatarFallback>{(me.displayName || me.acct).slice(0, 1).toUpperCase()}</AvatarFallback>
      </Avatar>
      <span className="truncate">{name}</span>
    </span>
  )
}
