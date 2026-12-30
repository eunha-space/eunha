import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, UsersRound, X } from 'lucide-react'
import { toast } from 'sonner'

import type { mastodon } from '../masto.ts'
import { CHAT_NAME_LENGTH, getChats, getFollowing, setChatName } from '../api.ts'
import { getActiveAccountId, getToken } from '../auth.ts'
import { NameAndHandle } from '@/components/handle.tsx'
import { AccountAvatar, HIGHLIGHT_FIRST, RecipientChips, useRecipientSearch } from '@/components/recipients-field.tsx'
import { Button } from '@/components/ui/button.tsx'
import {
  Combobox,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
} from '@/components/ui/combobox.tsx'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx'
import { Input } from '@/components/ui/input.tsx'
import { isOverlayEntry, useBackDismiss } from '@/hooks/use-back-dismiss.ts'
import { useIsMobile } from '@/hooks/use-mobile.ts'
import { useSeen, useStillPage } from '@/hooks/use-still-page.ts'
import { chatNames, chatPath } from '@/lib/open-chats.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

const NewMessageContext = createContext<(people?: mastodon.v1.Account[]) => void>(() => {})
const NewMessageOpenContext = createContext(false)

/** Opens the new message window, or, given `people`, its Create group with them
 *  chosen, for the reader to add others. */
export const useNewMessage = () => useContext(NewMessageContext)

/** Whether that window is open. */
export const useNewMessageOpen = () => useContext(NewMessageOpenContext)

/**
 * The window a new message starts from. It only asks whom the message is to:
 * choosing somebody opens the chat with them, the one the reader already has or
 * an empty one, and the message is written there. Several people are chosen in
 * its Create group alone.
 */
export function NewMessageProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  // Each opening starts over, though the one before may still be fading out.
  const [opening, setOpening] = useState<{ n: number; people: mastodon.v1.Account[] }>({ n: 0, people: [] })
  const openNewMessage = useCallback((people: mastodon.v1.Account[] = []) => {
    setOpening(({ n }) => ({ n: n + 1, people }))
    setOpen(true)
  }, [])
  const close = useCallback(() => setOpen(false), [])
  useBackDismiss(open, close)
  const inputRef = useRef<HTMLInputElement>(null)
  const token = getToken()

  return (
    <NewMessageContext.Provider value={openNewMessage}>
      <NewMessageOpenContext.Provider value={open}>{children}</NewMessageOpenContext.Provider>
      {token && (
        <Dialog open={open} onOpenChange={setOpen}>
          {/* On a phone it fills the screen, coming up from the foot, as the
              New post window does there; from `md` it is a card. */}
          <DialogContent
            initialFocus={inputRef}
            showCloseButton={false}
            className="max-md:covers-page inset-0 flex max-w-none translate-x-0 translate-y-0 flex-col rounded-none bg-background p-0 ring-0 sm:max-w-none max-md:data-open:zoom-in-100 max-md:data-open:slide-in-from-bottom-4 max-md:data-closed:zoom-out-100 max-md:data-closed:slide-out-to-bottom-2 md:inset-auto md:top-1/2 md:left-1/2 md:max-w-md md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-xl md:bg-popover md:ring-1"
          >
            <PeoplePicker key={opening.n} token={token} initial={opening.people} inputRef={inputRef} onDone={close} />
            <DialogClose
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="absolute top-2 right-2 max-md:top-[calc(env(safe-area-inset-top)+0.5rem)]"
                  aria-label={t({ id: 'lightbox.close', defaultMessage: 'Close' })}
                />
              }
            >
              <X />
            </DialogClose>
          </DialogContent>
        </Dialog>
      )}
    </NewMessageContext.Provider>
  )
}

// The same list each time: another one would take the list's highlight away.
const NOBODY: mastodon.v1.Account[] = []

/** Whom the reader is likely to write to: those they have chats with, the
 *  latest first, and then those they follow. `null` until known. */
function useLikelyPeople(token: string) {
  const [people, setPeople] = useState<mastodon.v1.Account[] | null>(null)
  useEffect(() => {
    let active = true
    const me = getActiveAccountId()
    const find = async () => {
      const [chats, following] = await Promise.all([
        getChats(token).next().catch(() => null),
        me ? getFollowing(me, token).values().next().catch(() => null) : null,
      ])
      const inChats: mastodon.v1.Conversation[] = chats?.value ?? []
      const followed: mastodon.v1.Account[] = following?.value ?? []
      const each = new Map([...inChats.flatMap((c) => c.accounts), ...followed].map((a) => [a.id, a]))
      if (active) setPeople([...each.values()].filter((a) => a.id !== me))
    }
    void find()
    return () => {
      active = false
    }
  }, [token])
  return people
}

