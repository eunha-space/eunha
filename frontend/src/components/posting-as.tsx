import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { useHostAccounts } from '@/hooks/use-host-accounts.ts'
import { getMeAccount, type MeAccount } from '../me.ts'
import { t } from '@/i18n.tsx'
import { handle } from '@/lib/handle.ts'

/**
 * Whose post is being written: their picture, beside the text. A browser can
 * hold several accounts, and on a phone the composer covers everything else
 * that would say which one it is.
 *
 * In an app with several accounts, pressed, it has the app list them for
 * another to write the post (`onChange`).
 */
export function PostingAs({ onChange }: { onChange?: () => void }) {
  const me = getMeAccount()
  const others = useHostAccounts()
  if (!me) return null
  if (!onChange || others.length === 0) return <Account me={me} />
  return (
    <button
      type="button"
      onClick={onChange}
      aria-label={t({ id: 'eunha.compose.change_account', defaultMessage: 'Posting as {handle}. Choose another account' }, { handle: handle(me.acct) })}
      className="focus-visible:ring-ring relative shrink-0 cursor-pointer rounded-full outline-none after:absolute after:-inset-1 focus-visible:ring-2 active:opacity-70"
    >
      <Account me={me} />
    </button>
  )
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
