import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, Pencil } from 'lucide-react'
import { toast } from 'sonner'

import { CHAT_NAME_LENGTH, getChatName, setChatName, type ChatName } from '../api.ts'
import { Button } from '@/components/ui/button.tsx'
import { XButton } from '@/components/ui/x-button.tsx'
import { Checkbox } from '@/components/ui/checkbox.tsx'
import { Input } from '@/components/ui/input.tsx'
import { useChatChanges } from '@/lib/chat-changes.ts'
import { chatKey } from '@/components/message-bubble.tsx'
import { chatNames } from '@/lib/open-chats.ts'
import { errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

/**
 * The heading of a chat with `people`, the ids of everyone else in it as
 * `audienceKey` has them, or `null` while that is not known. A group with a
 * name is headed by it, over `names`, who is in it. The reader can change it, in
 * the heading itself, which `action` starts: for everyone, with the message that
 * `renameForEveryone` sends, or for themself. A chat with no message in it yet
 * has no `renameForEveryone`, and its first gives everyone the name.
 */
export function useChatHeading(
  token: string | null,
  people: string | null,
  names: ReactNode,
  renameForEveryone?: (name: string) => Promise<void>,
) {
  const group = token && people?.includes(',') ? people : null
  const [held, setHeld] = useState<({ people: string } & ChatName) | null>(null)
  const known = held && held.people === group ? held : null
  const name = known ? known.name : group ? (chatNames.get(group) ?? null) : null
  // The chat being renamed, so that going to another ends it.
  const [renaming, setRenaming] = useState<string | null>(null)
  const [changes, setChanges] = useState(0)

  const now = useRef(people)
  now.current = people
  const hold = (people: string, given: ChatName) => {
    chatNames.set(people, given.name)
    if (now.current === people) setHeld({ people, ...given })
  }

  // One given meanwhile is newer than the answer to an older question.
  const turn = useRef(0)
  useEffect(() => {
    if (!group || !token) return
    const asked = ++turn.current
    getChatName(token, group.split(','))
      .then((given) => {
        if (asked === turn.current) hold(group, given)
      })
      .catch(() => {})
  }, [group, token, changes])
  useChatChanges((conversation) => {
    if (!group) return
    if (conversation && chatKey(conversation.accountIds) !== people) return
    setChanges((n) => n + 1)
  })

  if (token && group && renaming === group) {
    return {
      title: (
        <NameField
          name={name ?? ''}
          own={known?.own ?? false}
          shareable={!!renameForEveryone}
          onCancel={() => setRenaming(null)}
          onSave={async (next, own) => {
            const saved =
              renameForEveryone && !own
                ? await renameForEveryone(next).then(() => ({ name: next, own }))
                : await setChatName(token, group.split(','), next)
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
  own,
  shareable,
  onSave,
  onCancel,
}: {
  name: string
  /** Whether only the reader sees the name it has now. */
  own: boolean
  /** Whether there is a choice of who will see the new one. */
  shareable: boolean
  onSave: (name: string, own: boolean) => Promise<void>
  onCancel: () => void
}) {
  const [text, setText] = useState(name)
  const [onlyMe, setOnlyMe] = useState(own)
  const [busy, setBusy] = useState(false)
  const hintId = useId()
  const next = text.trim().replace(/\s+/g, ' ')
  // Emptied, the reader's own name is taken off. One for everyone is a name.
  const savable = !busy && !(shareable && !onlyMe && !next)
  const save = async () => {
    if (!savable) return
    if (next === name && onlyMe === own) {
      onCancel()
      return
    }
    setBusy(true)
    try {
      await onSave(next, onlyMe)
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
  // The heading it is in keeps to one line, which would cut the hint off.
  return (
    <span className="block p-1 whitespace-normal">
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
      <Button size="icon-sm" disabled={!savable} aria-label={saveLabel} title={saveLabel} onClick={() => void save()}>
        <Check />
      </Button>
      <XButton
        size="row"
        className="ml-0.5 pointer-coarse:after:-left-0.5"
        disabled={busy}
        aria-label={cancelLabel}
        title={cancelLabel}
        onClick={onCancel}
      />
    </span>
    {shareable && (
      <label className="mt-2 flex items-center gap-2 text-sm font-normal">
        <Checkbox checked={onlyMe} disabled={busy} onCheckedChange={(v) => setOnlyMe(v === true)} />
        {t({ id: 'eunha.chat_name.only_me', defaultMessage: 'Rename only for me' })}
      </label>
    )}
    <span id={hintId} className="text-muted-foreground mt-1 block text-xs font-normal break-keep wrap-anywhere">
      {!shareable
        ? t({ id: 'eunha.chat_name.everyone', defaultMessage: 'Everyone in the group will see this name.' })
        : onlyMe
          ? t({ id: 'eunha.chat_name.only_you', defaultMessage: 'Only you see this name.' })
          : t({
              id: 'eunha.chat_name.everyone_told',
              defaultMessage: 'Everyone will see this name, and a message that you changed it.',
            })}
    </span>
    </span>
  )
}
