// An ad between a timeline's posts or in the right sidebar (`crate::ads`), as
// the admin's Ads page places it: the label first, saying what it is and who
// placed it, then the advertiser, their words, and a link drawn as a post's
// link preview is.
//
// It is not a post, so it has no replies, reposts or likes: its menu says
// why it is shown, hides it, or reports it to the staff. How many times this
// browser showed an ad today is counted here, not on the server.
import { Component, useContext, useEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'
import { toast } from 'sonner'
import { EyeOff, Flag, Info, Megaphone, MoreHorizontal } from 'lucide-react'

import {
  countAd,
  getSidebarAds,
  getTimelineAds,
  hideAd,
  unhideAd,
  type Ad,
  type AdPlacement,
  type AdTimeline,
  type TimelineAdsAnswer,
} from '../ads-api.ts'
import { AdReportDialog } from '@/components/ad-report-dialog.tsx'
import { Blurhash } from '@/components/blurhash.tsx'
import { Button } from '@/components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx'
import { siteName } from '@/lib/server-meta.ts'
import { currentLocale, t } from '@/i18n.tsx'
import { kept } from '@/lib/kept.ts'
import { lateRow } from '@/lib/late-row.ts'
import { PeekContext, resumedEntry } from '@/lib/resume.ts'
import { sharedRequest } from '@/lib/shared-request.ts'
import { cn } from '@/lib/utils.ts'

const SHOWN_KEY = 'eunha:ads:shown'
const HIDDEN_KEY = 'eunha:ads:hidden'

/** Today, in this browser's time zone, as `YYYY-MM-DD`. */
function today(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

/** How many times this browser showed each ad today. */
function shownToday(): Record<string, number> {
  const stored = readJson<{ day?: string; counts?: Record<string, number> }>(SHOWN_KEY, {})
  return stored.day === today() ? (stored.counts ?? {}) : {}
}

function recordShown(id: string) {
  const counts = shownToday()
  counts[id] = (counts[id] ?? 0) + 1
  try {
    localStorage.setItem(SHOWN_KEY, JSON.stringify({ day: today(), counts }))
  } catch {
    // Private browsing may refuse; the ad is still counted on the server.
  }
}

/** What a visitor who is not signed in hid, which only this browser keeps. */
function hiddenHere(): string[] {
  return readJson<string[]>(HIDDEN_KEY, [])
}

/** Whether a visitor hid the ad in this browser, and it can still be hidden. */
const isHiddenHere = (ad: Ad) => ad.hideable !== false && hiddenHere().includes(ad.id)

function setHiddenHere(ids: string[]) {
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(ids))
  } catch {
    // As above.
  }
}

/** An ad in its slot, and what became of it there. */
export interface PlacedAd {
  ad: Ad
  counted: boolean
  hidden: boolean
}
interface TimelineAds {
  firstAfter: number
  every: number
  queue: PlacedAd[]
}

// The ads each history entry's timeline had, for Back and Forward to bring it
// back with: asked for again, they would come in among posts already drawn,
// or not at all, having been shown.
const placed = kept<{ ads: TimelineAds | null }>(30)

/** How many times a timeline may show the ad before it is loaded again. A
 *  sidebar ad standing in keeps one place there, as in the sidebar, until it is
 *  hidden or reaches its daily limit, if it has one. */
function timesLeft(ad: Ad, shown: number): number {
  const left = ad.daily_per_member === null ? 1 : Math.max(0, ad.daily_per_member - shown)
  return ad.placement === 'sidebar' ? Math.min(1, left) : left
}

function place(placement: TimelineAdsAnswer, token: string | null): TimelineAds | null {
  if (placement.ads.length === 0) return null
  const shown = shownToday()
  const left = new Map(
    placement.ads
      .filter((ad) => token || !isHiddenHere(ad))
      .map((ad) => [ad.id, timesLeft(ad, shown[ad.id] ?? 0)]),
  )
  const queue: PlacedAd[] = []
  for (let round = 0; ; round++) {
    const turn = placement.ads.filter((ad) => (left.get(ad.id) ?? 0) > round)
    if (turn.length === 0) break
    queue.push(...turn.map((ad) => ({ ad, counted: false, hidden: false })))
  }
  if (queue.length === 0) return null
  return { firstAfter: placement.first_after, every: placement.every, queue }
}

