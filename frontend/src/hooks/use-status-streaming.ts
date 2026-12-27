import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'

import type { mastodon } from '../masto.ts'
import { useStreamingSubscription } from './use-streaming-subscription.ts'
import { forgetOwnPost } from '@/lib/own-posts.ts'
import { keepAbove } from '@/lib/posts-above.ts'
import { loadButtonAvatars, loadPostPictures } from '@/lib/post-pictures.ts'
import { scrollerOf } from '@/lib/glide.ts'
import { scrollToTop } from '@/lib/scroll-to-top.ts'

type StatusFeed = {
  items: mastodon.v1.Status[] | null
  restored: boolean
  reload: () => void
  peek: (maxId?: string) => Promise<mastodon.v1.Status[]>
  mutate: (fn: (items: mastodon.v1.Status[]) => mastodon.v1.Status[]) => void
}

function hasStatusId(status: mastodon.v1.Status, id: string) {
  return status.id === id || status.reblog?.id === id
}

function mergeStatus(status: mastodon.v1.Status, updated: mastodon.v1.Status) {
  if (status.reblog?.id === updated.id) {
    return { ...status, reblog: keepQuoteApproval(updated, status.reblog) }
  }
  if (status.id === updated.id) return keepAbove(keepQuoteApproval(updated, status), status)
  return status
}

// A status that arrives without a quote policy keeps the one it had.
function keepQuoteApproval(updated: mastodon.v1.Status, old: mastodon.v1.Status) {
  return updated.quoteApproval ? updated : { ...updated, quoteApproval: old.quoteApproval }
}

// Mastodon's `bogusQuotePolicy`: the public and hashtag streams send one
// payload to everyone, written for no one, so its `quote_approval` says
// `denied` to every reader. Like Mastodon's web client, drop it rather than
// believe it, down to a boost's post.
function withoutQuoteApproval(status: mastodon.v1.Status): mastodon.v1.Status {
  const bare = { ...status, quoteApproval: null } as unknown as mastodon.v1.Status
  if (status.reblog) bare.reblog = withoutQuoteApproval(status.reblog)
  return bare
}

/** Posts held back while the reader is further down (`NewPostsButton`). */
export interface FreshPosts {
  posts: mastodon.v1.Status[]
  // There are more than were fetched; showing them loads the feed anew.
  more: boolean
  show: () => void
}

// `live` came from the stream, newest first; `missed` came while it was down
// and was fetched after.
type Held = { live: mastodon.v1.Status[]; missed: mastodon.v1.Status[]; more: boolean }
const NONE: Held = { live: [], missed: [], more: false }

// How many pages are fetched to close a gap before loading the feed anew.
const CATCH_UP_PAGES = 5

// How many of the posts put in together at the top have their pictures loaded
// first: about what a window shows. The rest load theirs as they are reached.
const IN_VIEW = 5

const isMessage = (s: mastodon.v1.Status) => (s.reblog ?? s).visibility === 'direct'

function atTop(node: HTMLElement | null) {
  if (!node) return true
  const top = scrollerOf(node)?.getBoundingClientRect().top ?? 0
  return node.getBoundingClientRect().top - top >= -40
}

// `live` goes on top, whatever its age, as it would have on arriving; what
// was missed goes where it belongs. Anything older than all the feed holds is
// left for its next page.
function withHeld(items: mastodon.v1.Status[], held: Held) {
  const known = new Set(items.map((s) => s.id))
  const next = [...held.live.filter((s) => !known.has(s.id)), ...items]
  for (const s of next) known.add(s.id)
  for (const s of held.missed) {
    if (known.has(s.id)) continue
    const at = next.findIndex((other) => BigInt(other.id) < BigInt(s.id))
    if (at < 0) continue
    next.splice(at, 0, s)
    known.add(s.id)
  }
  return next
}

/**
 * Keeps a timeline up to date from its stream. A post that arrives while the
 * reader is at the top is drawn there; further down it is held back, so the
 * page does not move under them, until they ask for it (`NewPostsButton`) or
 * scroll up to the top. Either way it is drawn once its pictures are here, or
 * have taken too long, so that it comes in whole.
 *
 * Events sent while the connection was down are gone, so each time it is made
 * again the newest pages are fetched, until one reaches a post the feed had.
 */
