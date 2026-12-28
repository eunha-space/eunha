import { useCallback, useEffect, useRef, useState } from 'react'

import type { mastodon } from '../masto.ts'
import { getStatusContextWithRefresh } from '../api.ts'
import { getToken } from '../auth.ts'
import { ReplyBox } from '@/components/reply-box.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { replyRuns } from '@/lib/statuses.ts'

/** The post a picture in the viewer is attached to. */
export interface PostOfMedia {
  status: mastodon.v1.Status
  /** What was done to the post in the viewer, for the page under it. */
  onChange?: (status: mastodon.v1.Status) => void
  /** Run once the post is deleted from the viewer, and the viewer closed. */
  onDeleted?: () => void
  /** Whose filters apply to it; none where the page has applied them. */
  filterContext?: mastodon.v2.FilterContext
  /** Its content warning was opened on the page under the viewer. */
  expanded?: boolean
  /** The page under the viewer does not show the post, so a screen with no
   *  room for it beside the media has a link to it. */
  linked?: boolean
}

// Someone going through an account's media passes many posts, and only one
// stayed on for this long has its replies asked for.
const SETTLED_MS = 300

/** A post beside its media, as X's viewer draws it: the post without the
 *  media, the box to reply in, and the replies. */
export function ViewerPost({ post }: { post: PostOfMedia }) {
  const { status, onChange } = post
  const token = getToken() ?? ''
  const box = useRef<HTMLDivElement>(null)
  const [writing, setWriting] = useState(false)
  const [replies, setReplies] = useState<mastodon.v1.Status[]>([])
  // A message is answered in its chat, where the rest of it is.
  const thread = status.visibility !== 'direct'

  const active = useRef(true)
  const load = useCallback(() => {
    getStatusContextWithRefresh(status.id, token || undefined)
      .then(({ context }) => {
        if (active.current) setReplies(context.descendants)
      })
      // The post is still there to read without them.
      .catch(() => {})
  }, [status.id, token])
  useEffect(() => {
    active.current = true
    const timer = thread ? window.setTimeout(load, SETTLED_MS) : undefined
    return () => {
      active.current = false
      window.clearTimeout(timer)
    }
  }, [thread, load])

  // The post's Reply button takes up the box under it.
  const reply = () => {
    if (writing) box.current?.querySelector('textarea')?.focus()
    else setWriting(true)
  }
  useEffect(() => {
    if (writing) box.current?.scrollIntoView({ block: 'nearest' })
  }, [writing])

  return (
    <TimelineStack>
      <StatusCard
        status={status}
        token={token}
        detailed
        inViewer
        startExpanded={post.expanded}
        filterContext={post.filterContext}
        onReply={thread ? reply : undefined}
        onChange={onChange}
        onDeleted={post.onDeleted}
      />
      {thread && token && (
        <div ref={box}>
          <ReplyBox
            status={status}
            token={token}
            writing={writing}
            onWriting={setWriting}
            onPosted={() => {
              onChange?.({ ...status, repliesCount: status.repliesCount + 1 })
              load()
            }}
          />
        </div>
      )}
      {replyRuns(replies).map((run, n) => (
        <div key={run[0].id} data-replies={n === 0 || undefined}>
          {run.map((s, i) => (
            <StatusCard key={s.id} status={s} token={token} filterContext="thread" threadLine={i < run.length - 1} />
          ))}
        </div>
      ))}
    </TimelineStack>
  )
}
