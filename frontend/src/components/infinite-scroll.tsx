import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import { LinesSkeleton } from '@/components/skeletons.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Spinner } from '@/components/ui/spinner.tsx'
import { t } from '@/i18n.tsx'
import { cn } from '@/lib/utils.ts'

/** What `element` is scrolled in: a column of the advanced layout, or the page. */
function scrollerOf(element: Element): Element {
  for (let at = element.parentElement; at && at !== document.body; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at
  }
  return document.documentElement
}

/**
 * The word that a list has run out, where there is anything to scroll: all of a
 * short one is seen at once. It keeps its room there too, so that whether it is
 * drawn changes nothing of how tall the page is.
 */
function EndNote() {
  const ref = useRef<HTMLSpanElement>(null)
  const [scrolls, setScrolls] = useState(false)
  useLayoutEffect(() => {
    const scroller = scrollerOf(ref.current!)
    const look = () => setScrolls(scroller.scrollHeight > scroller.clientHeight + 1)
    look()
    const observer = new ResizeObserver(look)
    observer.observe(scroller)
    observer.observe(document.body)
    for (const child of scroller.children) observer.observe(child)
    window.addEventListener('resize', look)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', look)
    }
  }, [])
  return (
    <span ref={ref} className={cn(!scrolls && 'invisible')}>
      {t({ id: 'eunha.infinite_scroll.end', defaultMessage: 'End' })}
    </span>
  )
}

/** Says a list has run out, for one with no `InfiniteScroll` to say it. */
export function ListEnd() {
  return <p className="text-muted-foreground py-4 text-center text-sm"><EndNote /></p>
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

// A sentinel that calls `onLoadMore` when scrolled near the viewport.
//
// The observer speaks only when the sentinel comes into view or leaves it,
// and under a short list it never leaves: it would speak once, while the
// first page was still out, and the list would neither go on nor end. The
// feed hooks give `loadMore` a new identity with each page that lands, so
// watching again then asks whether the list now reaches past the window. A
// page that failed changes nothing, so it is not asked for in a loop: the
// reader is offered another try, in the place the list stopped.
export function InfiniteScroll({
  onLoadMore,
  loading,
  done,
  hasItems,
  continued = false,
}: {
  /** Answers `false` when the page could not be fetched. */
  onLoadMore: () => void | Promise<boolean | void>
  loading: boolean
  done: boolean
  hasItems: boolean
  /** Another list takes up where this one ends: it takes no room, and says
   *  neither that it is loading nor that it has ended. */
  continued?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  // The `onLoadMore` that failed, as another list, or a page landing, has
  // another.
  const [failedOn, setFailedOn] = useState<(() => unknown) | null>(null)
  const load = useCallback(async () => {
    setFailedOn(null)
    if ((await onLoadMore()) === false) setFailedOn(() => onLoadMore)
  }, [onLoadMore])
  const failed = failedOn === onLoadMore && !loading && !done

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        // The last says how it is now. While the page is busy, its coming
        // into view can be told together with its not having been before.
        if (entries.at(-1)?.isIntersecting) void load()
      },
      { rootMargin: '400px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [load])

  return (
    // Never what the browser keeps still as the page changes: it would follow
    // this up as a short list takes its placeholder's place, and the page
    // would go back to its top.
    <div ref={ref} className={cn('text-muted-foreground text-center text-sm [overflow-anchor:none]', continued ? 'mt-0!' : 'py-4')}>
      {continued ? null : loading ? <LinesSkeleton count={2} className="px-3 sm:px-4" /> : done && hasItems ? <EndNote /> : ''}
      {failed && (
        <div role="alert" className="flex items-center justify-center gap-3">
          <span>{t({ id: 'eunha.infinite_scroll.failed', defaultMessage: 'Could not load more.' })}</span>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            {t({ id: 'status.context.retry', defaultMessage: 'Retry' })}
          </Button>
        </div>
      )}
    </div>
  )
}
