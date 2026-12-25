import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { getMeAccount, type MeAccount } from '../me.ts'
import { t } from '@/i18n.tsx'
import { handle } from '@/lib/handle.ts'

/**
 * Whose post is being written: their picture, beside the text. A browser can
 * hold several accounts, and on a phone the composer covers everything else
 * that would say which one it is.
 */
export function PostingAs() {
  const me = getMeAccount()
  return me && <Account me={me} />
}

function Account({ me }: { me: MeAccount }) {
  const avatar = useAnimatedImage(me.avatar, me.avatarStatic)
  const label = t({ id: 'eunha.compose.posting_as', defaultMessage: 'Posting as {name}' }, { name: handle(me.acct) })
  return (
    <Avatar
      role="img"
      aria-label={label}
      title={label}
      className="size-10 shrink-0"
      data-testid="posting-as"
      {...avatar.hover}
    >
      <AvatarImage src={avatar.src} alt="" />
      <AvatarFallback>{(me.displayName || me.acct).slice(0, 1).toUpperCase()}</AvatarFallback>
    </Avatar>
  )
}
