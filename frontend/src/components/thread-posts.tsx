import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'

import type { mastodon } from '../masto.ts'
import { THREAD_PREVIEW, threadHasMore } from '../lib/statuses.ts'
import { t } from '@/i18n.tsx'

/**
 * The posts of one thread or conversation, oldest first, as one row of a
 * timeline or a profile. `card` draws each, with the line that leads to the
 * next where it is told to.
 */
export function ThreadPosts({
  posts,
  skipped = 0,
  card,
}: {
  posts: mastodon.v1.Status[]
  /** How many posts between the first and the others are not among them. */
  skipped?: number
  card: (status: mastodon.v1.Status, threadLine?: boolean | 'gap') => ReactNode
}) {
  const root = posts[0]
  const rootPath = `/@${root.account.acct}/${root.id}`
  const own = posts.every((p) => p.account.id === root.account.id)
  // A long one, X's way: its first post, the way to the rest, the
  // post the newest answers, and the newest, which brought it here.
  if (skipped > 0 || posts.length > THREAD_PREVIEW) {
    const hidden = skipped + posts.length - THREAD_PREVIEW
    const newest = posts.at(-1)!
    // A conversation's first post may have many other replies, so
    // the newest post's page is where the ones left out here are.
    const rest = own ? rootPath : `/@${newest.account.acct}/${newest.id}`
    return (
      <>
        {card(root, 'gap')}
        <ThreadGap to={rest} count={hidden} />
        {card(posts.at(-2)!, true)}
        {card(newest)}
      </>
    )
  }
  // A short one whole, joined by a line between their avatars; then
  // the way to the thread's replies by others, where it has some.
  return (
    <>
      {posts.map((p, i) => card(p, i < posts.length - 1))}
      {own && threadHasMore(posts) && (
        <Link
          to={rootPath}
          // Indented past the avatars, under the posts' text, and
          // pulled up into the last post's bottom padding so it
          // reads as part of the thread above, not a row of its own.
          className="text-primary -mt-1.5 block pr-3 pb-3 pl-16 text-sm hover:underline sm:pl-[68px]"
        >
          {t({ id: 'eunha.status_feed.show_this_thread', defaultMessage: 'Show this thread' })}
        </Link>
      )}
    </>
  )
}

// Where a thread's middle is left out: dots carry the line between the
// avatars on either side, and the count beside them leads to the thread.
function ThreadGap({ to, count }: { to: string; count: number }) {
  return (
    // Pulled up into the post above's bottom padding, so the row starts
    // right under its buttons. That post's line ends 4px into this row, so
    // the dots start 4px under it, as the next avatar starts 4px under a
    // line, and the link's text is centred on the dots.
    <div className="-mt-2 flex gap-3 px-3 sm:px-4">
      <div aria-hidden className="relative flex w-10 shrink-0 flex-col items-center gap-1 pt-2 pb-1">
        <span className="bg-border size-1 rounded-full" />
        <span className="bg-border size-1 rounded-full" />
        <span className="bg-border size-1 rounded-full" />
        <span data-thread-line="" className="bg-border absolute -bottom-2 left-1/2 h-2 w-0.5 -translate-x-1/2" />
      </div>
      <Link to={to} className="text-primary self-center pt-1 text-sm hover:underline">
        {t(
          {
            id: 'eunha.status_feed.show_more_of_thread',
            defaultMessage: 'Show {count, plural, one {# more post} other {# more posts}} in this thread',
          },
          { count },
        )}
      </Link>
    </div>
  )
}
