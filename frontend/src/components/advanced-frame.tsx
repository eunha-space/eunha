import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'

import { DEFAULT_PANES, PANES, paneTitle, readPanes, writePanes, type PaneId } from '../lib/panes.ts'
import { useLimitedFederation } from '@/hooks/use-limited-federation.ts'
import { ColumnHeader } from '@/components/column-header.tsx'
import { AccountListSkeleton, FeedSkeleton, NotificationsSkeleton } from '@/components/skeletons.tsx'
import { Button } from '@/components/ui/button.tsx'
import { t } from '@/i18n.tsx'

// Kept in step with `.advanced-frame` and `.sidebar-frame` in styles.css.
const RAIL_REM = 14
const GAP_REM = 0.75

function remToPx(rem: number): number {
  return rem * parseFloat(getComputedStyle(document.documentElement).fontSize)
}

/**
 * The advanced layout's columns and where they stand, for the layout itself
 * and for what is drawn in its place until its code is here
 * (`AdvancedFramePlaceholder`).
 */
export function useAdvancedFrame() {
  const [stored, setPanes] = useState<PaneId[]>(() => readPanes())
  const limited = useLimitedFederation()
  // In limited federation mode the federated feed is not offered, here as in
  // the navigation; a stored Elsewhere column is left out rather than
  // forgotten, until the layout is next changed.
  const offered = limited ? stored.filter((id) => id !== 'public') : stored
  const panes = offered.length > 0 ? offered : DEFAULT_PANES
  const available = PANES.filter((p) => !panes.includes(p.id) && !(limited && p.id === 'public'))

  const frameRef = useRef<HTMLDivElement>(null)

  // Tells the stylesheet this layout is mounted: the rail's default `left`
  // assumes a centred reading column, which this does not have. Before the
  // first paint, or the rail would be seen to jump.
  useLayoutEffect(() => {
    document.documentElement.dataset.layout = 'advanced'
    return () => {
      delete document.documentElement.dataset.layout
    }
  }, [])

  // Where the rail and the panes, taken together, should start.
  //
  // The rail is fixed, so it cannot be centred by the flow it is not in — and
  // the panes cannot be centred alone or the group would sit off to one side
  // of its own rail. Both are placed from one number: the group's left edge,
  // which is the middle when it fits and a pinned margin when it does not.
  // Measured rather than computed from pane widths, because the row also
  // carries the Add button and its padding, and a formula that forgot either
  // would drift.
  const place = useCallback(() => {
    const row = frameRef.current
    if (!row) return
    // Summed from the children's own widths rather than from where they land.
    // Measuring a position would read back the very `margin-left` this sets,
    // and observing the row for it would be a resize loop the browser aborts
    // without saying so. A pane's width does not depend on where the row
    // starts, so this is both stable and cheap.
    const style = getComputedStyle(row)
    const gap = parseFloat(style.columnGap) || 0
    const padding =
      (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
    const kids = Array.from(row.children) as HTMLElement[]
    if (kids.length === 0) return
    const content =
      kids.reduce((sum, kid) => sum + kid.offsetWidth, 0) +
      gap * (kids.length - 1) +
      padding

    const group = remToPx(RAIL_REM + GAP_REM) + content
    const left = Math.max(remToPx(1), Math.round((window.innerWidth - group) / 2))
    document.documentElement.style.setProperty('--adv-left', `${left}px`)
  }, [])

  // `useLayoutEffect` so the first paint is already in the right place rather
  // than jumping once measured. The observer watches the viewport only — the
  // row is what this positions, so watching it too would feed back.
  useLayoutEffect(() => {
    place()
    const observer = new ResizeObserver(place)
    observer.observe(document.documentElement)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      document.documentElement.style.removeProperty('--adv-left')
    }
  }, [place, panes.length])

  const update = (next: PaneId[]) => {
    setPanes(next)
    writePanes(next)
  }

  return { panes, available, update, frameRef }
}

function PaneSkeleton({ id }: { id: PaneId }) {
  if (id === 'notifications') return <NotificationsSkeleton />
  if (id === 'messages') return <AccountListSkeleton />
  return <FeedSkeleton />
}

/**
 * The columns while the advanced layout's code is on its way: their headers,
 * where they will be, over placeholders. The first page's loading bar is drawn
 * on those headers (`RefreshBar`); with none on screen it would run along the
 * top of a reading column this layout does not have.
 */
export function AdvancedFramePlaceholder() {
  const { panes, available, frameRef } = useAdvancedFrame()
  return (
    <div ref={frameRef} className="advanced-frame">
      {panes.map((id) => (
        <div key={id} className="advanced-pane">
          <ColumnHeader title={paneTitle(id)}>
            {/* Room for the button that closes the column. Not `invisible`,
                which styles.css has for links, and which takes no room. */}
            <Button variant="ghost" size="icon" disabled className="[visibility:hidden]">
              <X />
            </Button>
          </ColumnHeader>
          <div className="flex-1 space-y-2 overflow-hidden p-3">
            <PaneSkeleton id={id} />
          </div>
        </div>
      ))}
      {/* Room for the Add button, which the row is centred with. */}
      {available.length > 0 && (
        <div className="[visibility:hidden] shrink-0 self-start pt-3">
          <Button variant="outline" size="sm" disabled>
            <Plus /> {t({ id: 'lists.add_member', defaultMessage: 'Add' })}
          </Button>
        </div>
      )}
    </div>
  )
}
