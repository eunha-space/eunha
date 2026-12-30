import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'

import { Popover, PopoverContent } from '@/components/ui/popover.tsx'
import { useKept } from '@/hooks/use-kept.ts'
import { useIsMobile } from '@/hooks/use-mobile.ts'
import { scrollerOf, wordBox } from '@/lib/caret.ts'
import { cn } from '@/lib/utils.ts'

/** Between the line being typed and the list under it on a phone, in pixels:
 *  the account's picture, beside the first line, reaches lower than it. */
const GAP = 20

/**
 * What may complete the word being typed in `fieldRef`. No edge of a window
 * cuts it off: on a wide screen it is a popup at the word being typed, drawn
 * over the window and past its edges, and on a phone it is part of the composer,
 * listed under what is written, above the window's controls. Where the room
 * there is short, it stays at the foot of what is seen, clear of the line being
 * typed.
 *
 * It slides in as `open` turns true and out as it turns false, showing what it
 * last did meanwhile, so it stays drawn by whoever has it. Other items while it
 * is open are simply there (`.suggestions` in styles.css).
 *
 * It goes last in the box it scrolls with.
 */
export function SuggestionList<T>({
  open,
  fieldRef,
  start: startNow,
  items: itemsNow,
  active: activeNow,
  itemKey,
  onSelect,
  label,
  children,
}: {
  open: boolean
  fieldRef: RefObject<HTMLTextAreaElement | null>
  /** Where in the text the word being typed starts. */
  start: number
  items: T[]
  active: number
  itemKey: (item: T) => string
  onSelect: (item: T) => void
  label?: string
  children: (item: T) => ReactNode
}) {
  const { start, items, active } = useKept({ start: startNow, items: itemsNow, active: activeNow }, open)
  const listRef = useRef<HTMLUListElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const isMobile = useIsMobile()
  // Another anchor for other items, as the caret has moved by then. One on its
  // way out stays where it was: what it stood at is another word now.
  const wordRef = useRef(new DOMRect())
  const anchor = useMemo(
    () => ({
      getBoundingClientRect: () => {
        if (open && fieldRef.current) wordRef.current = wordBox(fieldRef.current, start)
        return wordRef.current
      },
      contextElement: fieldRef.current ?? undefined,
    }),
    [open, fieldRef, start, items],
  )

  // On a phone, whether it is drawn: until it has slid out.
  const [drawn, setDrawn] = useState(open)
  if (open && !drawn) setDrawn(true)
  useLayoutEffect(() => {
    if (open || !drawn) return
    let current = true
    // None, and so at once, where motion is reduced.
    const sliding = boxRef.current?.getAnimations().map((animation) => animation.finished) ?? []
    void Promise.allSettled(sliding).then(() => {
      if (current) setDrawn(false)
    })
    return () => {
      current = false
    }
  }, [open, drawn])

  // The line being typed moves out of its way, as far as it has slid in.
  useLayoutEffect(() => {
    const box = boxRef.current
    const list = listRef.current
    const field = fieldRef.current
    if (!open || !isMobile || !box || !list || !field) return
    const clear = () => {
      const { top, height } = box.getBoundingClientRect()
      const gap = GAP * Math.min(1, height / (list.offsetHeight || 1))
      const covered = wordBox(field, start).bottom + gap - top
      if (covered > 0) scrollerOf(box)?.scrollBy({ top: covered, behavior: 'instant' })
    }
    clear()
    const observer = new ResizeObserver(clear)
    observer.observe(box)
    return () => observer.disconnect()
  }, [open, fieldRef, start, items, isMobile])

  // The row the arrow keys reach is seen, without moving what is around the list.
  useLayoutEffect(() => {
    const list = listRef.current
    const row = list?.children[active]
    if (!list || !row) return
    const seen = list.getBoundingClientRect()
    const at = row.getBoundingClientRect()
    if (at.top < seen.top) list.scrollTop -= seen.top - at.top
    else if (at.bottom > seen.bottom) list.scrollTop += at.bottom - seen.bottom
  }, [active, items])

  const list = (
    <ul
      ref={listRef}
      role="listbox"
      aria-label={label}
      data-closed={open ? undefined : ''}
      className={cn(
        'max-h-56 overflow-auto overscroll-contain',
        isMobile
          ? // From edge to edge, on the ground of what the composer is in
            // (`--compose-ground`), which hides what it may lie over.
            'border-t bg-(--compose-ground,var(--background))'
          : 'min-h-0 py-1',
      )}
    >
      {items.map((item, i) => (
        <li key={itemKey(item)} role="option" aria-selected={i === active}>
          <button
            type="button"
            // mousedown (not click) so the textarea keeps focus/caret.
            onMouseDown={(e) => {
              e.preventDefault()
              onSelect(item)
            }}
            className={cn(
              'flex w-full items-center gap-2 py-1.5 text-left text-sm',
              isMobile ? 'px-4' : 'px-2',
              // Hover only highlights; as in Mastodon, it does not move
              // the selection the keys move.
              'hover:bg-accent/60',
              i === active && 'bg-accent',
            )}
          >
            {children(item)}
          </button>
        </li>
      ))}
    </ul>
  )

  if (isMobile) {
    if (!drawn) return null
    return (
      // On its way out it is no longer there for a finger or a screen reader.
      <div
        ref={boxRef}
        inert={!open}
        data-closed={open ? undefined : ''}
        data-at-foot
        className="suggestions sticky bottom-(--tab-bar-height) z-10 -mx-4 shrink-0"
      >
        <div>{list}</div>
      </div>
    )
  }

  return (
    // Opened and closed by what is typed; the field keeps the focus.
    <Popover open={open} back={false}>
      <PopoverContent
        inert={!open}
        anchor={anchor}
        align="start"
        initialFocus={false}
        finalFocus={false}
        className="suggestions-popup w-80 max-w-(--available-width) p-0"
      >
        {list}
      </PopoverContent>
    </Popover>
  )
}
