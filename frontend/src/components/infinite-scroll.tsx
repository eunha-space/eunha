import { Check } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import { LinesSkeleton } from '@/components/skeletons.tsx'
import { Spinner } from '@/components/ui/spinner.tsx'
import { t } from '@/i18n.tsx'

/** Says a list has run out, for one with no `InfiniteScroll` to say it. */
export function ListEnd() {
  return (
    <p className="text-muted-foreground py-4 text-center text-sm">
      {t({ id: 'eunha.infinite_scroll.end', defaultMessage: 'End' })}
    </p>
  )
}

/** Says that more of a list is on its way from another server, in the place
 *  and the manner in which the list later says it has ended. */
export function ListFetching({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="text-muted-foreground flex items-center justify-center gap-2 px-3 py-4 text-center text-sm">
      <Spinner role="presentation" aria-label={undefined} aria-hidden className="shrink-0" />
      <span className="animate-pulse">{children}</span>
    </p>
  )
}

/** How long `ListFetched` stays, which is as long as its animation runs. */
const FETCHED_SHOWN_MS = 1800

/** Whether to show `ListFetched`, and the call that shows it for a moment,
 *  once a fetch from another server has finished. A second call while it is
 *  shown starts the moment over. */
export function useFetchedMark(): [shown: boolean, mark: () => void] {
  const [shown, setShown] = useState(0)
  useEffect(() => {
    if (!shown) return
    const timer = setTimeout(() => setShown(0), FETCHED_SHOWN_MS)
    return () => clearTimeout(timer)
  }, [shown])
  const mark = useCallback(() => setShown((n) => n + 1), [])
  return [shown > 0, mark]
}

/** Where `ListFetching` was, once what it waited for has come: Search's plain
 *  check fades in, holds, and fades out (`.list-fetched`). */
export function ListFetched() {
  return (
    <p role="status" className="text-muted-foreground flex items-center justify-center px-3 py-4 text-center text-sm">
      <span aria-hidden className="list-fetched flex h-5 items-center">
        <Check className="size-4" />
      </span>
      <span className="sr-only">{t({ id: 'eunha.infinite_scroll.fetched', defaultMessage: 'Fetched' })}</span>
    </p>
  )
}

// A sentinel that calls `onLoadMore` when scrolled near the viewport.
//
// The observer speaks only when the sentinel comes into view or leaves it,
// and under a short list it never leaves: it would speak once, while the
// first page was still out, and the list would neither go on nor end. The
// feed hooks give `loadMore` a new identity with each page that lands, so
// watching again then asks whether the list now reaches past the window. A
// page that failed changes nothing, so it is not asked for in a loop.
export function InfiniteScroll({
  onLoadMore,
  loading,
  done,
  hasItems,
}: {
  onLoadMore: () => void
  loading: boolean
  done: boolean
  hasItems: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) onLoadMore()
      },
      { rootMargin: '400px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [onLoadMore])

  return (
    <div ref={ref} className="text-muted-foreground py-4 text-center text-sm">
      {loading ? <LinesSkeleton count={2} className="px-3 sm:px-4" /> : done && hasItems ? t({ id: 'eunha.infinite_scroll.end', defaultMessage: 'End' }) : ''}
    </div>
  )
}
