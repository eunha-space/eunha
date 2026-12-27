import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CalendarClock, Hash, Palette, Search, Settings } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import { search } from '../api.ts'
import { getToken } from '../auth.ts'
import { getMeAccount } from '../me.ts'
import { useNav, type NavItem } from '@/components/top-bar.tsx'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command.tsx'
import { Spinner } from '@/components/ui/spinner.tsx'
import { localizeLinks } from '@/lib/content.ts'
import { shortcutKey } from '@/lib/shortcut-key.ts'
import { t } from '@/i18n.tsx'
import { Handle, NameAndHandle } from '@/components/handle.tsx'

// The Cmd K palette (Ctrl K off Apple's systems): one box that jumps to a
// page of the web client and, for a member, searches people, hashtags and
// posts as they type. Arrows move, Enter opens, Escape closes. The search is
// the search page's first three parts, on this server only; the first row
// hands the words to the search page, which also looks up handles and links
// on other servers. Search is a member's (`no-search-for-visitors`), so a
// visitor's palette only goes to pages.

// How many of each kind of result the palette lists.
const SHOWN = 5
// How long typing has to pause before the search runs.
const DEBOUNCE_MS = 200
// Command on Apple's systems, Control elsewhere: on a Mac, Control-K in a
// text field deletes to the end of the line.
const apple = /Mac|iPhone|iPad/.test(navigator.platform)

type Found = {
  accounts: mastodon.v1.Account[]
  hashtags: mastodon.v1.Tag[]
  statuses: mastodon.v1.Status[]
}

type Kind = 'accounts' | 'hashtags' | 'statuses'
const KINDS: Kind[] = ['accounts', 'hashtags', 'statuses']

function plainText(html: string) {
  return new DOMParser().parseFromString(html, 'text/html').body.textContent?.trim() ?? ''
}

// What a post says in one line: its content warning if it has one, so that
// the palette never shows what the author put behind it.
function summary(status: mastodon.v1.Status) {
  return status.spoilerText || plainText(localizeLinks(status.content, status.mentions))
}

const fold = (s: string) => s.toLocaleLowerCase()

// The pages the palette goes to: the rail's places, its feeds and the pages
// that manage them, those the account menu keeps (About, invites,
// administration), and the pages the G shortcuts reach that the rail does not
// list.
function usePages(token: string | null): NavItem[] {
  const account = getMeAccount()
  const nav = useNav(token, 0, 0, account, { count: null, hasAvailable: false })
  return useMemo(() => {
    const extra: NavItem[] = token
      ? [
          { to: '/scheduled', icon: CalendarClock, label: t({ id: 'eunha.scheduled.title', defaultMessage: 'Scheduled posts' }) },
          { to: '/settings', icon: Settings, label: t({ id: 'tabs_bar.settings', defaultMessage: 'Settings' }) },
          {
            to: '/settings/preferences/appearance',
            icon: Palette,
            label: t({ id: 'eunha.shortcuts.display', defaultMessage: 'Appearance settings' }),
          },
        ]
      : []
    const seen = new Set<string>()
    return [...nav.rows, ...nav.more, ...nav.manage, ...nav.server, ...extra].filter((item) => !seen.has(item.to) && !!seen.add(item.to))
  }, [nav, token])
}

function useSearch(query: string, token: string | null) {
  const [found, setFound] = useState<Partial<Found>>({})
  const [running, setRunning] = useState(0)

  useEffect(() => {
    setFound({})
    const q = query.trim()
    if (!token || !q) {
      setRunning(0)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      setRunning(KINDS.length)
      for (const type of KINDS) {
        search(q, token, { type, resolve: false })
          .then((r) => {
            if (!cancelled) setFound((all) => ({ ...all, [type]: r[type].slice(0, SHOWN) }))
          })
          .catch(() => !cancelled && setFound((all) => ({ ...all, [type]: [] })))
          .finally(() => !cancelled && setRunning((n) => n - 1))
      }
    }, DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, token])

  return { found, searching: running > 0 }
}

export function CommandPalette() {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (shortcutKey(event).toLowerCase() !== 'k' || !(apple ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey) return
      if (event.isComposing) return
      event.preventDefault()
      setOpen((now) => !now)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      title={t({ id: 'eunha.command_palette.title', defaultMessage: 'Search and go to' })}
      description={t({
        id: 'eunha.command_palette.description',
        defaultMessage: 'Search people, hashtags and posts, or go to a page.',
      })}
      // Near the top on a phone, so the on-screen keyboard leaves the
      // results in view.
      className="top-4 sm:top-1/4 sm:max-w-lg"
    >
      <PaletteBody open={open} onClose={() => setOpen(false)} />
    </CommandDialog>
  )
}

