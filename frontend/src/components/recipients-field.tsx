import { useEffect, useState, type Ref } from 'react'
import { Combobox as ComboboxPrimitive } from '@base-ui/react'
import { X } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { searchAccounts } from '../api.ts'
import { DisplayName } from '@/components/emoji.tsx'
import { NameAndHandle } from '@/components/handle.tsx'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { Button } from '@/components/ui/button.tsx'
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from '@/components/ui/combobox.tsx'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { useKept } from '@/hooks/use-kept.ts'
import { handle } from '@/lib/handle.ts'
import { t } from '@/i18n.tsx'

// Keeps the first match highlighted, so that Enter chooses it. Plain `true`
// looks once, as the text changes, when the matches are yet to be fetched.
// Base UI has `'always'` in the root its Autocomplete and Combobox share, but
// types it for Autocomplete alone.
export const HIGHLIGHT_FIRST = 'always' as unknown as boolean

/** What is typed, less the `@` a handle may be written with. */
const searchFor = (query: string) => query.trim().replace(/^@/, '')

export function AccountAvatar({ account, className }: { account: mastodon.v1.Account; className: string }) {
  const avatar = useAnimatedImage(account.avatar, account.avatarStatic)
  return (
    <Avatar className={className} {...avatar.hover}>
      <AvatarImage src={avatar.src} alt="" />
      <AvatarFallback acct={account.acct} />
    </Avatar>
  )
}

/**
 * The people `query` finds, by name or handle, less those already in
 * `recipients`, as the composer's To field and the new message window list
 * them. `q` is what is searched for, `''` for nothing.
 */
export function useRecipientSearch(token: string, query: string, recipients: mastodon.v1.Account[]) {
  const [found, setFound] = useState<{ q: string; accounts: mastodon.v1.Account[] }>({ q: '', accounts: [] })
  const q = searchFor(query)

  useEffect(() => {
    if (!q) return
    let active = true
    const timer = window.setTimeout(async () => {
      let accounts = await searchAccounts(q, token).catch(() => [])
      // A whole handle nobody here knows yet is asked for on its own server.
      if (active && accounts.length === 0 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(q)) {
        accounts = await searchAccounts(q, token, 6, true).catch(() => [])
      }
      if (active) setFound({ q, accounts })
    }, 150)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [q, token])

  const searching = found.q !== q
  // Until the answer for what is typed now arrives, the last one stays, less
  // whoever no longer matches: Enter must not choose somebody else.
  const typed = q.toLowerCase()
  const suggestions = found.accounts.filter(
    (a) =>
      !recipients.some((r) => r.id === a.id) &&
      (!searching || a.acct.toLowerCase().includes(typed) || a.displayName.toLowerCase().includes(typed)),
  )

  return { q, searching, suggestions }
}

/**
 * The people chosen, each with a button that takes them out again. They have a
 * line around them, as they are drawn on more than one ground: the new message
 * window is of their own colour, where without it only the gaps they make
 * would show.
 */
export function RecipientChips({ recipients }: { recipients: mastodon.v1.Account[] }) {
  return (
    <>
      {recipients.map((a) => (
        <ComboboxChip
          key={a.id}
          showRemove={false}
          title={handle(a.acct)}
          className="border-input bg-background h-6 max-w-full border pr-0"
        >
          <AccountAvatar account={a} className="size-4 shrink-0 rounded-sm" />
          <DisplayName account={a} className="truncate" />
          <ComboboxPrimitive.ChipRemove
            render={<Button variant="ghost" size="icon-xs" />}
            aria-label={t(
              { id: 'eunha.recipients.remove', defaultMessage: 'Remove {name}' },
              { name: a.displayName || a.username },
            )}
          >
            <X />
          </ComboboxPrimitive.ChipRemove>
        </ComboboxChip>
      ))}
    </>
  )
}

/**
 * Whom a new message goes to: people found by name or handle, each kept as a
 * chip. `query` is what is typed and not yet chosen, which the composer holds
 * so that it does not send a message without someone the writer meant to add.
 */
export function RecipientsField({
  token,
  recipients,
  onRecipientsChange,
  query,
  onQueryChange,
  inputRef,
  disabled,
}: {
  token: string
  recipients: mastodon.v1.Account[]
  onRecipientsChange: (accounts: mastodon.v1.Account[]) => void
  query: string
  onQueryChange: (query: string) => void
  inputRef?: Ref<HTMLInputElement>
  disabled?: boolean
}) {
  const anchor = useComboboxAnchor()
  const [open, setOpen] = useState(false)
  const { q, ...found } = useRecipientSearch(token, query, recipients)
  const shown = open && !!q
  // As the list slides out it still has who was in it, not a new search.
  const { searching, suggestions } = useKept(found, shown)

  return (
    <Combobox
      multiple
      autoHighlight={HIGHLIGHT_FIRST}
      filter={null}
      items={suggestions}
      itemToStringLabel={(a: mastodon.v1.Account) => a.acct}
      isItemEqualToValue={(a: mastodon.v1.Account, b: mastodon.v1.Account) => a.id === b.id}
      value={recipients}
      onValueChange={(next, details) => {
        // Escape with the list closed would clear everyone chosen. Here it is
        // for the window, which asks before it loses anything.
        if (details.reason === 'escape-key') {
          details.allowPropagation()
          return
        }
        onRecipientsChange(next)
        onQueryChange('')
      }}
      inputValue={query}
      onInputValueChange={(next, details) => {
        // The rest, such as the list closing, would drop what was typed.
        if (details.reason === 'input-change') onQueryChange(next)
        else if (details.reason === 'escape-key') details.allowPropagation()
      }}
      open={shown}
      onOpenChange={setOpen}
      disabled={disabled}
    >
      <ComboboxChips
        ref={anchor}
        className="min-w-0 flex-1 border-0 px-1 focus-within:ring-0 dark:bg-transparent"
      >
        <RecipientChips recipients={recipients} />
        <ComboboxChipsInput
          ref={inputRef}
          aria-label={t({ id: 'eunha.recipients.label', defaultMessage: 'Recipients' })}
          placeholder={
            recipients.length === 0
              ? t({ id: 'eunha.recipients.placeholder', defaultMessage: 'Name or @handle' })
              : undefined
          }
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="placeholder:text-muted-foreground h-6 bg-transparent"
        />
      </ComboboxChips>
      <ComboboxContent anchor={anchor} inert={!shown} className="suggestions-popup">
        <ComboboxEmpty>
          {searching
            ? t({ id: 'eunha.recipients.searching', defaultMessage: 'Searching…' })
            : t({ id: 'eunha.recipients.no_one_found', defaultMessage: 'No one found' })}
        </ComboboxEmpty>
        <ComboboxList>
          {(a: mastodon.v1.Account) => (
            <ComboboxItem key={a.id} value={a}>
              <AccountAvatar account={a} className="size-6 shrink-0 rounded" />
              <NameAndHandle account={a} handleClassName="text-xs" />
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}