function PeoplePicker({
  token,
  initial,
  inputRef,
  onDone,
}: {
  token: string
  initial: mastodon.v1.Account[]
  inputRef: RefObject<HTMLInputElement | null>
  onDone: () => void
}) {
  const navigate = useNavigate()
  // Those chosen for a group. Going back to choosing one person keeps them, for
  // coming in again.
  const [chosen, setChosen] = useState(initial)
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState(initial.length > 0)
  const picked = group ? chosen : NOBODY
  const [groupName, setGroupName] = useState('')
  const [busy, setBusy] = useState(false)
  const [unfinished, setUnfinished] = useState(false)
  const { q, searching, suggestions } = useRecipientSearch(token, query, picked)
  const likely = useLikelyPeople(token)
  // What of the window is above an iPhone's keyboard, which Create stays over.
  const form = useRef<HTMLFormElement>(null)
  const fillsScreen = useIsMobile()
  useStillPage(fillsScreen)
  useSeen(form, fillsScreen)
  const people = q ? suggestions : (likely ?? []).filter((a) => !picked.some((c) => c.id === a.id))

  const offersGroup = !group && !q

  // A group is two people or more, besides the reader.
  const ready = chosen.length > 1

  // The window takes a moment to go, and a second tap in it opens nothing more.
  const chatOpened = useRef(false)
  const openChat = (accounts: mastodon.v1.Account[]) => {
    if (chatOpened.current) return
    chatOpened.current = true
    // In place of this window's entry in the history, so that Back from the
    // chat goes to the page the window was opened on.
    navigate(chatPath(accounts), { replace: isOverlayEntry(), state: { accounts } })
    onDone()
  }

  const switchTo = (group: boolean) => {
    setGroup(group)
    setUnfinished(false)
    inputRef.current?.focus()
  }

  const create = async (event: FormEvent) => {
    event.preventDefault()
    // One person is chosen from the list, which Enter does by itself.
    if (!group || !ready || busy) return
    // Someone typed and not chosen is not left out without a word.
    if (q) {
      setUnfinished(true)
      inputRef.current?.focus()
      return
    }
    if (groupName.trim()) {
      setBusy(true)
      const ids = chosen.map((a) => a.id)
      try {
        chatNames.set([...ids].sort().join(','), (await setChatName(token, ids, groupName.trim())).name)
      } catch (e) {
        toast.error(errorMessage(e))
        setBusy(false)
        return
      }
      // Closed meanwhile: the reader is not taken anywhere.
      if (!inputRef.current) return
    }
    openChat(chosen)
  }

  return (
    <form
      ref={form}
      onSubmit={(event) => void create(event)}
      className="new-message flex flex-none flex-col gap-4 px-4 md:py-4"
    >
      <DialogHeader>
        <DialogTitle className="flex items-center gap-1">
          {/* Opened to add people to those of a chat, there is no choosing one
              to go back to. */}
          {group && initial.length === 0 && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="-my-2 -ml-2"
              aria-label={t({ id: 'column_back_button.label', defaultMessage: 'Back' })}
              disabled={busy}
              onClick={() => switchTo(false)}
            >
              <ArrowLeft />
            </Button>
          )}
          {group
            ? t({ id: 'eunha.new_message.create_group', defaultMessage: 'Create group' })
            : t({ id: 'compose_form.message.title.new', defaultMessage: 'New message' })}
        </DialogTitle>
        <DialogDescription>
          {group
            ? t({ id: 'eunha.new_message.group_description', defaultMessage: 'Choose two or more people.' })
            : t({ id: 'eunha.new_message.description', defaultMessage: 'Choose whom to write to.' })}
        </DialogDescription>
      </DialogHeader>
      <Combobox
        multiple
        inline
        open
        // Enter chooses the first match of a search. With nothing typed it is
        // for Create, unless the arrows picked somebody.
        autoHighlight={q ? HIGHLIGHT_FIRST : false}
        filter={null}
        items={people}
        itemToStringLabel={(a: mastodon.v1.Account) => a.acct}
        isItemEqualToValue={(a: mastodon.v1.Account, b: mastodon.v1.Account) => a.id === b.id}
        value={picked}
        onValueChange={(accounts, details) => {
          // Escape closes the window, rather than clear whom was chosen.
          if (details.reason === 'escape-key') {
            details.allowPropagation()
            return
          }
          if (!group) {
            openChat(accounts)
            return
          }
          setChosen(accounts)
          setQuery('')
          setUnfinished(false)
        }}
        inputValue={query}
        onInputValueChange={(value, details) => {
          if (details.reason === 'input-change') {
            setQuery(value)
            setUnfinished(false)
          } else if (details.reason === 'escape-key') {
            details.allowPropagation()
          }
        }}
      >
        <ComboboxChips className="max-h-28 min-w-0 shrink-0 overflow-y-auto">
          <RecipientChips recipients={picked} />
          <ComboboxChipsInput
            ref={inputRef}
            autoFocus
            aria-label={t({ id: 'eunha.recipients.label', defaultMessage: 'Recipients' })}
            placeholder={
              picked.length === 0
                ? t({ id: 'eunha.recipients.placeholder', defaultMessage: 'Name or @handle' })
                : undefined
            }
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="placeholder:text-muted-foreground h-6 bg-transparent"
          />
        </ComboboxChips>
        {unfinished && (
          <p role="alert" className="text-destructive text-sm">
            {t(
              { id: 'eunha.new_message.unfinished', defaultMessage: 'Choose “{query}” from the list, or clear it, to go on.' },
              { query: query.trim() },
            )}
          </p>
        )}
        {group && (
          <Input
            value={groupName}
            maxLength={CHAT_NAME_LENGTH}
            onChange={(event) => setGroupName(event.target.value)}
            aria-label={t({ id: 'eunha.new_message.group_name', defaultMessage: 'Group name' })}
            placeholder={t({ id: 'eunha.new_message.group_name_optional', defaultMessage: 'Group name (optional)' })}
          />
        )}
        {/* Without the group's name and Create, it takes their room: on a
            phone down to the foot, clear of the home indicator at its end. */}
        <div
          className={cn(
            '-mx-2 min-h-0 flex-1 overflow-y-auto overscroll-contain md:flex-none',
            group
              ? 'md:h-80'
              : 'max-md:-mb-4 max-md:pb-[calc(1rem+env(safe-area-inset-bottom))] max-md:in-data-keyboard:pb-4 md:h-108',
          )}
        >
          {/* A row like those of the people under it, and it scrolls with
              them. */}
          {offersGroup && (
            <Button
              type="button"
              variant="ghost"
              className="hover:bg-accent mx-1 mt-1 flex h-auto w-[calc(100%-0.5rem)] justify-start gap-3 rounded-md border-0 py-2 pr-8 pl-1.5"
              onClick={() => switchTo(true)}
            >
              <span className="bg-accent flex size-9 shrink-0 items-center justify-center rounded-md">
                <UsersRound className="size-5" />
              </span>
              {t({ id: 'eunha.new_message.create_group', defaultMessage: 'Create group' })}
            </Button>
          )}
          <ComboboxEmpty className="flex px-2 empty:hidden">
            {q
              ? searching
                ? t({ id: 'eunha.recipients.searching', defaultMessage: 'Searching…' })
                : t({ id: 'eunha.recipients.no_one_found', defaultMessage: 'No one found' })
              : null}
          </ComboboxEmpty>
          <ComboboxList aria-multiselectable={group} className={cn('max-h-none overflow-visible', offersGroup && 'pt-0')}>
            {(a: mastodon.v1.Account) => (
              <ComboboxItem key={a.id} value={a} className="gap-3 py-2">
                <AccountAvatar account={a} className="size-9 shrink-0 rounded-md" />
                <NameAndHandle account={a} handleClassName="text-xs" />
              </ComboboxItem>
            )}
          </ComboboxList>
        </div>
      </Combobox>
      {/* Clear of a phone's home indicator, which the keyboard covers. */}
      {group && (
        <DialogFooter className="shrink-0 max-md:rounded-none max-md:pb-[calc(1rem+env(safe-area-inset-bottom))] max-md:in-data-keyboard:pb-4">
          <Button type="submit" disabled={!ready || busy}>
            {t({ id: 'eunha.new_message.create', defaultMessage: 'Create' })}
          </Button>
        </DialogFooter>
      )}
    </form>
  )
}
