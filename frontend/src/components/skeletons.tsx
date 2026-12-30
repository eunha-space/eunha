import { useEffect, useState, type ReactNode } from 'react'

import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton.tsx'
import { Spinner } from '@/components/ui/spinner.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { PROFILE_HEADER } from '@/lib/media-shape.ts'
import { t } from '@/i18n.tsx'

/*
 * Placeholders shaped like the content they stand in for, built from shadcn's
 * `Skeleton`. Each wrapper is announced once as a busy status, so a screen
 * reader hears "Loading" rather than a run of empty boxes.
 */

export function Loading({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div role="status" aria-label={t({ id: 'combobox.loading', defaultMessage: 'Loading' })} aria-busy="true" className={className}>
      {children}
    </div>
  )
}

/** Widths cycled through so a run of placeholder lines doesn't look ruled. */
const WIDTHS = ['w-full', 'w-11/12', 'w-4/5', 'w-2/3', 'w-3/4']

function lines(n: number, className = 'h-4') {
  return Array.from({ length: n }, (_, i) => (
    <Skeleton key={i} className={cn(className, i === n - 1 && n > 1 ? 'w-3/5' : WIDTHS[i % WIDTHS.length])} />
  ))
}

/** A bar standing for words, centred in the height a line of them has, so that
 *  what is under it is where it will be. `line` is that height. */
function Words({ line = 'h-5', className }: { line?: string; className?: string }) {
  return (
    <div className={cn('flex items-center', line)}>
      <Skeleton className={cn('h-3 max-w-full', className)} />
    </div>
  )
}

// How long the posts in a placeholder are, so that a run of them reads as a
// timeline rather than as a table.
const POSTS = [['w-full', 'w-3/4'], ['w-2/3'], ['w-full', 'w-11/12', 'w-1/2'], ['w-4/5'], ['w-full', 'w-3/5']]

/** One post, as `StatusCard` draws it: the picture in a column of its own, and
 *  beside it the name and handle, the text and the buttons. */
export function StatusSkeleton({ n = 0 }: { n?: number }) {
  return (
    <div className="flex gap-3 px-3 py-3 sm:px-4">
      <Skeleton className="size-10 shrink-0 rounded-full" />
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="@container">
          {/* On one line where there is room for both, as on the card. */}
          <div className="flex flex-col @[22rem]:flex-row @[22rem]:gap-x-2">
            <Words line="h-[1.09375rem] @[22rem]:h-5" className="w-28" />
            <Words line="h-[1.09375rem] @[22rem]:h-5" className="w-32" />
          </div>
        </div>
        <div>
          {POSTS[n % POSTS.length].map((width, i) => (
            <Words key={i} line="h-[1.375rem]" className={width} />
          ))}
        </div>
        <div className="flex h-7 items-center justify-between pr-1">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="size-4 rounded-full" />
          ))}
        </div>
      </div>
    </div>
  )
}

/** A timeline of posts, by default enough to reach the foot of the window. */
export function FeedSkeleton({ count = 6 }: { count?: number }) {
  return (
    <Loading>
      <TimelineStack>
        {Array.from({ length: count }, (_, i) => (
          <StatusSkeleton key={i} n={i} />
        ))}
      </TimelineStack>
    </Loading>
  )
}

/** Posts in boxes of their own, each with something to press under it. */
export function PostListSkeleton({ count = 2 }: { count?: number }) {
  return (
    <Loading className="space-y-2">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="rounded-md border">
          <StatusSkeleton n={i} />
          <div className="flex gap-2 px-3 pb-3 sm:px-4">
            <Skeleton className="h-7 w-16" />
            <Skeleton className="h-7 w-16" />
          </div>
        </div>
      ))}
    </Loading>
  )
}

