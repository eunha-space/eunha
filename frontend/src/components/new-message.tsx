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

/** Opens the new message window, with `people` already chosen if given. */
export const useNewMessage = () => useContext(NewMessageContext)

/** Whether that window is open. */
export const useNewMessageOpen = () => useContext(NewMessageOpenContext)

/**
 * The window a new message starts from. It only asks whom the message is to:
 * the chat with them opens next, the one the reader already has or an empty
 * one, and the message is written there.
 */
export function NewMessageProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [people, setPeople] = useState<mastodon.v1.Account[]>([])
  const openNewMessage = useCallback((people: mastodon.v1.Account[] = []) => {
    setPeople(people)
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
            <PeoplePicker token={token} initial={people} inputRef={inputRef} onDone={close} />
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
  const [chosen, setChosen] = useState(initial)
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState(false)
  const [groupName, setGroupName] = useState('')
  const [busy, setBusy] = useState(false)
  const [unfinished, setUnfinished] = useState(false)
  const { q, searching, suggestions } = useRecipientSearch(token, query, chosen)
  const likely = useLikelyPeople(token)
  // What of the window is above an iPhone's keyboard, which Next stays over.
  const form = useRef<HTMLFormElement>(null)
  const fillsScreen = useIsMobile()
  useStillPage(fillsScreen)
  useSeen(form, fillsScreen)
  const people = q ? suggestions : (likely ?? []).filter((a) => !chosen.some((c) => c.id === a.id))

  const offersGroup = !group && !q

  // A group is two people or more, besides the reader.
  const ready = chosen.length > (group ? 1 : 0)

  const next = async (event: FormEvent) => {
    event.preventDefault()
    if (!ready || busy) return
    // Someone typed and not chosen is not left out without a word.
    if (q) {
      setUnfinished(true)
      inputRef.current?.focus()
      return
    }
    if (group && groupName.trim()) {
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
    // In place of this window's entry in the history, so that Back from the
    // chat goes to the page the window was opened on.
    navigate(chatPath(chosen), { replace: isOverlayEntry(), state: { accounts: chosen } })
    onDone()
  }

  return (
    <form
      ref={form}
      onSubmit={(event) => void next(event)}
      className="new-message flex flex-none flex-col gap-4 px-4 md:py-4"
    >
      <DialogHeader>
        <DialogTitle className="flex items-center gap-1">
          {group && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="-my-2 -ml-2"
              aria-label={t({ id: 'column_back_button.label', defaultMessage: 'Back' })}
              onClick={() => setGroup(false)}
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
        // for Next, unless the arrows picked somebody.
        autoHighlight={q ? HIGHLIGHT_FIRST : false}
        filter={null}
        items={people}
        itemToStringLabel={(a: mastodon.v1.Account) => a.acct}
        isItemEqualToValue={(a: mastodon.v1.Account, b: mastodon.v1.Account) => a.id === b.id}
        value={chosen}
        onValueChange={(accounts, details) => {
          // Escape closes the window, rather than clear whom was chosen.
          if (details.reason === 'escape-key') {
            details.allowPropagation()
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
          <RecipientChips recipients={chosen} />
          <ComboboxChipsInput
            ref={inputRef}
            autoFocus
            aria-label={t({ id: 'eunha.recipients.label', defaultMessage: 'Recipients' })}
            placeholder={
              chosen.length === 0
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
        <div className="-mx-2 min-h-0 flex-1 overflow-y-auto overscroll-contain md:h-80 md:flex-none">
          {/* A row like those of the people under it, and it scrolls with
              them. */}
          {offersGroup && (
            <Button
              type="button"
              variant="ghost"
              className="hover:bg-accent mx-1 mt-1 flex h-auto w-[calc(100%-0.5rem)] justify-start gap-3 rounded-md border-0 py-2 pr-8 pl-1.5"
              onClick={() => {
                setGroup(true)
                inputRef.current?.focus()
              }}
            >
              <span className="bg-muted flex size-9 shrink-0 items-center justify-center rounded-md">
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
          <ComboboxList className={cn('max-h-none overflow-visible', offersGroup && 'pt-0')}>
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
      <DialogFooter className="shrink-0 max-md:rounded-none max-md:pb-[calc(1rem+env(safe-area-inset-bottom))] max-md:in-data-keyboard:pb-4">
        <Button type="submit" disabled={!ready || busy}>
          {group
            ? t({ id: 'eunha.new_message.create', defaultMessage: 'Create' })
            : t({ id: 'lightbox.next', defaultMessage: 'Next' })}
        </Button>
      </DialogFooter>
    </form>
  )
}
