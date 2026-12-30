import { useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react'

import { Popover, PopoverContent } from '@/components/ui/popover.tsx'
import { useIsMobile } from '@/hooks/use-mobile.ts'
import { cn } from '@/lib/utils.ts'

/** Between the line being typed and the list under it on a phone, in pixels:
 *  the account's picture, beside the first line, reaches lower than it. */
const GAP = 20

/** Where the word being typed, from `start` to the caret, is in the window. */
function wordBox(field: HTMLTextAreaElement, start: number): DOMRect {
  const style = getComputedStyle(field)
  const mirror = document.createElement('div')
  for (const property of [
    'box-sizing', 'width', 'padding', 'border', 'font', 'letter-spacing', 'line-height', 'tab-size', 'direction',
  ]) {
    mirror.style.setProperty(property, style.getPropertyValue(property))
  }
  Object.assign(mirror.style, {
    position: 'fixed', top: '0', left: '0', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word',
  })
  const caret = field.selectionStart
  const word = document.createElement('span')
  word.textContent = field.value.slice(start, caret)
  mirror.append(field.value.slice(0, start), word)
  document.body.append(mirror)
  // At the page's corner, so where it is there is where it is in the field.
  const at = word.getBoundingClientRect()
  mirror.remove()
  const box = field.getBoundingClientRect()
  return new DOMRect(box.left + at.left, box.top + at.top - field.scrollTop, at.width, at.height)
}

function scrollerOf(el: Element): Element | null {
  for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(up).overflowY)) return up
  }
  return document.scrollingElement
}

/**
 * What may complete the word being typed in `fieldRef`. No edge of a window
 * cuts it off: on a wide screen it is a popup at the word being typed, drawn
 * over the window and past its edges, and on a phone it is part of the composer,
 * listed under what is written, above the window's controls. Where the room
 * there is short, it stays at the foot of what is seen, clear of the line being
 * typed.
 *
 * It goes last in the box it scrolls with.
 */
export function SuggestionList<T>({
  fieldRef,
  start,
  items,
  active,
  itemKey,
  onSelect,
  label,
  children,
}: {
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
  const listRef = useRef<HTMLUListElement>(null)
  const isMobile = useIsMobile()
  // Another anchor for other items, as the caret has moved by then.
  const anchor = useMemo(
    () => ({
      getBoundingClientRect: () => (fieldRef.current ? wordBox(fieldRef.current, start) : new DOMRect()),
      contextElement: fieldRef.current ?? undefined,
    }),
    [fieldRef, start, items],
  )

  useLayoutEffect(() => {
    const list = listRef.current
    const field = fieldRef.current
    if (!isMobile || !list || !field) return
    const covered = wordBox(field, start).bottom + GAP - list.getBoundingClientRect().top
    if (covered > 0) scrollerOf(list)?.scrollBy({ top: covered, behavior: 'instant' })
  }, [fieldRef, start, items, isMobile])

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
      className={cn(
        'max-h-56 overflow-auto overscroll-contain',
        isMobile
          ? // From edge to edge, on the ground of what the composer is in
            // (`--compose-ground`), which hides what it may lie over.
            'sticky bottom-(--tab-bar-height) z-10 -mx-4 mt-3 shrink-0 border-t bg-(--compose-ground,var(--background))'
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

  if (isMobile) return list

  return (
    // Opened and closed by what is typed; the field keeps the focus.
    <Popover open>
      <PopoverContent
        anchor={anchor}
        align="start"
        initialFocus={false}
        finalFocus={false}
        className="w-80 max-w-(--available-width) p-0"
      >
        {list}
      </PopoverContent>
    </Popover>
  )
}
