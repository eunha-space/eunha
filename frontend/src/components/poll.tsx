import { useState, type CSSProperties } from 'react'
import { toast } from 'sonner'

import type { mastodon } from '../masto.ts'
import { votePoll } from '../api.ts'
import { Button } from '@/components/ui/button.tsx'
import { AnimateEmoji, EmojiText } from '@/components/emoji.tsx'
import { currentPoll, votedIn } from '@/lib/acted.ts'
import { dateTime } from '@/lib/date.ts'
import { useTurnedOn } from '@/lib/motion.ts'
import { koreanBreaks } from '@/lib/korean.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

export function Poll({
  poll: initial,
  token,
  titles,
  onVisitorVote,
}: {
  poll: mastodon.v1.Poll
  token: string
  // The options as translated, shown in place of their own titles.
  titles?: string[]
  // A visitor's vote, as Mastodon's poll hands it to the interaction dialog.
  onVisitorVote?: () => void
}) {
  const [poll, setPoll] = useState(() => currentPoll(initial))
  const [choices, setChoices] = useState<number[]>([])
  const [busy, setBusy] = useState(false)

  // A visitor is shown the options to choose from, as on Mastodon; with no
  // way to vote from here, they are only results.
  const showResults = !!poll.voted || poll.expired || (!token && !onVisitorVote)
  // Bars grow from nothing when the results have just been asked for, by a
  // vote, and are drawn at their share when the poll is first shown.
  const grow = useTurnedOn(showResults) > 0
  // Out of the people who voted, as in Mastodon: where several options can be
  // chosen there are more votes than people.
  const total = poll.votersCount || poll.votesCount || 0
  // The poll's own emoji, which Mastodon's `Poll` draws its options with;
  // masto.js does not model them.
  const pollEmojis = (poll as { emojis?: mastodon.v1.CustomEmoji[] }).emojis

  const toggle = (i: number) => {
    setChoices((c) =>
      poll.multiple
        ? c.includes(i)
          ? c.filter((x) => x !== i)
          : [...c, i]
        : [i],
    )
  }

  const submit = async () => {
    if (!choices.length || busy) return
    if (!token) {
      onVisitorVote?.()
      return
    }
    setBusy(true)
    try {
      const voted = await votePoll(poll.id, choices, token)
      votedIn(voted)
      setPoll(voted)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-2 space-y-2 text-sm">
      {poll.options.map((opt, i) => {
        const pct = total ? Math.round(((opt.votesCount ?? 0) / total) * 100) : 0
        const mine = poll.ownVotes?.includes(i)
        return showResults ? (
          <div
            key={i}
            className="relative overflow-hidden rounded-md border px-2 py-1"
          >
            <div
              className="poll-bar bg-primary/25 absolute inset-0"
              data-grow={grow ? '' : undefined}
              style={{ '--share': pct / 100 } as CSSProperties}
            />
            <div className="relative flex justify-between gap-2">
              <AnimateEmoji as="span" className={cn('min-w-0', koreanBreaks(titles?.[i] ?? opt.title))}>
                {mine ? '✓ ' : ''}
                <EmojiText text={titles?.[i] ?? opt.title} emojis={pollEmojis} />
              </AnimateEmoji>
              <span className="text-muted-foreground shrink-0">{pct}%</span>
            </div>
          </div>
        ) : (
          <label
            key={i}
            className="hover:bg-muted/50 flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1"
          >
            <input
              type={poll.multiple ? 'checkbox' : 'radio'}
              name={`poll-${poll.id}`}
              checked={choices.includes(i)}
              onChange={() => toggle(i)}
            />
            <AnimateEmoji as="span" className={cn('min-w-0', koreanBreaks(titles?.[i] ?? opt.title))}>
              <EmojiText text={titles?.[i] ?? opt.title} emojis={pollEmojis} />
            </AnimateEmoji>
          </label>
        )
      })}
      <div className="text-muted-foreground flex items-center gap-3 text-xs">
        {!showResults && (
          <Button size="sm" disabled={busy || !choices.length} onClick={submit}>
            {t({ id: 'poll.vote', defaultMessage: 'Vote' })}
          </Button>
        )}
        <span>
          {t({ id: 'poll.total_votes', defaultMessage: '{count, plural, one {# vote} other {# votes}}' }, { count: poll.votesCount })}
          {poll.expired
            ? t({ id: 'eunha.poll.closed_suffix', defaultMessage: ' · closed' })
            : poll.expiresAt
              ? t(
                  { id: 'eunha.poll.ends', defaultMessage: ' · ends {date}' },
                  { date: dateTime(poll.expiresAt) },
                )
              : ''}
        </span>
      </div>
    </div>
  )
}
