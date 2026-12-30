import { Heart, SmilePlus } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { reactionsOf, setReaction, type EmojiReaction } from '../eunha-api.ts'
import { useReadingPreferences } from '../reading-preferences.ts'
import { EmojiPicker } from '@/components/emoji-picker.tsx'
import { Button } from '@/components/ui/button.tsx'
import { useLongPress } from '@/hooks/use-long-press.ts'
import { useOpenPage } from '@/hooks/use-open-page.ts'
import { tapFeedback } from '@/lib/haptics.ts'
import { loadingFor } from '@/lib/loaded-pictures.ts'
import { LIKE } from '@/lib/own-reaction.ts'
import { cn } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

// Another server's custom emoji cannot be reacted with, as Misskey refuses
// them; its chip only counts.
const reactable = (reaction: EmojiReaction) => !reaction.url || !reaction.name.includes('@')

/** Another server's custom emoji: the reactions `web.show_remote_reactions`
 *  can show as likes. */
export const isRemoteCustom = (reaction: EmojiReaction) =>
  !!reaction.url && reaction.name.includes('@')

/** The reactions that get a chip: not the red hearts, since a heart is the web
 *  client's like and the like count has them already, nor other servers' custom
 *  emoji when the reader turned those off, which are then likes too. */
const chipped = (reactions: EmojiReaction[], showRemote: boolean) =>
  reactions.filter((r) => r.name !== LIKE && (showRemote || !isRemoteCustom(r)))

/** A reaction's emoji: a Unicode one as text, a custom one as its image, and
 *  another server's under a heart when the reader turned those off. Small on a
 *  post's chips, full size in a post's Favourites list. */
export function ReactionEmoji({ reaction, small }: { reaction: EmojiReaction; small?: boolean }) {
  const { autoPlayGif, showRemoteReactions } = useReadingPreferences()
  const heart = small ? 'size-4 fill-current' : 'size-5 fill-current'
  if (!showRemoteReactions && isRemoteCustom(reaction)) {
    return (
      <Heart
        className={heart}
        aria-label={t({ id: 'eunha.reactions.remote', defaultMessage: 'An emoji from another site' })}
      />
    )
  }
  if (!reaction.url) {
    return <span className={small ? 'text-[15px] leading-5' : 'text-xl leading-6'}>{reaction.name}</span>
  }
  const src = autoPlayGif ? reaction.url : (reaction.staticUrl ?? reaction.url)
  // A custom emoji is drawn at the chip's height and its own shape: many are
  // wider than they are tall (a word, a banner), and a square box shrank
  // those to a sliver. The cap keeps a very wide one from stretching the row.
  return (
    <img
      src={src}
      alt={`:${reaction.name}:`}
      className={cn('w-auto object-contain', small ? 'h-5 max-w-20' : 'h-6 max-w-24')}
      {...loadingFor(src)}
    />
  )
}

/**
 * A post's emoji reactions (`crate::reactions` on the server) but for the red
 * hearts, which the like count stands for, each a chip with its count:
 * choosing one reacts with it, or takes the reader's own back. One reaction a
 * post, as Misskey has it, so choosing another moves it. Holding a finger on
 * one opens who reacted with it.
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
  const reactions = chipped(reactionsOf(status), showRemoteReactions)
  if (reactions.length === 0) return null
  return (
    <ul className={cn('flex flex-wrap gap-1', className)} aria-label={t({ id: 'eunha.reactions.label', defaultMessage: 'Reactions' })}>
      {reactions.map((reaction) => (
        <li key={reaction.name}>
          <ReactionChip
            reaction={reaction}
            // Not `disabled`, with which a finger held on it is not heard of.
            countsOnly={!!token && !reaction.me && !reactable(reaction)}
            disabled={disabled}
            list={`/@${status.account.acct}/${status.id}/favourites?emoji=${encodeURIComponent(reaction.name)}`}
            onClick={() => {
              if (!token) return onVisitor()
              act(() => {
                if (!reaction.me) tapFeedback()
                return setReaction(token, status.id, reaction.name, !reaction.me)
              })
            }}
          />
        </li>
      ))}
    </ul>
  )
}

/** A reaction in words: its emoji and how many made it. */
export const reactionLabel = (reaction: EmojiReaction) =>
  t(
    { id: 'eunha.reactions.chip', defaultMessage: '{emoji}, {count, plural, one {# reaction} other {# reactions}}' },
    { emoji: reaction.url ? `:${reaction.name}:` : reaction.name, count: reaction.count },
  )

function ReactionChip({
  reaction,
  countsOnly,
  disabled,
  list,
  onClick,
}: {
  reaction: EmojiReaction
  countsOnly: boolean
  disabled?: boolean
  /** The page of who reacted with it. */
  list: string
  onClick: () => void
}) {
  const openPage = useOpenPage()
  const longPress = useLongPress(() => openPage(list))
  return (
    <button
      type="button"
      disabled={disabled}
      aria-disabled={countsOnly || undefined}
      aria-pressed={reaction.me}
      aria-label={reactionLabel(reaction)}
      title={reaction.url ? `:${reaction.name}:` : reaction.name}
      onClick={countsOnly ? undefined : onClick}
      {...longPress}
      className={cn(
        'bg-muted text-muted-foreground hover:bg-accent focus-visible:ring-ring flex h-[26px] items-center gap-1 rounded-full border border-transparent px-2 text-xs outline-none focus-visible:ring-2 disabled:cursor-default disabled:opacity-70 aria-disabled:cursor-default aria-disabled:opacity-70',
        // Held, the phone neither selects the emoji nor offers to save its image.
        'select-none [-webkit-touch-callout:none] [&_img]:pointer-events-none',
        reaction.me && 'border-primary bg-primary/10 text-foreground',
      )}
    >
      <ReactionEmoji reaction={reaction} small />
      <span className="tabular-nums">{reaction.count}</span>
    </button>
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
        act(() => {
          tapFeedback()
          return setReaction(token, status.id, picked.type === 'custom' ? picked.shortcode : picked.native, true)
        })
      }
    />
  )
}