// Mounted for as long as the dialog is drawn, which is until it has faded out.
// Taken away as it closes, the box would leave the focus to the dialog itself,
// and one opened again meanwhile would not get it back: what is typed would go
// nowhere.
function PaletteBody({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate()
  const token = getToken()
  const [query, setQuery] = useState('')
  // Each opening starts from an empty box.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setQuery('')
  }
  const pages = usePages(token)
  const { found, searching } = useSearch(query, token)

  const q = query.trim()
  const shownPages = q ? pages.filter((page) => [page.label, page.alsoCalled ?? ''].some((name) => fold(name).includes(fold(q)))) : pages
  const accounts = found.accounts ?? []
  // Each kind waits for the ones listed above it, so that no rows appear
  // above others already on show.
  const hashtags = (found.accounts && found.hashtags) ?? []
  const statuses = (found.accounts && found.hashtags && found.statuses) ?? []

  // The first row stays selected as results come in, until the arrows pick
  // another. For a member who has typed something that is the row that
  // searches for it, so Enter does the same whatever has been found so far.
  const values = [
    ...(token && q ? ['search'] : []),
    ...shownPages.map((page) => `page:${page.to}`),
    ...accounts.map((account) => `account:${account.id}`),
    ...hashtags.map((tag) => `tag:${tag.name}`),
    ...statuses.map((status) => `status:${status.id}`),
  ]
  const valuesKey = values.join('\n')
  const [selected, setSelected] = useState('')
  const picked = useRef(false)
  useEffect(() => {
    picked.current = false
  }, [query, open])
  useEffect(() => {
    const now = valuesKey ? valuesKey.split('\n') : []
    setSelected((value) => (picked.current && now.includes(value) ? value : (now[0] ?? '')))
  }, [query, open, valuesKey])

  const go = (to: string) => {
    if (!open) return
    onClose()
    navigate(to)
  }

  return (
    // The pages are filtered here and the results by the server, so the
    // list shows what came back rather than cmdk's own match of it.
    <Command
      shouldFilter={false}
      loop
      value={selected}
      onValueChange={setSelected}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
          picked.current = true
        }
      }}
    >
      <CommandInput
        value={query}
        onValueChange={setQuery}
        placeholder={
          token
            ? t({ id: 'eunha.command_palette.placeholder', defaultMessage: 'Search or go to a page…' })
            : t({ id: 'eunha.command_palette.placeholder_pages', defaultMessage: 'Go to a page…' })
        }
      />
      <CommandList className="max-h-[min(24rem,60dvh)]">
        <CommandEmpty>
          {searching ? (
            <Spinner className="mx-auto" />
          ) : (
            t({ id: 'eunha.command_palette.nothing', defaultMessage: 'Nothing found.' })
          )}
        </CommandEmpty>

        {token && q && (
          <CommandGroup>
            <CommandItem value="search" onSelect={() => go(`/search?q=${encodeURIComponent(q)}`)}>
              <Search />
              <span className="truncate">
                {t({ id: 'eunha.command_palette.search_for', defaultMessage: 'Search for “{q}”' }, { q })}
              </span>
              {searching && <Spinner className="ml-auto" />}
            </CommandItem>
          </CommandGroup>
        )}

        {shownPages.length > 0 && (
          <CommandGroup heading={t({ id: 'eunha.command_palette.pages', defaultMessage: 'Pages' })}>
            {shownPages.map((page) => (
              <CommandItem key={page.to} value={`page:${page.to}`} onSelect={() => go(page.to)}>
                <page.icon />
                <span>{page.label}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {accounts.length > 0 && (
          <CommandGroup heading={t({ id: 'explore.suggested_follows', defaultMessage: 'People' })}>
            {accounts.map((account) => (
              <CommandItem
                key={account.id}
                value={`account:${account.id}`}
                onSelect={() => go(`/@${account.acct}`)}
              >
                <Avatar className="size-6">
                  <AvatarImage src={account.avatarStatic} alt="" />
                  <AvatarFallback>{(account.displayName || account.username).slice(0, 1).toUpperCase()}</AvatarFallback>
                </Avatar>
                <NameAndHandle account={account} />
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {hashtags.length > 0 && (
          <CommandGroup heading={t({ id: 'search_results.hashtags', defaultMessage: 'Hashtags' })}>
            {hashtags.map((tag) => (
              <CommandItem key={tag.name} value={`tag:${tag.name}`} onSelect={() => go(`/tags/${tag.name}`)}>
                <Hash />
                <span className="truncate">{tag.name}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {statuses.length > 0 && (
          <CommandGroup heading={t({ id: 'account.posts', defaultMessage: 'Posts' })}>
            {statuses.map((status) => (
              <CommandItem
                key={status.id}
                value={`status:${status.id}`}
                onSelect={() => go(`/@${status.account.acct}/${status.id}`)}
              >
                <Avatar className="size-6">
                  <AvatarImage src={status.account.avatarStatic} alt="" />
                  <AvatarFallback>{status.account.username.slice(0, 1).toUpperCase()}</AvatarFallback>
                </Avatar>
                {/* What the post says goes under a handle that leaves it no
                    room to be read beside. */}
                <span className="flex min-w-0 flex-1 flex-wrap gap-x-1.5">
                  <Handle acct={status.account.acct} className="text-muted-foreground max-w-full" />{' '}
                  <span className="min-w-0 flex-1 basis-32 truncate">{summary(status)}</span>
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  )
}
