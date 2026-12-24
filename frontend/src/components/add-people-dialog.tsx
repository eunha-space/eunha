import { useState } from 'react'

import type { mastodon } from '../masto.ts'
import { findChatWith } from '../api.ts'
import { RecipientsField } from '@/components/recipients-field.tsx'
import { Button } from '@/components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx'
import { errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

/**
 * Chooses whom to add to the group chat with `members`. They are in it from
 * the next message on, which is what tells them, and other servers, that there
 * is a group: so nothing is sent from here. When the reader already has a chat
 * with everyone that would make, `onExisting` is told of it instead.
 */
export function AddPeopleDialog({
  token,
  members,
  open,
  onOpenChange,
  onAdd,
  onExisting,
}: {
  token: string
  members: string[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onAdd: (people: mastodon.v1.Account[]) => void
  onExisting: (chat: mastodon.v1.Conversation) => void
}) {
  const [people, setPeople] = useState<mastodon.v1.Account[]>([])
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const change = (next: boolean) => {
    if (!next) {
      setPeople([])
      setQuery('')
      setError(null)
    }
    onOpenChange(next)
  }

  const add = async () => {
    if (people.length === 0 || busy) return
    if (query.trim()) {
      setError(
        t(
          { id: 'eunha.add_people.unfinished', defaultMessage: 'Choose “{query}” from the list, or clear it.' },
          { query: query.trim() },
        ),
      )
      return
    }
    setBusy(true)
    setError(null)
    try {
      const chat = await findChatWith(token, [...members, ...people.map((a) => a.id)])
      if (chat?.lastStatus) onExisting(chat)
      else onAdd(people)
      change(false)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t({ id: 'eunha.add_people.title', defaultMessage: 'Add people' })}</DialogTitle>
          <DialogDescription>
            {t({
              id: 'eunha.add_people.description',
              defaultMessage: 'They join with your next message, and do not see earlier ones.',
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex rounded-lg border">
          <RecipientsField
            token={token}
            recipients={people}
            onRecipientsChange={setPeople}
            query={query}
            onQueryChange={setQuery}
            exclude={members}
            disabled={busy}
          />
        </div>
        {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => change(false)}>
            {t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}
          </Button>
          <Button disabled={people.length === 0 || busy} onClick={() => void add()}>
            {t({ id: 'eunha.add_people.add', defaultMessage: 'Add' })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