/** The page of one post: the post in full, then the first replies to it. */
export function ThreadSkeleton() {
  return (
    <Loading>
      <TimelineStack>
        <div className="space-y-2 px-3 py-3 sm:px-4">
          <div className="flex gap-3">
            <Skeleton className="size-10 shrink-0 rounded-full" />
            <div className="flex-1 self-center">
              <Words line="h-[1.09375rem]" className="w-32" />
              <Words line="h-[1.09375rem]" className="w-24" />
            </div>
          </div>
          <div>
            {['w-full', 'w-11/12', 'w-3/5'].map((width) => (
              <Words key={width} line="h-6" className={width} />
            ))}
          </div>
          <div className="border-b pb-3">
            <Words className="w-40" />
          </div>
          <div className="flex h-7 items-center justify-between pr-1">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="size-4 rounded-full" />
            ))}
          </div>
        </div>
        <StatusSkeleton n={1} />
        <StatusSkeleton n={0} />
      </TimelineStack>
    </Loading>
  )
}

const SLOW_MS = 600

/**
 * A chat, between its header and its box. They are there from the start and
 * the messages come a moment later, so their place is left empty: a
 * placeholder would only flash by. One that is slow to come gets a spinner.
 */
export function ChatLoading() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS)
    return () => window.clearTimeout(timer)
  }, [])
  return (
    <Loading className="flex flex-1 items-center justify-center">
      {slow && <Spinner role="presentation" aria-label={undefined} className="text-muted-foreground size-5" />}
    </Loading>
  )
}

/** One `AccountRow`: avatar, name, handle. */
export function AccountRowSkeleton() {
  return (
    <div className="flex items-center gap-3 p-2">
      <Skeleton className="size-10 shrink-0 rounded-full" />
      <div className="min-w-0 flex-1">
        <Words line="h-6" className="w-32" />
        <Words className="w-24" />
      </div>
    </div>
  )
}

/** A list of accounts. */
export function AccountListSkeleton({ count = 4 }: { count?: number }) {
  return (
    <Loading className="space-y-1">
      {Array.from({ length: count }, (_, i) => (
        <AccountRowSkeleton key={i} />
      ))}
    </Loading>
  )
}

/** What a visitor's front page says of the server over its posts: its name, a
 *  line about it, and a link. */
export function ServerSummarySkeleton() {
  return (
    <div aria-hidden className="space-y-1 border-b px-3 py-3 sm:px-4">
      <Words line="h-7" className="h-4 w-36" />
      <Words className="w-4/5" />
      <Words line="h-6" className="w-32" />
    </div>
  )
}

/** People to follow, as `PersonRow` draws them: with two lines of their bio
 *  and, beside the name, a button, under why they are suggested. `heading` stands over them from the start. */
export function PeopleSkeleton({ count = 3, heading }: { count?: number; heading?: ReactNode }) {
  return (
    <>
      {heading}
      <Loading>
        <Words line="mt-1 h-4 px-2" className="h-2.5 w-44" />
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className="flex gap-3 px-2">
            <Skeleton className="mt-3 size-10 shrink-0 rounded-full" />
            <div className={cn('min-w-0 flex-1 py-3', i > 0 && 'border-t')}>
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <Words line="h-6" className="w-32" />
                  <Words className="w-24" />
                </div>
                <Skeleton className="h-7 w-16 shrink-0" />
              </div>
              <div className="mt-0.5">
                <Words className="w-full" />
                <Words className="w-2/3" />
              </div>
            </div>
          </div>
        ))}
      </Loading>
    </>
  )
}

/** The room of a `FollowButton` whose account's relationship is not in yet,
 *  so that the name beside it is not cut shorter once it is. */
export function FollowButtonSkeleton() {
  return <Skeleton aria-hidden className="h-7 w-16" />
}

/** A notification, as `Row` in pages/Notifications.tsx draws it: an icon, a
 *  face, what they did, then what it was done to. */
export function NotificationSkeleton() {
  return (
    <div className="flex items-start gap-3 px-3 py-3 sm:px-4">
      <div className="flex h-8 w-10 shrink-0 items-center justify-end">
        <Skeleton className="size-6 rounded-full" />
      </div>
      <div className="min-w-0 flex-1 space-y-1.5">
        <Skeleton className="size-8 rounded-full" />
        <div className="space-y-0.5">
          <Words line="h-[1.375rem]" className="w-40" />
          <Words line="h-[1.375rem]" className="w-2/3" />
        </div>
      </div>
    </div>
  )
}

