import { Plus } from 'lucide-react'
import { DragDropProvider, KeyboardSensor, PointerSensor } from '@dnd-kit/react'
import { PointerActivationConstraints } from '@dnd-kit/dom'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { arrayMove } from '@dnd-kit/helpers'

import { getToken } from '../auth.ts'
import { cn } from '@/lib/utils.ts'
import { paneTitle, type PaneId } from '../lib/panes.ts'
import { useAdvancedFrame } from '@/components/advanced-frame.tsx'
import { ColumnHeader } from '@/components/column-header.tsx'
import { StatusFeed } from '@/components/status-feed.tsx'
import { NotificationRequestsButton, NotificationsFeed } from '@/pages/Notifications.tsx'
import { MessagesFeed, NewMessageButton } from '@/pages/Messages.tsx'
import {
  AnnouncementsButton,
  AnnouncementsPanel,
  useAnnouncements,
} from '@/components/announcements.tsx'
import { Button } from '@/components/ui/button.tsx'
import { XButton } from '@/components/ui/x-button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx'
import { t } from '@/i18n.tsx'

/**
 * Several timelines at once, for people who want them.
 *
 * Each pane scrolls on its own and holds its own stream, which is the point —
 * the single column can only show one feed and makes you navigate to compare.
 * The row scrolls sideways when the panes outgrow the window rather than
 * squeezing them, because a timeline narrower than its posts is not a timeline.
 */
// Each pane is one of three shapes: a status timeline, the notification list,
// or the message list. They keep their own scroll and their own stream, which
// is the point of showing them at once.
function PaneBody({
  id,
  token,
}: {
  id: PaneId
  token: string | null
}) {
  if (id === 'notifications') return <NotificationsFeed />
  if (id === 'messages') return <MessagesFeed />
  // This layout has no right sidebar, so home alone takes the sidebar's ads,
  // not every pane at once.
  return <StatusFeed kind={id} token={token} sidebar={id !== 'home'} />
}

// One column: a sortable whose header bar is the handle.
//
// What follows the cursor is this element itself — dnd-kit lifts the column
// and leaves a hidden placeholder holding its place in the row. That is what
// was wanted here and it is also the only sound choice: the `clone` feedback
// would copy a live timeline, and a copy of a timeline is a second timeline,
// mounting its own feed for as long as the drag lasted.
function Pane({
  id,
  index,
  onClose,
  canClose,
  token,
}: {
  id: PaneId
  index: number
  onClose: () => void
  canClose: boolean
  token: string | null
}) {
  // The home column carries the announcements, as Mastodon's does in its
  // advanced layout too.
  const announcements = useAnnouncements(id === 'home' ? token : null)
  const { ref, handleRef, isDragSource } = useSortable({
    id,
    index,
    // `idle` so a column also slides when the order changes with no drag in
    // progress — closing a pane, or a keyboard move that has already landed.
    transition: { idle: true },
  })

  return (
    <div ref={ref} className={cn('advanced-pane', isDragSource && 'shadow-xl')}>
      <ColumnHeader title={paneTitle(id)} gripRef={handleRef}>
        {announcements.items.length > 0 && (
          <AnnouncementsButton
            unread={announcements.unread}
            shown={announcements.shown}
            onToggle={announcements.toggle}
          />
        )}
        {id === 'notifications' && <NotificationRequestsButton />}
        {id === 'messages' && <NewMessageButton />}
        <XButton
          size="row"
          className="my-0.75 ml-0.5 pointer-coarse:after:-left-0.5"
          aria-label={t({ id: 'eunha.advanced_layout.close_column', defaultMessage: 'Close {title}' }, { title: paneTitle(id) })}
          title={
            canClose ? t({ id: 'eunha.advanced_layout.close_column', defaultMessage: 'Close {title}' }, { title: paneTitle(id) }) : t({ id: 'eunha.advanced_layout.the_last_column_cannot_be_closed', defaultMessage: 'The last column cannot be closed' })
          }
          disabled={!canClose}
          onClick={onClose}
        />
      </ColumnHeader>
      {announcements.shown && token && (
        <AnnouncementsPanel
          items={announcements.items}
          token={token}
          update={announcements.update}
        />
      )}
      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        <PaneBody id={id} token={token} />
      </div>
    </div>
  )
}

// A press on the bar has to move before it counts as picking the column up.
//
// Left alone, a mouse press on a handle starts a drag immediately, and that
// costs the title its click: press and release, and a drag has been and gone
// before the click can land. Touch keeps the press-and-hold the library uses
// by default, so that a finger dragging a timeline scrolls it rather than
// carrying the column off.
const sensors = [
  PointerSensor.configure({
    activationConstraints: (event) =>
      event.pointerType === 'touch'
        ? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })]
        : [new PointerActivationConstraints.Distance({ value: 5 })],
  }),
  KeyboardSensor,
]

export function AdvancedLayout() {
  const token = getToken()
  const { panes, available, update, frameRef } = useAdvancedFrame()

  // The last pane stays. Closing it would leave the layout with nothing in it
  // and no way back except the Add menu, which is a dead end rather than a
  // choice — and "advanced layout, showing nothing" is not a state worth being
  // able to reach.
  const canClose = panes.length > 1
  const remove = (id: PaneId) => {
    if (!canClose) return
    update(panes.filter((p) => p !== id))
  }
  const add = (id: PaneId) => update([...panes, id])

  // The row is one sortable list: the columns move aside as the pointer
  // passes and the order is committed when it is let go.
  return (
    <DragDropProvider
      sensors={sensors}
      onDragEnd={(event) => {
        // Commit the place the column was left in, not the one the drop
        // landed on. Released anywhere but over another column there is no
        // drop target at all — below the row, off the window — and the
        // columns have been moving aside the whole time, so what is on
        // screen is the answer to what was meant. Reading the target
        // instead leaves the row showing an order that was never stored.
        //
        // Escape is the one exception, and the library puts the row back
        // itself, so there is nothing to commit.
        if (event.canceled) return
        const { source } = event.operation
        if (!isSortable(source)) return
        update(arrayMove(panes, source.initialIndex, source.index))
      }}
    >
      <div ref={frameRef} className="advanced-frame">
        {panes.map((id, i) => (
          <Pane
            key={id}
            id={id}
            index={i}
            onClose={() => remove(id)}
            canClose={canClose}
            token={token}
          />
        ))}

        {available.length > 0 && (
          <div className="shrink-0 self-start pt-3">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button variant="outline" size="sm" />}
                aria-label={t({ id: 'eunha.advanced_layout.add_a_timeline', defaultMessage: 'Add a timeline' })}
              >
                <Plus /> {t({ id: 'lists.add_member', defaultMessage: 'Add' })}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {available.map((p) => (
                  <DropdownMenuItem key={p.id} onClick={() => add(p.id)}>
                    {p.title}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
    </DragDropProvider>
  )
}
