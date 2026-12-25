import type { mastodon } from '../masto.ts'
import { reactedBy, type EmojiReaction } from '../eunha-api.ts'
import { useReadingPreferences } from '../reading-preferences.ts'
import { AccountRow } from '@/components/account-row.tsx'
import { isRemoteCustom, ReactionEmoji } from '@/components/reactions.tsx'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover.tsx'
import { t } from '@/i18n.tsx'

// A plain like is a red heart in a chat, and so counts with those who reacted
// with one: the two would look the same.
const LIKE = '\u2764\ufe0f'

const FACES = 3

type Reaction = { emoji: EmojiReaction; account: mastodon.v1.Account }

const nameOf = (account: mastodon.v1.Account) => account.displayName || account.username

/**
 * Who reacted to a message, under its bubble: each emoji with the faces of
 * those who chose it. Pressing it, with a mouse or a finger alike, lists them
 * by name. `me` is the reader's account, which goes by "You".
 */
export function MessageReactions({ status, me }: { status: mastodon.v1.Status; me: string | null }) {
  const { showRemoteReactions } = useReadingPreferences()
  const reactions: Reaction[] = reactedBy(status).map(({ account, name, ...image }) => {
    const emoji = { name: name ?? LIKE, count: 1, me: account.id === me, ...image }
    // Other servers' custom emoji are likes to a reader who turned them off.
    const hidden = !showRemoteReactions && isRemoteCustom(emoji)
    return { account, emoji: hidden ? { name: LIKE, count: 1, me: emoji.me } : emoji }
  })
  if (reactions.length === 0) return null

  const groups = new Map<string, Reaction[]>()
  for (const reaction of reactions) {
    const group = groups.get(reaction.emoji.name)
    if (group) group.push(reaction)
    else groups.set(reaction.emoji.name, [reaction])
  }
  const title = t({ id: 'eunha.reactions.label', defaultMessage: 'Reactions' })
  const said = [...groups.values()]
    .map((group) => {
      const { name, url } = group[0]!.emoji
      const people = group.map(({ account }) =>
        account.id === me ? t({ id: 'eunha.messages.you', defaultMessage: 'You' }) : nameOf(account),
      )
      return `${url ? `:${name}:` : name} ${people.join(', ')}`
    })
    .join('; ')

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={`${title}: ${said}`}
            title={said}
            className="bg-muted text-muted-foreground hover:bg-accent focus-visible:ring-ring flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-2xl px-2 py-0.5 text-xs outline-none focus-visible:ring-2"
          />
        }
      >
        {[...groups.entries()].map(([name, group]) => (
          <span key={name} className="flex items-center gap-1">
            <ReactionEmoji reaction={group[0]!.emoji} small />
            <span className="flex -space-x-1">
              {group.slice(0, FACES).map(({ account }) => (
                <Avatar key={account.id} className="size-4">
                  <AvatarImage src={account.avatarStatic} alt="" />
                  <AvatarFallback className="text-[9px]">{nameOf(account).slice(0, 1).toUpperCase()}</AvatarFallback>
                </Avatar>
              ))}
            </span>
            {group.length > FACES && <span className="tabular-nums">{group.length}</span>}
          </span>
        ))}
      </PopoverTrigger>
      <PopoverContent className="max-h-72 gap-1 overflow-y-auto">
        <PopoverTitle className="px-2">{title}</PopoverTitle>
        {reactions.map(({ account, emoji }) => (
          <AccountRow key={account.id} account={account} action={<ReactionEmoji reaction={emoji} />} />
        ))}
      </PopoverContent>
    </Popover>
  )
}