export function NotificationsSkeleton({ count = 8 }: { count?: number }) {
  return (
    <Loading>
      <TimelineStack>
        {Array.from({ length: count }, (_, i) => (
          <NotificationSkeleton key={i} />
        ))}
      </TimelineStack>
    </Loading>
  )
}

/**
 * A part of a page whose words are known before its data is: `children` is that
 * part itself, drawn with any values while `when`, and each control and value
 * in it (`data-value`) a placeholder of its own size. So it takes the room it
 * will take, in every language and at every width, and only the controls
 * change as the data comes. Nothing in it can be pressed until then, nor while
 * `held`, for one drawn as it was last known.
 */
export function Pending({ when, held = false, children }: { when: boolean; held?: boolean; children: ReactNode }) {
  return (
    <div className="relative">
      {when && (
        <span role="status" aria-busy="true" className="sr-only">
          {t({ id: 'combobox.loading', defaultMessage: 'Loading' })}
        </span>
      )}
      <div data-pending={when ? '' : undefined} inert={when || held}>
        {children}
      </div>
    </div>
  )
}

/**
 * Rows of a plain list — lists, filters, tags, blocked domains, admin
 * entries: a title, a line under it, and room for a control at the end.
 */
export function RowsSkeleton({
  count = 4,
  action = false,
  className,
}: {
  count?: number
  action?: boolean
  className?: string
}) {
  return (
    <Loading className={cn('space-y-2', className)}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center gap-3 rounded-lg border p-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton className={cn('h-4', ['w-40', 'w-56', 'w-32', 'w-48'][i % 4])} />
            <Skeleton className={cn('h-3.5', ['w-64', 'w-44', 'w-56', 'w-36'][i % 4])} />
          </div>
          {action && <Skeleton className="h-8 w-20 shrink-0" />}
        </div>
      ))}
    </Loading>
  )
}

/** The rows of a bordered list inside a settings section, a line of text each
 *  or several, with a button at the end. */
export function ListRowsSkeleton({ count = 2, lines: n = 2 }: { count?: number; lines?: number }) {
  return (
    <Loading className="divide-y rounded border">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center justify-between gap-2 p-2">
          <div className="min-w-0 flex-1">
            {Array.from({ length: n }, (_, line) => (
              <Words key={line} line={line > 0 && n > 2 ? 'h-4' : 'h-5'} className={['w-40', 'w-56', 'w-24'][(i + line) % 3]} />
            ))}
          </div>
          <Skeleton className="h-7 w-16 shrink-0" />
        </div>
      ))}
    </Loading>
  )
}

/** The latest entries of the audit log, as `ActionLogEntry` draws them. */
export function ActionLogSkeleton({ count = 5 }: { count?: number }) {
  return (
    <Loading>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-start gap-3 p-2.5">
          <Skeleton className="size-8 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1">
            <Words className={['w-4/5', 'w-full', 'w-3/5'][i % 3]} />
            <Words line="h-6" className="w-24" />
          </div>
        </div>
      ))}
    </Loading>
  )
}

/** A table: a header row and some body rows. */
export function TableSkeleton({ rows = 5, columns = 4 }: { rows?: number; columns?: number }) {
  return (
    <Loading className="space-y-3">
      <div className="flex gap-4 border-b pb-2">
        {Array.from({ length: columns }, (_, c) => (
          <Skeleton key={c} className="h-4 flex-1" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="flex gap-4">
          {Array.from({ length: columns }, (_, c) => (
            <Skeleton key={c} className={cn('h-5 flex-1', c === 0 && 'flex-[2]')} />
          ))}
        </div>
      ))}
    </Loading>
  )
}

/** Prose: a heading and a few paragraphs, for policies and long text. */
export function TextSkeleton({ paragraphs = 3, heading = true }: { paragraphs?: number; heading?: boolean }) {
  return (
    <Loading className="space-y-5">
      {heading && <Skeleton className="h-6 w-1/3" />}
      {Array.from({ length: paragraphs }, (_, i) => (
        <div key={i} className="space-y-2">
          {lines(3)}
        </div>
      ))}
    </Loading>
  )
}

