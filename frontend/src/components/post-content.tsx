// The one limit on how much of a post's text is drawn before the reader asks
// for the rest, wherever a post appears: timelines, notifications, search,
// profiles, conversations, quoted posts and edit history. Only the focused
// post of a thread is drawn whole, as it is the place to read one.
//
// Two limits, both lifted together by "Read more":
//
//  -  Height, Mastodon's `StatusContent`: text taller than 35 of its own
//     lines is cut to 35, its last 80px faded out.
//  -  Length: past `TEXT_LIMIT` characters only that many are parsed and
//     drawn at all. A height cut alone still has the browser build and lay
//     out every character under it, and a remote post can be up to the
//     megabyte an inbox accepts; a timeline of those would hang the page.
//
// Unlike Mastodon's "View full post", "Read more" opens the post in place
// rather than going to it.
//
// A post's mentions and hashtags open the person's profile and the hashtag's
// timeline here rather than on the server the post came from
// (`localizeLinks`), in this tab or, with a modifier key, in another. A mention
// is drawn as a chip: the person's picture, short handle and name.
import { useLayoutEffect, useMemo, useRef, useState } from 'react'

import { EmojiHtml, type EmojiList } from '@/components/emoji.tsx'
import { useContentLinks } from '@/hooks/use-content-links.ts'
import { t } from '@/i18n.tsx'
import { localizeLinks, truncateHtml, type LinkedMention, type LinkedTag } from '@/lib/content.ts'
import { useKeptState } from '@/lib/kept-state.ts'
import { koreanBreaks } from '@/lib/korean.ts'
import { motionReduced } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'

/** Text taller than this many of its lines is cut to that many. */
export const MAX_LINES = 35
/**
 * Past this many characters, text is cut whatever its height, and no more of
 * it is drawn until it is opened: far more than 35 lines at any column width.
 */
export const TEXT_LIMIT = 5000

export function PostContent({
  id,
  html,
  emojis,
  className,
  whole = false,
  wrapperClassName,
  buttonClassName,
  mentions,
  tags,
}: {
  /** The post's, for "Read more" to stay pressed wherever it is drawn. */
  id?: string
  /** Server-sanitized HTML, as `EmojiHtml` takes it. */
  html: string
  emojis: EmojiList
  /** The post's mentions, whose links open their profiles here. */
  mentions?: readonly LinkedMention[]
  /** The post's hashtags, whose links open their timelines here. */
  tags?: readonly LinkedTag[]
  /** The text's own classes, which set the line height counted in. */
  className?: string
  /** Draw it all, as the focused post of a thread is. */
  whole?: boolean
  wrapperClassName?: string
  buttonClassName?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useKeptState(id ? `read-more:${id}` : null, false)
  const full = whole || open
  const onLinkClick = useContentLinks()
  const linked = useMemo(() => localizeLinks(html, mentions, tags, true), [html, mentions, tags])
  const breaks = useMemo(() => koreanBreaks(html), [html])
  const short = useMemo(() => (full ? null : truncateHtml(linked, TEXT_LIMIT)), [full, linked])
  // The height the text is cut to, or `null` while it fits.
  const [limit, setLimit] = useState<number | null>(null)

  useLayoutEffect(() => {
    const node = ref.current
    const content = node?.firstElementChild
    if (!node || !content || whole) {
      setLimit(null)
      return
    }
    const measure = () => {
      const style = getComputedStyle(content)
      const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2 || 20
      // `scrollHeight` is the whole text's height even while the box is cut.
      const tall = short?.truncated || node.scrollHeight > line * MAX_LINES
      setLimit((previous) => (tall ? line * MAX_LINES : open ? previous : null))
    }
    measure()
    // The text's own box keeps growing while the wrapper is cut: a
    // translation, an edit, or emoji and fonts arriving change it.
    const observer = new ResizeObserver(measure)
    observer.observe(content)
    return () => observer.disconnect()
  }, [whole, open, short])

  // The height the text was cut to when "Read more" was pressed: it opens
  // from there to its whole height, rather than jumping. "Show less" does
  // jump, as the place the reader is reading moves with it anyway.
  const openedFrom = useRef<number | null>(null)
  useLayoutEffect(() => {
    const node = ref.current
    const from = openedFrom.current
    openedFrom.current = null
    if (!open || !node || from === null || motionReduced()) return
    const to = node.scrollHeight
    if (to <= from) return
    node.style.overflow = 'hidden'
    const opening = node.animate([{ height: `${from}px` }, { height: `${to}px` }], {
      duration: 220,
      easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
    })
    const done = () => {
      node.style.overflow = ''
    }
    opening.onfinish = done
    opening.oncancel = done
    return () => opening.cancel()
  }, [open])

  const cut = limit !== null && !open
  return (
    <div className={wrapperClassName}>
      <div
        ref={ref}
        data-post-text=""
        className={cn(cut && 'post-content-cut overflow-hidden')}
        style={cut ? { maxHeight: limit } : undefined}
        onClick={onLinkClick}
      >
        <EmojiHtml className={cn(className, breaks)} html={short ? short.html : linked} emojis={emojis} />
      </div>
      {limit !== null && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            openedFrom.current = open ? null : (ref.current?.offsetHeight ?? null)
            setOpen(!open)
          }}
          className={cn('text-primary mt-1 text-xs font-medium underline', buttonClassName)}
        >
          {open
            ? t({ id: 'block_modal.show_less', defaultMessage: 'Show less' })
            : t({ id: 'eunha.post_content.read_more', defaultMessage: 'Read more' })}
        </button>
      )}
    </div>
  )
}
