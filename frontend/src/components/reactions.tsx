import { SmilePlus, Star } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { reactionsOf, setReaction, type EmojiReaction } from '../eunha-api.ts'
import { useReadingPreferences } from '../reading-preferences.ts'
import { EmojiPicker } from '@/components/emoji-picker.tsx'
import { Button } from '@/components/ui/button.tsx'
import { cn } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

// Another server's custom emoji cannot be reacted with, as Misskey refuses
// them; its chip only counts.
const reactable = (reaction: EmojiReaction) => !reaction.url || !reaction.name.includes('@')

/** Another server's custom emoji: the reactions `web.show_remote_reactions`
 *  can put under a star. */
export const isRemoteCustom = (reaction: EmojiReaction) =>
  !!reaction.url && reaction.name.includes('@')

// The chip that stands in for other servers' custom emoji when the reader
// would rather not see them: a star, as Mastodon shows every reaction, since
// to Mastodon a reaction is a favourite.
const STARRED = '\u2605'

/** `reactions`, with other servers' custom emoji counted together under one
 *  star when the reader turned them off, in the place the first of them had. */
function coalesced(reactions: EmojiReaction[], showRemote: boolean): EmojiReaction[] {
  if (showRemote) return reactions
  const out: EmojiReaction[] = []
  let star: EmojiReaction | null = null
  for (const r of reactions) {
    if (!isRemoteCustom(r)) {
      out.push(r)
    } else if (star) {
      star.count += r.count
      star.me ||= r.me
    } else {
      star = { name: STARRED, count: r.count, me: r.me }
      out.push(star)
    }
  }
  return out
}

/** A reaction's emoji: a Unicode one as text, a custom one as its image, and
 *  another server's under a star when the reader turned those off. Small on a
 *  post's chips, full size in a post's Favourites list. */
export function ReactionEmoji({ reaction, small }: { reaction: EmojiReaction; small?: boolean }) {
  const { autoPlayGif, showRemoteReactions } = useReadingPreferences()
  const star = small ? 'size-4 fill-current' : 'size-5 fill-current'
  if (reaction.name === STARRED && !reaction.url) {
    return <Star className={star} aria-hidden />
  }
  if (!showRemoteReactions && isRemoteCustom(reaction)) {
    return (
      <Star
        className={star}
        aria-label={t({ id: 'eunha.reactions.remote', defaultMessage: 'Another server’s emoji' })}
      />
    )
  }
  if (!reaction.url) {
    return <span className={small ? 'text-[15px] leading-5' : 'text-xl leading-6'}>{reaction.name}</span>
  }
  // A custom emoji is drawn at the chip's height and its own shape: many are
  // wider than they are tall (a word, a banner), and a square box shrank
  // those to a sliver. The cap keeps a very wide one from stretching the row.
  return (
    <img
      src={autoPlayGif ? reaction.url : (reaction.staticUrl ?? reaction.url)}
      alt={`:${reaction.name}:`}
      className={cn('w-auto object-contain', small ? 'h-5 max-w-20' : 'h-6 max-w-24')}
      loading="lazy"
    />
  )
}

/**
 * A post's emoji reactions (`crate::reactions` on the server), each a chip
 * with its count: choosing one reacts with it, or takes the reader's own
 * back. One reaction a post, as Misskey has it, so choosing another moves it.
 * Drawn under the post's buttons, small, so a post's first reaction grows the
 * card below the buttons instead of pushing them down under the reader's
 * finger, and a busy post takes few rows.
 */
export function ReactionBar({
  status,
  token,
  disabled,
  act,
  onVisitor,
  className,
}: {
  status: mastodon.v1.Status
  token: string
  disabled?: boolean
  act: (fn: () => Promise<mastodon.v1.Status>) => void
  onVisitor: () => void
  className?: string
}) {
  const { showRemoteReactions } = useReadingPreferences()
  const reactions = coalesced(reactionsOf(status), showRemoteReactions)
  if (reactions.length === 0) return null
  return (
    <ul className={cn('flex flex-wrap gap-1', className)} aria-label={t({ id: 'eunha.reactions.label', defaultMessage: 'Reactions' })}>
      {reactions.map((reaction) => {
        const starred = reaction.name === STARRED && !reaction.url
        const can = !starred && (reaction.me || reactable(reaction))
        const label = starred
          ? t({ id: 'eunha.reactions.remote_together', defaultMessage: 'Other servers’ emoji' })
          : reaction.url ? `:${reaction.name}:` : reaction.name
        return (
          <li key={reaction.name}>
            <button
              type="button"
              disabled={disabled || (!!token && !can)}
              aria-pressed={reaction.me}
              aria-label={t(
                { id: 'eunha.reactions.chip', defaultMessage: '{emoji}, {count, plural, one {# reaction} other {# reactions}}' },
                { emoji: label, count: reaction.count },
              )}
              title={label}
              onClick={() => {
                if (starred) return
                if (!token) return onVisitor()
                act(() => setReaction(token, status.id, reaction.name, !reaction.me))
              }}
              className={cn(
                'bg-muted text-muted-foreground hover:bg-accent focus-visible:ring-ring flex h-[26px] items-center gap-1 rounded-full border border-transparent px-2 text-xs outline-none focus-visible:ring-2 disabled:cursor-default disabled:opacity-70',
                reaction.me && 'border-primary bg-primary/10 text-foreground',
              )}
            >
              <ReactionEmoji reaction={reaction} small />
              <span className="tabular-nums">{reaction.count}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/** The action bar's react button: the emoji picker, whose pick reacts. */
export function ReactButton({
  status,
  token,
  disabled,
  act,
  onVisitor,
}: {
  status: mastodon.v1.Status
  token: string
  disabled?: boolean
  act: (fn: () => Promise<mastodon.v1.Status>) => void
  onVisitor: () => void
}) {
  const label = t({ id: 'eunha.reactions.react', defaultMessage: 'React' })
  if (!token) {
    return (
      <Button variant="ghost" size="sm" aria-label={label} title={label} onClick={onVisitor} className="text-muted-foreground">
        <SmilePlus />
      </Button>
    )
  }
  return (
    <EmojiPicker
      label={label}
      trigger={
        <Button variant="ghost" size="sm" aria-label={label} title={label} disabled={disabled} className="text-muted-foreground">
          <SmilePlus />
        </Button>
      }
      onPick={(picked) =>
        act(() =>
          setReaction(token, status.id, picked.type === 'custom' ? picked.shortcode : picked.native, true),
        )
      }
    />
  )
}