/**
 * A timeline's ads, in the order its slots take them: each ad as many times
 * as this browser may still show it today, taking turns. `sidebar` is whether
 * the right sidebar is beside the timeline when it loads; the sidebar ads that
 * stand in without one are left out by the feed if one appears. Those that
 * come once the posts of `list` are on screen start further down (`lateRow`).
 */
export function useTimelineAds(
  kind: AdTimeline,
  token: string | null,
  sidebar: boolean,
  list: RefObject<HTMLElement | null>,
) {
  // The entries `useInfiniteFeed` keeps the timeline's posts by.
  const location = useLocation()
  const navigationType = useNavigationType()
  const peek = useContext(PeekContext)
  const entry = `${kind}:${peek ? peek.entry : location.key}`
  const from = peek ? peek.resume : resumedEntry(location, navigationType)
  const resume = from === null ? null : `${kind}:${from}`
  const [held, setHeld] = useState(() => ({ kind, ads: (resume && placed.get(resume)?.ads) || null }))
  const still = !!peek?.still
  useEffect(() => {
    const before = resume ? placed.get(resume) : undefined
    if (before) {
      placed.set(entry, before)
      setHeld({ kind, ads: before.ads })
      return
    }
    // Not for a timeline that may never be brought in.
    if (still) return
    let live = true
    getTimelineAds(kind, currentLocale(), sidebar)
      .then((placement) => {
        if (!live) return
        const ads = place(placement, token)
        if (ads) ads.firstAfter = lateRow(list.current, ads.firstAfter - 1) + 1
        placed.set(entry, { ads })
        setHeld({ kind, ads })
      })
      .catch(() => {})
    return () => {
      live = false
    }
    // `resume` is where `entry` starts from, once; a window resized since
    // brings no new ads in among the posts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, token, entry, still])
  return held.kind === kind ? held.ads : null
}

// Every page draws its own sidebar, so the ad picked for it stays for five
// minutes, counted once, instead of a new one at every page the reader opens.
const sidebarAd = sharedRequest<PlacedAd | null>(5 * 60_000)

async function pickSidebarAd(token: string | null): Promise<PlacedAd | null> {
  const ads = await getSidebarAds(currentLocale())
  const shown = shownToday()
  const times = (ad: Ad) => shown[ad.id] ?? 0
  // The one this browser showed least today, so that they take turns.
  const [ad] = ads
    .filter((ad) => (token || !isHiddenHere(ad)) && (ad.daily_per_member === null || times(ad) < ad.daily_per_member))
    .sort((a, b) => times(a) - times(b))
  return ad ? { ad, counted: false, hidden: false } : null
}

/** The right sidebar's ad, or none. */
export function useSidebarAd(token: string | null): PlacedAd | null {
  const key = `${token ?? ''}:${currentLocale()}`
  const [held, setHeld] = useState<{ key: string; placed: PlacedAd | null }>({ key, placed: null })
  useEffect(() => {
    let live = true
    sidebarAd
      .get(key, () => pickSidebarAd(token))
      .then((placed) => {
        if (live) setHeld({ key, placed })
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [key, token])
  return held.key === key ? held.placed : null
}

/** The slot after the timeline's `row`th row (from 0), or none. */
export function adSlotAfter(row: number, firstAfter: number, every: number): number | null {
  const first = firstAfter - 1
  if (first < 0 || every <= 0 || row < first || (row - first) % every !== 0) return null
  return (row - first) / every
}

/** Draws nothing in place of an ad that failed to draw: an ad must never
 *  take the timeline or sidebar around it down. */
class AdBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

interface AdSlotProps {
  placed: PlacedAd
  token: string | null
  placement: AdPlacement
  className?: string
}

/** An ad's slot: the ad, or the line left where it was hidden. */
export function AdSlot(props: AdSlotProps) {
  return (
    <AdBoundary>
      <AdSlotInner {...props} />
    </AdBoundary>
  )
}

function AdSlotInner({ placed, token, placement, className }: AdSlotProps) {
  const { ad } = placed
  const [hidden, setHiddenNow] = useState(placed.hidden)
  const setHidden = (hidden: boolean) => {
    placed.hidden = hidden
    setHiddenNow(hidden)
  }

  const hide = async () => {
    setHidden(true)
    if (!token) {
      setHiddenHere([...hiddenHere(), ad.id])
      return
    }
    try {
      await hideAd(ad.id)
    } catch {
      setHidden(false)
      toast.error(t({ id: 'eunha.ads.could_not_hide', defaultMessage: 'Could not hide the ad. Try again.' }))
    }
  }
  const undo = async () => {
    setHidden(false)
    if (!token) {
      setHiddenHere(hiddenHere().filter((id) => id !== ad.id))
      return
    }
    try {
      await unhideAd(ad.id)
    } catch {
      setHidden(true)
    }
  }

  const inSidebar = placement === 'sidebar'
  if (hidden) {
    return (
      <div role="status" data-ad-hidden="" className={cn('text-muted-foreground flex items-center gap-3 py-2 text-sm', inSidebar ? 'px-5' : 'px-3 sm:px-4', className)}>
        <span className={cn('flex shrink-0 justify-end', !inSidebar && 'w-10')}>
          <EyeOff className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          {t({ id: 'eunha.ads.hidden', defaultMessage: 'Ad hidden. You won’t see this one from {advertiser} again.' }, { advertiser: ad.advertiser })}
        </span>
        <Button variant="ghost" size="sm" className="text-primary font-semibold" onClick={() => void undo()}>
          {t({ id: 'eunha.ads.undo', defaultMessage: 'Undo' })}
        </Button>
      </div>
    )
  }
  return (
    <AdCard
      ad={ad}
      placement={placement}
      placed={placed}
      signedIn={!!token}
      onHide={() => void hide()}
      className={className}
    />
  )
}

/** The card itself, also drawn as the admin's preview. */
export function AdCard({
  ad,
  placement,
  placed,
  signedIn,
  onHide,
  preview = false,
  className,
}: {
  ad: Ad
  placement: AdPlacement
  /** Its slot, which it is counted in once. */
  placed?: PlacedAd
  signedIn: boolean
  onHide?: () => void
  /** The admin's preview: nothing is counted or sent. */
  preview?: boolean
  className?: string
}) {
  const [why, setWhy] = useState(false)
  const [reporting, setReporting] = useState(false)
  const article = useRef<HTMLElement>(null)

  // Counted once, when half of it has been on screen.
  useEffect(() => {
    const el = article.current
    if (preview || placed?.counted || !el || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          observer.disconnect()
          if (placed) placed.counted = true
          recordShown(ad.id)
          countAd(ad.id, 'impressions')
        }
      },
      { threshold: 0.5 },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [ad.id, placed, preview])

  const inSidebar = placement === 'sidebar'
  const label = t({ id: 'eunha.ads.label', defaultMessage: 'Ad' })
  const ariaLabel = t({ id: 'eunha.ads.aria_label', defaultMessage: 'Ad: {advertiser}' }, { advertiser: ad.advertiser })
  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t({ id: 'eunha.ads.menu', defaultMessage: 'Ad options' })}
        className="text-muted-foreground hover:text-foreground ml-auto shrink-0"
      >
        <MoreHorizontal className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto whitespace-nowrap">
        <DropdownMenuItem onClick={() => setWhy(true)}>
          <Info />
          {t({ id: 'eunha.ads.why', defaultMessage: 'Why am I seeing this ad?' })}
        </DropdownMenuItem>
        {!preview && (
          <>
            {ad.hideable !== false && (
              <DropdownMenuItem onClick={onHide}>
                <EyeOff />
                {t({ id: 'eunha.ads.hide', defaultMessage: 'Hide this ad' })}
              </DropdownMenuItem>
            )}
            {signedIn && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => setReporting(true)}>
                  <Flag />
                  {t({ id: 'eunha.ads.report', defaultMessage: 'Report this ad' })}
                </DropdownMenuItem>
              </>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const picture = ad.image && (
    <span className="bg-muted relative block aspect-[1.91/1] w-full overflow-hidden">
      {ad.image.blurhash && <Blurhash hash={ad.image.blurhash} className="absolute inset-0 h-full w-full" />}
      <img
        src={ad.image.url}
        alt={ad.image.description}
        loading="lazy"
        className="relative h-full w-full object-cover"
      />
    </span>
  )
  const dialogs = (
    <>
      <Dialog open={why} onOpenChange={setWhy}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t({ id: 'eunha.ads.why', defaultMessage: 'Why am I seeing this ad?' })}</DialogTitle>
            <DialogDescription>
              {t({ id: 'eunha.ads.why_explained', defaultMessage: 'This ad was placed by the staff of {name}.' }, { name: siteName() })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => setWhy(false)}>{t({ id: 'eunha.ads.got_it', defaultMessage: 'Got it' })}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {signedIn && !preview && <AdReportDialog ad={ad} open={reporting} onOpenChange={setReporting} />}
    </>
  )
  const link = {
    href: preview ? undefined : ad.link.url,
    target: '_blank',
    rel: 'sponsored noopener noreferrer',
    onClick: preview ? (e: MouseEvent) => e.preventDefault() : () => countAd(ad.id, 'clicks'),
  }

  // A title that only repeats the advertiser, named above it, is left out.
  const title = ad.link.title.trim() === ad.advertiser.trim() ? '' : ad.link.title

  // The sidebar is narrow, so the ad says each thing once: its label and
  // advertiser on one line, then all the rest as one link, with no preview
  // box to name the site and the advertiser again. Its inset is the other
  // sidebar cards': their own padding and their rows'. The picture goes out to
  // the card's padding, as a row's highlight does, with the same gap all round.
  if (inSidebar) {
    const lines = [
      title && <strong key="title" className="line-clamp-2 max-w-full font-semibold group-hover:underline">{title}</strong>,
      ad.text && <span key="text" className="block max-w-full leading-normal break-words whitespace-pre-line">{ad.text}</span>,
      ad.link.description && <span key="description" className="text-muted-foreground line-clamp-2 max-w-full text-xs">{ad.link.description}</span>,
    ].filter(Boolean)
    return (
      <article ref={article} data-ad="" aria-label={ariaLabel} className={cn('space-y-2 px-5 py-3 text-sm', className)}>
        <div className="flex items-center gap-2">
          <p className="min-w-0 truncate">
            <span className="text-muted-foreground">{label}</span>
            <span className="text-muted-foreground"> · </span>
            <strong className="font-semibold">{ad.advertiser}</strong>
          </p>
          {menu}
        </div>
        <a {...link} className="group block space-y-1 no-underline">
          {picture && <span className="-mx-3 mb-2 block overflow-hidden rounded-lg">{picture}</span>}
          {lines.slice(0, -1)}
          {/* The site is at the right of the last line, or on a line of its
              own under it where the two do not fit beside each other. */}
          <span className="flex flex-wrap items-baseline-last justify-between gap-x-3 gap-y-1">
            {lines.at(-1)}
            <span className="text-muted-foreground max-w-full truncate text-xs group-hover:underline">{ad.domain}</span>
          </span>
        </a>
        {dialogs}
      </article>
    )
  }

  return (
    <article
      ref={article}
      data-ad=""
      aria-label={ariaLabel}
      className={cn('px-3 py-3 sm:px-4', className)}
    >
      <p className="text-muted-foreground mb-1.5 flex items-center gap-3 text-xs">
        <span className="flex w-10 shrink-0 justify-end">
          <Megaphone className="size-3.5" />
        </span>
        <span className="min-w-0">
          <strong className="text-foreground font-semibold">{label}</strong>
          {' · '}
          {t({ id: 'eunha.ads.placed_by_staff', defaultMessage: 'From staff' })}
        </span>
      </p>
      <div className="flex gap-3">
        <div
          aria-hidden
          className="bg-foreground text-background flex size-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold"
        >
          {Array.from(ad.advertiser.trim())[0]?.toUpperCase() ?? ''}
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-start gap-2 text-sm">
            {/* The site is named once, in the link's preview below. */}
            <span className="min-w-0 truncate leading-tight font-semibold">{ad.advertiser}</span>
            {menu}
          </div>
          {ad.text && <p className="text-[0.9375rem] leading-normal break-words whitespace-pre-line">{ad.text}</p>}
          <a
            {...link}
            className="mt-2 flex flex-col overflow-hidden rounded-xl border no-underline"
          >
            {picture}
            <span className="hover:bg-muted/40 flex min-w-0 flex-col gap-0.5 p-3 text-sm">
              <span className="text-muted-foreground truncate text-xs">{ad.domain}</span>
              {title && <strong className="text-foreground line-clamp-2 font-semibold">{title}</strong>}
              {ad.link.description && (
                <span className="text-muted-foreground line-clamp-2 text-xs">{ad.link.description}</span>
              )}
            </span>
          </a>
        </div>
      </div>
      {dialogs}
    </article>
  )
}