export function useStatusStreaming({
  enabled = true,
  token,
  subscribe,
  feed,
  top,
  bogusQuotePolicy = false,
  prepare,
}: {
  enabled?: boolean
  token?: string
  // The stream is a public or hashtag one; see `withoutQuoteApproval`.
  bogusQuotePolicy?: boolean
  subscribe: (client: mastodon.streaming.Client) => mastodon.streaming.Subscription
  // Fetches what a new post is drawn with, before it is; `null` when it needs
  // nothing. It does not fail.
  prepare?: (status: mastodon.v1.Status) => Promise<mastodon.v1.Status> | null
  feed: StatusFeed
  // The list of posts, whose place says whether the reader is at the top.
  top: RefObject<HTMLElement | null>
}): FreshPosts {
  const { mutate, reload, peek } = feed
  const [held, setHeld] = useState<Held>(NONE)
  // What is held right now, ahead of the render that shows it, so that taking
  // it never leaves out a post that came just before.
  const now = useRef<Held>(NONE)
  const hold = useCallback((fn: (held: Held) => Held) => {
    now.current = fn(now.current)
    setHeld(now.current)
  }, [])
  const latest = useRef(feed)
  latest.current = feed
  // Goes up when the timeline changes, so what was under way for the last one
  // stops.
  const run = useRef(0)
  // Posts from the stream still being prepared, as they are now.
  const preparing = useRef(new Map<string, mastodon.v1.Status>())
  // Posts waiting for their pictures are drawn in the order they came, so one
  // that is slow holds back the ones after it, which wait no longer for it
  // than for their own.
  const line = useRef({ length: 0, end: Promise.resolve() })
  // Whether what is held waits for its pictures, to be put in at the top.
  const taking = useRef(false)
  const loadPictures = useCallback(
    (posts: mastodon.v1.Status[]) =>
      loadPostPictures(posts, top.current?.clientWidth || window.innerWidth),
    [top],
  )

  const onEvent = useCallback(
    (event: mastodon.streaming.Event) => {
      if (
        bogusQuotePolicy &&
        (event.event === 'update' || event.event === 'status.update')
      ) {
        event = { ...event, payload: withoutQuoteApproval(event.payload) }
      }
      const everywhere = (fn: (items: mastodon.v1.Status[]) => mastodon.v1.Status[]) => {
        mutate(fn)
        hold((h) =>
          h.live.length || h.missed.length ? { ...h, live: fn(h.live), missed: fn(h.missed) } : h,
        )
      }
      if (event.event === 'update') {
        const status = event.payload
        // A message arriving live would otherwise appear at the top of the
        // home timeline, which is the one place Messages exists to keep it
        // out of. Dropping it here rather than in the reducer keeps the feed's
        // pagination cursor on what the server sent.
        if (isMessage(status)) return
        // The first page, still on its way, has it.
        if (!latest.current.items) return
        const add = (status: mastodon.v1.Status) => {
          const has = (list: mastodon.v1.Status[]) => list.some((item) => hasStatusId(item, status.id))
          const merged = (list: mastodon.v1.Status[]) => list.map((item) => mergeStatus(item, status))
          // While those held are about to go in, it joins them, to stay above.
          if (has(latest.current.items ?? []) || (atTop(top.current) && !taking.current)) {
            mutate((list) => (has(list) ? merged(list) : [status, ...list]))
            return
          }
          hold((h) =>
            has(h.live) || has(h.missed)
              ? { ...h, live: merged(h.live), missed: merged(h.missed) }
              : { ...h, live: [status, ...h.live] },
          )
        }
        const mine = run.current
        const waiting = preparing.current
        waiting.set(status.id, status)
        const finish = (prepared: mastodon.v1.Status) => {
          // Deleted meanwhile, it is not there; edited, it is the new one.
          const now = waiting.get(status.id)
          if (mine !== run.current || !now) return
          waiting.delete(status.id)
          add(keepAbove(now, prepared))
        }
        const draw = (prepared: mastodon.v1.Status) => {
          if (mine !== run.current || !waiting.has(status.id)) return
          // One to be held back may never be looked at: only what the button
          // shows of it is loaded now, and the rest when it is asked for
          // (`show`).
          const seen = atTop(top.current)
          const loading = seen ? loadPictures([prepared]) : loadButtonAvatars([prepared])
          const queue = line.current
          if (!loading && !queue.length) {
            finish(prepared)
            return
          }
          queue.length++
          queue.end = queue.end
            .then(() => loading)
            // The reader may have come up to the top meanwhile.
            .then(() => (!seen && atTop(top.current) ? loadPictures([prepared]) : null))
            .then(() => {
              queue.length--
              finish(prepared)
            })
        }
        const ready = prepare?.(status)
        if (ready) void ready.then(draw)
        else draw(status)
        return
      }

      if (event.event === 'status.update') {
        const waiting = preparing.current.get(event.payload.id)
        if (waiting) preparing.current.set(waiting.id, mergeStatus(waiting, event.payload))
        everywhere((items) => items.map((item) => mergeStatus(item, event.payload)))
        return
      }

      if (event.event === 'delete') {
        forgetOwnPost(event.payload)
        preparing.current.delete(event.payload)
        everywhere((items) => items.filter((item) => !hasStatusId(item, event.payload)))
      }
    },
    [mutate, hold, bogusQuotePolicy, top, prepare, loadPictures],
  )

  const take = useCallback(
    (next: Held) => {
      hold(() => NONE)
      if (next.more) reload()
      else mutate((items) => withHeld(items, next))
    },
    [mutate, reload, hold],
  )

  // Puts in what is held once the pictures of the newest are here, if the
  // reader is still at the top by then; if not, it stays held.
  const takeHeld = useCallback(() => {
    if (taking.current || now.current === NONE) return
    const { live, missed, more } = now.current
    const loading = more ? null : loadPictures([...live, ...missed].slice(0, IN_VIEW))
    if (!loading) {
      take(now.current)
      return
    }
    const mine = run.current
    taking.current = true
    void loading.then(() => {
      if (mine !== run.current) return
      taking.current = false
      if (now.current !== NONE && atTop(top.current)) take(now.current)
    })
  }, [take, loadPictures, top])

  useEffect(
    () => () => {
      run.current++
      preparing.current.clear()
      line.current = { length: 0, end: Promise.resolve() }
      taking.current = false
      hold(() => NONE)
    },
    [subscribe, token, hold],
  )

  const catchUp = useCallback(async () => {
    const mine = run.current
    const had = latest.current.items
    if (!had) return
    const known = new Set(
      [...had, ...now.current.live, ...now.current.missed].map((s) => s.id),
    )
    // Once the subscription has been made too, so nothing falls between the
    // page and the stream; and not all at once when a server comes back.
    await new Promise((resolve) => window.setTimeout(resolve, 1000 + Math.random() * 2000))
    const missed: mastodon.v1.Status[] = []
    let more = true
    let maxId: string | undefined
    for (let i = 0; more && i < CATCH_UP_PAGES; i++) {
      if (mine !== run.current) return
      // Failing to ask leaves `more` true, so the reader is offered a reload
      // rather than left with a gap that nothing shows.
      const page = await peek(maxId).catch(() => null)
      if (!page) break
      missed.push(...page.filter((s) => !known.has(s.id) && !isMessage(s)))
      more = page.length > 0 && !page.some((s) => known.has(s.id))
      maxId = page.at(-1)?.id
    }
    if (mine !== run.current || (!missed.length && !more)) return
    const found = { live: [], missed: bogusQuotePolicy ? missed.map(withoutQuoteApproval) : missed, more }
    await (atTop(top.current) && !more
      ? loadPictures(found.missed.slice(0, IN_VIEW))
      : loadButtonAvatars(found.missed))
    if (mine !== run.current) return
    // Any held at the top are about to go in, and these go with them.
    if (atTop(top.current) && now.current === NONE) take(found)
    else hold((h) => ({ live: h.live, missed: [...found.missed, ...h.missed], more: h.more || more }))
  }, [peek, take, hold, top, bogusQuotePolicy, loadPictures])

  const onOpen = useCallback(
    (again: boolean) => {
      if (again || latest.current.restored) {
        void catchUp()
      }
    },
    [catchUp],
  )

  useStreamingSubscription({ enabled, token, subscribe, onEvent, onOpen })

  // What the feed has taken in since, such as the reader's own post, or has
  // below its last page, is not waiting.
  const posts = useMemo(() => {
    if (!held.live.length && !held.missed.length) return []
    const items = feed.items ?? []
    const known = new Set(items.map((s) => s.id))
    return withHeld(items, held).filter((s) => !known.has(s.id))
  }, [held, feed.items])

  // Reaching the top is asking for them.
  const waiting = posts.length > 0 || held.more
  useEffect(() => {
    if (!waiting) return
    const target: HTMLElement | Window = scrollerOf(top.current) ?? window
    const onScroll = () => {
      if (atTop(top.current)) takeHeld()
    }
    target.addEventListener('scroll', onScroll, { passive: true })
    return () => target.removeEventListener('scroll', onScroll)
  }, [waiting, takeHeld, top])

  // Glides up first and shows them once there, so they come in at the top,
  // in view, as X has it. Reaching the top on the way may have shown them
  // already.
  const show = useCallback(() => {
    // Loading on the way up, they have less to wait for there.
    const { live, missed, more } = now.current
    if (!more) void loadPictures([...live, ...missed].slice(0, IN_VIEW))
    scrollToTop(scrollerOf(top.current) ?? window, takeHeld)
  }, [takeHeld, loadPictures, top])

  return { posts, more: held.more, show }
}
