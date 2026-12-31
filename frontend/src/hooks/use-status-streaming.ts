import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'

import type { mastodon } from '../masto.ts'
import { useStreamingSubscription } from './use-streaming-subscription.ts'
import { useTopReached } from './use-top-reached.ts'
import { forgetOwnPost } from '@/lib/own-posts.ts'
import { keepAbove } from '@/lib/posts-above.ts'
import { loadButtonAvatars, loadPostPictures } from '@/lib/post-pictures.ts'
import { jump, scrollerOf, scrollTopOf } from '@/lib/glide.ts'
import { scrollToTop } from '@/lib/scroll-to-top.ts'
import { refreshing } from '@/lib/refresh.ts'

type StatusFeed = {
  items: mastodon.v1.Status[] | null
  restored: boolean
  // Why its first page did not come.
  error: string | null
  reload: () => void
  reloadThen: (ready: (items: mastodon.v1.Status[], land: () => void) => void) => void
  // How many times its first page has been fetched and drawn.
  loads: number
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

/** Posts that came in, held back until asked for (`NewPostsButton`). */
export interface FreshPosts {
  posts: mastodon.v1.Status[]
  // There are more than were fetched; showing them loads the feed anew.
  more: boolean
  show: () => void
  // Asked for, and waiting for what they are drawn with.
  coming: boolean
  // Whether the page is on its way up to those just put in.
  gliding: RefObject<boolean>
}

// `live` came from the stream, newest first; `missed` came while it was down
// and was fetched after.
type Held = { live: mastodon.v1.Status[]; missed: mastodon.v1.Status[]; more: boolean }
const NONE: Held = { live: [], missed: [], more: false }

// How many pages are fetched to close a gap before loading the feed anew.
const CATCH_UP_PAGES = 5

// How many of the posts put in together at the top have their pictures loaded
// first: as many of the shortest as a window shows. The rest load theirs as
// they are reached.
const SHORTEST = 100
const inView = () => Math.ceil(window.innerHeight / SHORTEST)

// The longest that posts asked for wait for pictures that are not here yet.
// Most are, as they load while the button is up; the rest fill in after.
const ASKED_WAIT_MS = 300
const briefly = (loading: Promise<void>) =>
  Promise.race([loading, new Promise<void>((resolve) => window.setTimeout(resolve, ASKED_WAIT_MS))])

// How far apart pictures are loaded ahead, so that a busy timeline does not
// load those of every post that passes behind the button.
const AHEAD_MS = 2000

// Further down than this from where they asked for the posts, the reader has
// gone on reading instead.
const GONE_ON = 40

const isMessage = (s: mastodon.v1.Status) => (s.reblog ?? s).visibility === 'direct'

// Where the posts on screen are, to be found there again once others have gone
// in above them: how far down the page has to be for that, or `null` if none of
// them is left, or only one that has moved up, as a conversation does with a new
// reply. Not left to the browser, as Safari has no scroll anchoring and others
// have none at the very top.
function holdRows(list: HTMLElement | null, scroller: HTMLElement | null) {
  const target = scroller ?? window
  const edge = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight }
  const from = scrollTopOf(target)
  const place = (row: Element) => row.getBoundingClientRect().top + scrollTopOf(target)
  const rows = [...(list?.querySelectorAll('[data-post]') ?? [])]
    .filter((row) => {
      const { top, bottom } = row.getBoundingClientRect()
      return bottom > edge.top && top < edge.bottom
    })
    .map((row) => ({ row, was: place(row) }))
  return () => {
    for (const { row, was } of rows) {
      const down = row.isConnected ? place(row) - was : 0
      if (down > 0) return from + down
    }
    return null
  }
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
 * Keeps a timeline up to date from its stream. A post that arrives is held
 * back, so the page does not move under the reader, until they ask for it, at
 * the top as well as further down: with the button (`NewPostsButton`), or by
 * scrolling up to the top (`useTopReached`). Its pictures load
 * meanwhile. Once they are here, or a moment after it is asked for, it goes in
 * above what is on screen, which stays where it is, and the page glides up to
 * it: it is there before it comes into view. A timeline with nothing in it
 * draws the post once its pictures are here, or have taken too long.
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
  const { mutate, reload, reloadThen, peek } = feed
  const [held, setHeld] = useState<Held>(NONE)
  // What is held right now, ahead of the render that shows it, so that taking
  // it never leaves out a post that came just before.
  const now = useRef<Held>(NONE)
  const hold = useCallback((fn: (held: Held) => Held) => {
    const next = fn(now.current)
    now.current = next.live.length || next.missed.length || next.more ? next : NONE
    setHeld(now.current)
  }, [])
  const latest = useRef(feed)
  latest.current = feed
  // Goes up when the timeline changes, so what was under way for the last one
  // stops.
  const run = useRef(0)
  // Posts from the stream still being prepared, as they are now.
  const preparing = useRef(new Map<string, mastodon.v1.Status>())
  // Posts waiting for their pictures are taken in the order they came, so one
  // that is slow holds back the ones after it, which wait no longer for it
  // than for their own.
  const line = useRef({ length: 0, end: Promise.resolve() })
  // What was asked for is waited for, and then on its way: the button stays,
  // saying what it did, until the page is at the top, so that pressing it twice
  // never presses the post that would be in its place.
  const [asked, setAsked] = useState<{ posts: mastodon.v1.Status[]; more: boolean; coming: boolean } | null>(null)
  const under = useRef(false)
  const gliding = useRef(false)
  const end = useCallback(() => {
    under.current = false
    gliding.current = false
    setAsked(null)
  }, [])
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
          const items = latest.current.items ?? []
          if (!items.length || has(items)) {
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
          // The button waits only for what it shows of one held back. The rest
          // loads once the button is up.
          const loading = latest.current.items?.length
            ? loadButtonAvatars([prepared])
            : loadPictures([prepared])
          const queue = line.current
          if (!loading && !queue.length) {
            finish(prepared)
            return
          }
          queue.length++
          queue.end = queue.end
            .then(() => loading)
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
    [mutate, hold, bogusQuotePolicy, prepare, loadPictures],
  )

  const take = useCallback(
    (next: Held) => {
      hold(() => NONE)
      if (next.more) reload()
      else mutate((items) => withHeld(items, next))
    },
    [mutate, reload, hold],
  )

  useEffect(
    () => () => {
      run.current++
      preparing.current.clear()
      line.current = { length: 0, end: Promise.resolve() }
      hold(() => NONE)
      end()
    },
    [subscribe, token, hold, end],
  )

  // A first page fetched anew has what was held, or its next pages do, but for
  // what came after it was sent.
  const { loads } = feed
  useLayoutEffect(() => {
    const newest = latest.current.items?.[0]?.id
    if (now.current === NONE || !newest) return
    const after = (s: mastodon.v1.Status) => BigInt(s.id) > BigInt(newest)
    hold((h) => {
      const live = h.live.filter(after)
      const missed = h.missed.filter(after)
      return live.length || missed.length ? { live, missed, more: false } : NONE
    })
  }, [loads, hold])

  const catchUp = useCallback(async () => {
    const mine = run.current
    const loaded = latest.current.loads
    // Loaded anew meanwhile, it has nothing to catch up on.
    const stale = () => mine !== run.current || loaded !== latest.current.loads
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
      if (stale()) return
      // Failing to ask leaves `more` true, so the reader is offered a reload
      // rather than left with a gap that nothing shows.
      const page = await peek(maxId).catch(() => null)
      if (!page) break
      missed.push(...page.filter((s) => !known.has(s.id) && !isMessage(s)))
      more = page.length > 0 && !page.some((s) => known.has(s.id))
      maxId = page.at(-1)?.id
    }
    if (stale() || (!missed.length && !more)) return
    const found = { live: [], missed: bogusQuotePolicy ? missed.map(withoutQuoteApproval) : missed, more }
    await loadButtonAvatars(found.missed)
    if (stale()) return
    if (!latest.current.items?.length) take(found)
    else hold((h) => ({ live: h.live, missed: [...found.missed, ...h.missed], more: h.more || more }))
  }, [peek, take, hold, bogusQuotePolicy])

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
  const drawn = useRef(posts)
  drawn.current = posts

  // Loads what the first of them are drawn with while the button is up, so that
  // they are there as soon as they are asked for. Not in a tab no one looks at.
  const aheadAt = useRef(-Infinity)
  useEffect(() => {
    if (!posts.length) return
    let timer: number | undefined
    const plan = () => {
      window.clearTimeout(timer)
      if (document.hidden) return
      timer = window.setTimeout(() => {
        aheadAt.current = performance.now()
        void loadPictures(posts.slice(0, inView()))
      }, Math.max(0, aheadAt.current + AHEAD_MS - performance.now()))
    }
    plan()
    document.addEventListener('visibilitychange', plan)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', plan)
    }
  }, [posts, loadPictures])

  // Draws them above what is on screen and sets off up to them, all before the
  // browser paints.
  const goUp = useCallback(
    (put: () => void) => {
      const scroller = scrollerOf(top.current)
      const target = scroller ?? window
      const place = holdRows(top.current, scroller)
      gliding.current = true
      flushSync(() => {
        put()
        setAsked((asked) => asked && { ...asked, coming: false })
      })
      // With nothing left of what was there, as after a long time away, from as
      // far down as a glide starts.
      jump(target, place() ?? (scroller ?? document.documentElement).scrollHeight)
      scrollToTop(target, end)
    },
    [top, end],
  )

  const show = useCallback(() => {
    if (under.current || now.current === NONE) return
    under.current = true
    const mine = run.current
    const { live, missed, more } = now.current
    const posts = drawn.current
    setAsked({ posts, more, coming: true })
    if (more) {
      reloadThen((page, land) => {
        const go = () => {
          if (mine === run.current) goUp(land)
        }
        const loading = loadPictures(page.slice(0, inView()))
        if (loading) void briefly(loading).then(go)
        else go()
      })
      return
    }
    // Those that come meanwhile wait behind the button in their turn, as their
    // pictures may not be here.
    const ids = new Set([...live, ...missed].map((s) => s.id))
    const target = scrollerOf(top.current) ?? window
    const from = scrollTopOf(target)
    const go = () => {
      if (mine !== run.current) return
      const chosen = (held: Held, those: boolean): Held => ({
        live: held.live.filter((s) => ids.has(s.id) === those),
        missed: held.missed.filter((s) => ids.has(s.id) === those),
        more: those ? false : held.more,
      })
      const next = chosen(now.current, true)
      // Deleted meanwhile, or in a page loaded anew.
      const none = !next.live.length && !next.missed.length
      if (none || scrollTopOf(target) - from > GONE_ON) {
        end()
        return
      }
      goUp(() => {
        hold((held) => chosen(held, false))
        mutate((items) => withHeld(items, next))
      })
    }
    const loading = loadPictures(posts.slice(0, inView()))
    if (loading) void briefly(loading).then(go)
    else go()
  }, [goUp, end, hold, mutate, reloadThen, loadPictures, top])

  // Scrolling up to the top is asking for them, as pressing the button is. Not
  // where the page is on its way up to others, whose reader has not seen that
  // more came, nor while it loads again, which brings them.
  useTopReached(top, {
    on: posts.length > 0 || held.more,
    taken: () => under.current || refreshing(),
    reached: show,
  })

  // The page that was to bring them did not come.
  const { error } = feed
  useEffect(() => {
    if (error && under.current && !gliding.current) end()
  }, [error, end])

  return {
    posts: asked?.posts ?? posts,
    more: asked?.more ?? held.more,
    show,
    coming: asked?.coming ?? false,
    gliding,
  }
}
