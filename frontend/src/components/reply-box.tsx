import { useState } from 'react'

import type { mastodon } from '../masto.ts'
import { getMeAccount, type MeAccount } from '../me.ts'
import { Compose } from '@/components/compose.tsx'
import { useComposeModal } from '@/components/compose-modal.tsx'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { Button } from '@/components/ui/button.tsx'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { useIsMobile } from '@/hooks/use-mobile.ts'
import { t } from '@/i18n.tsx'

/**
 * Where a reply to the post a page is about is written, right under it, as X
 * has it. It is one line until it is taken up; then the composer opens in its
 * place, or on a phone the composer's own window, which fills the screen. What
 * is written is kept as a draft either way, under the same key.
 */
export function ReplyBox({
  status,
  token,
  onPosted,
  writing: writingFrom,
  onWriting,
}: {
  status: mastodon.v1.Status
  token: string
  onPosted: () => void
  // Whether it is taken up, where something else may take it up too.
  writing?: boolean
  onWriting?: (writing: boolean) => void
}) {
  const isMobile = useIsMobile()
  const { openCompose } = useComposeModal()
  const [writingHere, setWritingHere] = useState(false)
  const writing = writingFrom ?? writingHere
  const setWriting = onWriting ?? setWritingHere
  const me = getMeAccount()
  const label = t({ id: 'eunha.reply_box.write', defaultMessage: 'Post your reply' })

  if (writing) {
    const done = () => setWriting(false)
    return (
      <section aria-label={label} data-testid="reply-box">
        <Compose
          token={token}
          replyTo={status}
          draftKey={`reply:${status.id}`}
          onCancelReply={done}
          onPosted={() => {
            done()
            onPosted()
          }}
          onScheduled={done}
          framed={false}
        />
      </section>
    )
  }

  return (
    <div data-testid="reply-box">
      <Button
        variant="ghost"
        className="text-muted-foreground h-auto w-full justify-start gap-3 rounded-none px-3 py-3 text-base font-normal sm:px-4"
        onClick={() => (isMobile ? openCompose({ replyTo: status, onPosted }) : setWriting(true))}
      >
        {me && <MyAvatar me={me} />}
        {label}
      </Button>
    </div>
  )
}

function MyAvatar({ me }: { me: MeAccount }) {
  const avatar = useAnimatedImage(me.avatar, me.avatarStatic)
  return (
    <Avatar className="size-10 shrink-0" {...avatar.hover}>
      <AvatarImage src={avatar.src} alt="" />
      <AvatarFallback>{(me.displayName || me.acct).slice(0, 1).toUpperCase()}</AvatarFallback>
    </Avatar>
  )
}
