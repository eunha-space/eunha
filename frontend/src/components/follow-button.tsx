import { useState } from 'react'
import { Send } from 'lucide-react'
import { toast } from 'sonner'

import type { mastodon } from '../masto.ts'
import { setFollow } from '../api.ts'
import { Button } from '@/components/ui/button.tsx'
import { Spinner } from '@/components/ui/spinner.tsx'
import { useConfirmUnfollow } from '@/components/confirm-unfollow.tsx'
import { usePendingFollow } from '@/hooks/use-pending-follow.ts'
import { useWidthGlide } from '@/lib/motion.ts'
import { t } from '@/i18n.tsx'
import { fullAcct } from '@/lib/handle.ts'

/** Follow (Follow back, for someone who follows you), Requested or Following, for an account in a list: the profile's
 *  follow button without the rest of its menu. Pressing it again unfollows,
 *  or withdraws a pending request, as on the profile, once that is confirmed. A pending request
 *  turns into Following by itself once it is accepted. */
export function FollowButton({
  account,
  relationship,
  token,
  onChange,
}: {
  account: mastodon.v1.Account
  relationship: mastodon.v1.Relationship
  token: string
  onChange: (relationship: mastodon.v1.Relationship) => void
}) {
  const [busy, setBusy] = useState(false)
  const confirmUnfollow = useConfirmUnfollow()
  const settling = usePendingFollow(relationship, token, onChange, account.locked)
  const label = relationship.following
    ? t({ id: 'account.following', defaultMessage: 'Following' })
    : relationship.requested
      ? t({ id: 'eunha.profile.requested', defaultMessage: 'Requested' })
      : relationship.followedBy
        ? t({ id: 'account.follow_back', defaultMessage: 'Follow back' })
        : t({ id: 'account.follow', defaultMessage: 'Follow' })
  const requested = relationship.requested && !relationship.following
  const glide = useWidthGlide<HTMLButtonElement>(`${label}|${busy || settling}|${requested}`)
  // Neither side can follow across a block; the profile says why.
  if (relationship.blocking || relationship.blockedBy) return null
  const on = relationship.following || relationship.requested
  const toggle = async () => {
    if (on && !(await confirmUnfollow({ acct: account.acct, requested: !relationship.following }))) return
    setBusy(true)
    try {
      onChange(await setFollow(account.id, token, !on))
    } catch {
      toast.error(t({ id: 'eunha.follow_button.could_not_update', defaultMessage: 'Could not update the follow for @{acct}' }, { acct: fullAcct(account.acct) }))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button
      ref={glide}
      size="sm"
      variant={on ? 'outline' : 'default'}
      onClick={toggle}
      disabled={busy}
      aria-busy={busy || settling}
      title={relationship.requested && !relationship.following ? t({ id: 'eunha.profile.withdraw_follow_request', defaultMessage: 'Withdraw follow request' }) : undefined}
    >
      <FollowButtonIcon busy={busy || settling} requested={requested} />
      <FollowLabel text={label} />
      <FollowButtonSpinner busy={busy || settling} />
    </Button>
  )
}

/** A follow button's label, which fades in when it changes. */
export function FollowLabel({ text }: { text: string }) {
  const [first] = useState(text)
  const [changed, setChanged] = useState(false)
  if (!changed && text !== first) setChanged(true)
  return (
    <span key={text} className={changed ? 'motion-settle' : undefined}>
      {text}
    </span>
  )
}

/** What goes before a follow button's label: a sent request shows as sent,
 *  at once for a locked account, whose owner decides when to answer. Nothing
 *  while the follow is being sent, when `FollowButtonSpinner` shows instead. */
export function FollowButtonIcon({ busy, requested }: { busy: boolean; requested: boolean }) {
  if (busy || !requested) return null
  return <Send data-icon="inline-start" data-follow-request-sent="" aria-hidden />
}

/** What goes after a follow button's label: a spinner while the follow is
 *  being sent, which for an unlocked account includes waiting a little for
 *  its server to accept. */
export function FollowButtonSpinner({ busy }: { busy: boolean }) {
  // Hidden from screen readers: the label and `aria-busy` already say it.
  if (!busy) return null
  return <Spinner data-icon="inline-end" className="size-3.5" aria-hidden />
}
