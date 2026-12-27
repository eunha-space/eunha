import { useContext } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp } from 'lucide-react'

import { Avatar, AvatarFallback, AvatarGroup, AvatarImage } from '@/components/ui/avatar.tsx'
import { Button } from '@/components/ui/button.tsx'
import type { FreshPosts } from '@/hooks/use-status-streaming.ts'
import { FeedOverlayContext } from '@/lib/feed-overlay.ts'
import { t } from '@/i18n.tsx'

const AVATARS = 3

/**
 * The way to the posts that came in while the reader was further down a
 * timeline, over its top, with who wrote them, as X has it: at most three,
 * and no one for a boost. Goes before the timeline, in what scrolls with it.
 * It comes down from above the window as it appears.
 */
export function NewPostsButton({ fresh }: { fresh: FreshPosts }) {
  const overlay = useContext(FeedOverlayContext)
  if ((!fresh.posts.length && !fresh.more) || overlay === null) return null
  const authors = [
    ...new Map(fresh.posts.filter((s) => !s.reblog).map((s) => [s.account.id, s.account])).values(),
  ].slice(0, AVATARS)
  const button = (
    // No height and no margin, so nothing moves as it comes and goes. Held
    // as far down from the top of the window, or from the timelines' tabs
    // where they stay there, as it is from the header on a phone (about
    // 20px), so it never sits against the edge.
    <div className="pointer-events-none sticky top-[calc(var(--timeline-bar,0px)+1.25rem)] z-20 mb-0! flex h-0 justify-center max-md:top-[calc(var(--mobile-header-height,0px)+1.25rem)]">
      <Button size="sm" className="motion-drop-in pointer-events-auto gap-2 rounded-full shadow-md hover:bg-primary" onClick={fresh.show}>
        <ArrowUp />
        {authors.length > 0 && (
          <AvatarGroup aria-hidden className="-space-x-1 *:data-[slot=avatar]:ring-1 *:data-[slot=avatar]:ring-primary">
            {authors.map((account) => (
              <Avatar key={account.id} size="sm" className="size-5">
                <AvatarImage src={account.avatarStatic} alt="" />
                <AvatarFallback className="text-foreground text-xs">
                  {(account.displayName || account.username).slice(0, 1).toUpperCase()}
                </AvatarFallback>
              </Avatar>
            ))}
          </AvatarGroup>
        )}
        {fresh.more
          ? t({ id: 'eunha.new_posts.show', defaultMessage: 'Show new posts' })
          : t(
              {
                id: 'eunha.new_posts.show_count',
                defaultMessage: 'Show {count, plural, one {# new post} other {# new posts}}',
              },
              { count: fresh.posts.length },
            )}
      </Button>
    </div>
  )
  return overlay ? createPortal(button, overlay) : button
}
