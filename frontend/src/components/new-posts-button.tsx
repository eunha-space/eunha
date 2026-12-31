import { useContext, useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp } from 'lucide-react'

import { Avatar, AvatarFallback, AvatarGroup, AvatarImage } from '@/components/ui/avatar.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Spinner } from '@/components/ui/spinner.tsx'
import type { FreshPosts } from '@/hooks/use-status-streaming.ts'
import { FeedOverlayContext } from '@/lib/feed-overlay.ts'
import { buttonAuthors } from '@/lib/post-pictures.ts'
import { t } from '@/i18n.tsx'

// How long the posts asked for may take before the button says it is at it.
const SLOW_MS = 300

function Waiting() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS)
    return () => window.clearTimeout(timer)
  }, [])
  return slow ? <Spinner role="presentation" aria-label={undefined} /> : <ArrowUp />
}

/**
 * The way to the posts that came in while a timeline was open, over its
 * top, with who wrote them, as X has it: at most three,
 * and no one for a boost. Goes before the timeline, in what scrolls with it.
 * It comes down from above the window as it appears, with their avatars loaded
 * (`useStatusStreaming`), and stays until the page has gone up to the posts,
 * by pressing it, or by scrolling, as which it counts fewer with each.
 */
export function NewPostsButton({ fresh }: { fresh: FreshPosts }) {
  const overlay = useContext(FeedOverlayContext)
  const unread = useSyncExternalStore(fresh.unread.subscribe, fresh.unread.get)
  const posts = fresh.asked ? fresh.posts : [...fresh.posts, ...unread]
  if ((!posts.length && !fresh.more) || overlay === null) return null
  const authors = buttonAuthors(posts)
  const button = (
    // No height and no margin, so nothing moves as it comes and goes. Held
    // as far down from the top of the window, or from the timelines' tabs
    // where they stay there, as it is from the header on a phone (about
    // 20px), so it never sits against the edge.
    <div className="pointer-events-none sticky top-[calc(var(--timeline-bar,0px)+1.25rem)] z-20 mb-0! flex h-0 justify-center max-md:top-[calc(var(--mobile-header-height,0px)+1.25rem)]">
      <Button size="sm" className="motion-drop-in pointer-events-auto gap-2 rounded-full shadow-md hover:bg-primary" onClick={fresh.show} aria-busy={fresh.coming || undefined} data-glides="">
        {fresh.coming ? <Waiting /> : <ArrowUp />}
        {authors.length > 0 && (
          <AvatarGroup aria-hidden className="-space-x-1 *:data-[slot=avatar]:ring-1 *:data-[slot=avatar]:ring-primary">
            {authors.map((account) => (
              <Avatar key={account.id} size="sm" className="size-5">
                <AvatarImage src={account.avatarStatic} alt="" />
                <AvatarFallback acct={account.acct} />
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
              { count: posts.length },
            )}
      </Button>
    </div>
  )
  return overlay ? createPortal(button, overlay) : button
}