/** A few lines of text, inline in a panel or a dialog. */
export function LinesSkeleton({ count = 3, className }: { count?: number; className?: string }) {
  return <Loading className={cn('space-y-2', className)}>{lines(count)}</Loading>
}

/** A form: labelled fields and a submit button. */
export function FormSkeleton({ fields = 4 }: { fields?: number }) {
  return (
    <Loading className="space-y-5">
      {Array.from({ length: fields }, (_, i) => (
        <div key={i} className="space-y-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-9 w-full" />
        </div>
      ))}
      <Skeleton className="h-9 w-24" />
    </Loading>
  )
}

/** Cards in a grid: admin dashboards, account details. */
export function CardsSkeleton({ count = 4, className }: { count?: number; className?: string }) {
  return (
    <Loading className={cn('grid gap-3 sm:grid-cols-2', className)}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-2 rounded-xl border p-4">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-7 w-16" />
        </div>
      ))}
    </Loading>
  )
}

/** A detail page: a heading, a block of facts, then a body. */
export function DetailSkeleton() {
  return (
    <Loading className="space-y-6">
      <div className="flex items-center gap-3">
        <Skeleton className="size-12 shrink-0 rounded-full" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-4 w-32" />
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="space-y-1.5">
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="h-4 w-36" />
          </div>
        ))}
      </div>
      <div className="space-y-2">{lines(4)}</div>
    </Loading>
  )
}

/** A profile, as pages/Profile.tsx draws it: header image, picture and
 *  buttons, names, bio, counts, tabs, then posts. */
export function ProfileSkeleton() {
  return (
    <Loading>
      <Skeleton className={cn(PROFILE_HEADER, 'frame-bleed w-auto rounded-none')} />
      <div className="mt-4 flex items-center justify-between gap-4">
        <Skeleton className="size-16 shrink-0 rounded-full" />
        <Skeleton className="h-7 w-24" />
      </div>
      <div className="mt-3">
        <Words line="h-[1.5625rem]" className="h-4 w-40" />
        <Words line="h-6" className="w-28" />
      </div>
      <div className="mt-4">
        <Words line="h-[1.525rem]" className="w-full" />
        <Words line="h-[1.525rem]" className="w-3/4" />
      </div>
      <div className="mt-4 flex gap-5">
        <Words className="w-16" />
        <Words className="w-20" />
        <Words className="w-20" />
      </div>
      <div className="frame-bleed mt-4 mb-3 flex h-[2.9375rem] items-center gap-7 border-b px-4">
        {['w-10', 'w-12', 'w-12'].map((width, i) => (
          <Skeleton key={i} className={cn('h-3', width)} />
        ))}
      </div>
      <TimelineStack>
        <StatusSkeleton n={0} />
        <StatusSkeleton n={1} />
        <StatusSkeleton n={2} />
      </TimelineStack>
    </Loading>
  )
}

/** Hashtags: a name, a line of usage, and a small chart's room. */
export function TagsSkeleton({ count = 5 }: { count?: number }) {
  return (
    <Loading className="space-y-3">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center gap-3">
          <div className="flex-1 space-y-1.5">
            <Skeleton className={cn('h-4', ['w-28', 'w-36', 'w-24'][i % 3])} />
            <Skeleton className="h-3.5 w-40" />
          </div>
          <Skeleton className="h-6 w-16" />
        </div>
      ))}
    </Loading>
  )
}

/** A grid of square tiles, such as custom emoji. */
export function GridSkeleton({ count = 24, className }: { count?: number; className?: string }) {
  return (
    <Loading className={cn('grid grid-cols-8 gap-2', className)}>
      {Array.from({ length: count }, (_, i) => (
        <Skeleton key={i} className="aspect-square w-full" />
      ))}
    </Loading>
  )
}

/** A settings section: a bordered panel with a heading and a control or two. */
export function SectionSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <Loading className="space-y-3 rounded-lg border p-4">
      <Skeleton className="h-5 w-40" />
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className={cn('h-9', i === 0 ? 'w-full' : 'w-2/3')} />
      ))}
    </Loading>
  )
}
