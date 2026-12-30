import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, Pencil, X } from 'lucide-react'
import { toast } from 'sonner'

import { CHAT_NAME_LENGTH, getChatName, setChatName } from '../api.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { useChatChanges } from '@/lib/chat-changes.ts'
import { chatNames } from '@/lib/open-chats.ts'
import { errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

/**
 * The heading of a chat with `people`, the ids of everyone else in it as
 * `audienceKey` has them, or `null` while that is not known. A group with a
 * name is headed by it, over `names`, who is in it. The reader can change it, in
 * the heading itself, which `action` starts: for themself once the chat has
 * `started`, and before that for everyone its first message goes to.
 */
export function useChatHeading(token: string | null, people: string | null, names: ReactNode, started: boolean) {
  const group = token && people?.includes(',') ? people : null
  const [held, setHeld] = useState<{ people: string; name: string | null } | null>(null)
  const name = !group ? null : held?.people === group ? held.name : (chatNames.get(group) ?? null)
  // The chat being renamed, so that going to another ends it.
  const [renaming, setRenaming] = useState<string | null>(null)
  const [changes, setChanges] = useState(0)

  const now = useRef(people)
  now.current = people
  const hold = (people: string, name: string | null) => {
    chatNames.set(people, name)
    if (now.current === people) setHeld({ people, name })
  }

  // One given meanwhile is newer than the answer to an older question.
  const turn = useRef(0)
  useEffect(() => {
    if (!group || !token) return
    const asked = ++turn.current
    getChatName(token, group.split(','))
      .then((name) => {
        if (asked === turn.current) hold(group, name)
      })
      .catch(() => {})
  }, [group, token, changes])
  useChatChanges((conversation) => {
    if (!group) return
    if (conversation && conversation.accounts.map((a) => a.id).sort().join(',') !== people) return
    setChanges((n) => n + 1)
  })

  if (token && group && renaming === group) {
    return {
      title: (
        <NameField
          name={name ?? ''}
          hint={
            started
              ? t({ id: 'eunha.chat_name.only_you', defaultMessage: 'Only you see this name.' })
              : t({ id: 'eunha.chat_name.everyone', defaultMessage: 'Everyone in the group will see this name.' })
          }
          onCancel={() => setRenaming(null)}
          onSave={async (next) => {
            const saved = await setChatName(token, group.split(','), next)
            turn.current++
            hold(group, saved)
            setRenaming(null)
          }}
        />
      ),
      action: null,
    }
  }

  const label = name
    ? t({ id: 'eunha.chat_name.rename', defaultMessage: 'Rename group' })
    : t({ id: 'eunha.chat_name.name', defaultMessage: 'Name group' })
  return {
    title: name ? (
      <>
        <span className="block truncate">{name}</span>
        <span className="text-muted-foreground block truncate text-xs font-normal">{names}</span>
      </>
    ) : (
      names
    ),
    action: group ? (
      <Button variant="ghost" size="icon-sm" aria-label={label} title={label} onClick={() => setRenaming(group)}>
        <Pencil />
      </Button>
    ) : null,
  }
}

function NameField({
  name,
  hint,
  onSave,
  onCancel,
}: {
  name: string
  /** Who will see the name. */
  hint: string
  onSave: (name: string) => Promise<void>
  onCancel: () => void
}) {
  const [text, setText] = useState(name)
  const [busy, setBusy] = useState(false)
  const hintId = useId()
  const save = async () => {
    if (busy) return
    if (text.trim() === name) {
      onCancel()
      return
    }
    setBusy(true)
    try {
      await onSave(text.trim())
    } catch (e) {
      toast.error(errorMessage(e))
      setBusy(false)
    }
  }
  const onKeyDown = (e: KeyboardEvent) => {
    // Enter that ends an input method's composition is not a save.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      void save()
    } else if (e.key === 'Escape') {
      e.stopPropagation()
      onCancel()
    }
  }
  const saveLabel = t({ id: 'eunha.chat_name.save', defaultMessage: 'Save name' })
  const cancelLabel = t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })
  return (
    <span className="block p-1">
    <span className="flex items-center gap-1">
      <Input
        autoFocus
        value={text}
        maxLength={CHAT_NAME_LENGTH}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        aria-label={t({ id: 'eunha.new_message.group_name', defaultMessage: 'Group name' })}
        placeholder={t({ id: 'eunha.new_message.group_name', defaultMessage: 'Group name' })}
        aria-describedby={hintId}
        className="min-w-0 flex-1 font-normal"
      />
      <Button size="icon-sm" disabled={busy} aria-label={saveLabel} title={saveLabel} onClick={() => void save()}>
        <Check />
      </Button>
      <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={cancelLabel} title={cancelLabel} onClick={onCancel}>
        <X />
      </Button>
    </span>
    <span id={hintId} className="text-muted-foreground mt-1 block text-xs font-normal">{hint}</span>
    </span>
  )
}
