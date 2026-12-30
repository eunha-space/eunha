import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'

import { getToken } from '../auth.ts'
import { getMeAccount } from '../me.ts'
import { useComposeModal } from '@/components/compose-modal.tsx'
import { useNewMessage } from '@/components/new-message.tsx'
import { Button } from '@/components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Kbd, KbdGroup } from '@/components/ui/kbd.tsx'
import { POST_SELECTOR, shortcutsOf, type PostShortcuts } from '@/lib/post-shortcuts.ts'
import { refreshPage } from '@/lib/refresh.ts'
import { scrollToPost } from '@/lib/scroll-to-post.ts'
import { shortcutKey } from '@/lib/shortcut-key.ts'
import { t } from '@/i18n.tsx'

// The web client's keyboard shortcuts, X's (the `web-keyboard-shortcuts`
// divergence): single keys pressed outside any text field, with G starting
// a two-key jump to another page. Nothing here runs while a dialog, menu or
// the composer is open, or with Command, Control or Alt held, so the
// browser's own shortcuts and those of whatever is open keep their keys.
// Keys are read by `shortcutKey`, so they work under a Hangul or other
// non-Latin input source too.

// The composer sends on Command-Enter on Apple's systems, Control-Enter
// elsewhere.
const apple = /Mac|iPhone|iPad/.test(navigator.platform)

// How long G waits for the key after it.
const CHORD_MS = 1500

const editable = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || !!el.closest('input, textarea, select, [contenteditable="true"]'))

const overlaid = () =>
  !!document.querySelector(
    ':is([role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]):not([data-closed]), .compose-backdrop',
  )

// The posts on screen in reading order, columns left to right. Not those of a
// timeline beside the page's own (`useBeside`).
function posts() {
  return Array.from(document.querySelectorAll<HTMLElement>(POST_SELECTOR)).filter(
    (el) => el.getClientRects().length > 0 && !el.closest('[inert]'),
  )
}

const selected = () =>
  document.activeElement instanceof HTMLElement
    ? document.activeElement.closest<HTMLElement>(POST_SELECTOR)
    : null

function select(el: HTMLElement) {
  el.focus({ preventScroll: true })
  scrollToPost(el)
}

// J and K: the next or previous post, or with none selected, the first one
// whose bottom is below the column's header.
function move(step: 1 | -1) {
  const list = posts()
  if (list.length === 0) return
  const now = selected()
  const at = now ? list.indexOf(now) : -1
  if (at < 0) {
    select(list.find((el) => el.getBoundingClientRect().bottom > 64) ?? list[0])
    return
  }
  select(list[Math.min(list.length - 1, Math.max(0, at + step))])
}

const POST_KEYS: Record<string, keyof PostShortcuts> = {
  l: 'like',
  r: 'reply',
  t: 'repost',
  s: 'share',
  b: 'bookmark',
  u: 'mute',
  x: 'block',
  o: 'media',
}

// G and then one of these.
const GO_TO: Record<string, (acct: string) => string> = {
  h: () => '/',
  e: () => '/explore',
  n: () => '/notifications',
  p: (acct) => `/@${acct}`,
  i: () => '/lists',
  m: () => '/messages',
  b: () => '/bookmarks',
  l: () => '/favourites',
  s: () => '/settings',
  t: () => '/scheduled',
  d: () => '/settings/preferences/appearance',
}

export function KeyboardShortcuts() {
  const navigate = useNavigate()
  const { openCompose, openDrafts } = useComposeModal()
  const openNewMessage = useNewMessage()
  const [help, setHelp] = useState(false)
  const [goToUser, setGoToUser] = useState(false)
  const chord = useRef(0)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
      if (editable(event.target) || overlaid()) return
      const key = shortcutKey(event)
      const member = !!getToken()
      const handled = (() => {
        if (chord.current && Date.now() - chord.current < CHORD_MS) {
          chord.current = 0
          if (!member) return false
          if (key === 'u') {
            setGoToUser(true)
            return true
          }
          if (key === 'f') {
            openDrafts()
            return true
          }
          const to = GO_TO[key]
          const acct = getMeAccount()?.acct
          if (!to || !acct) return false
          navigate(to(acct))
          return true
        }
        chord.current = 0
        switch (key) {
          case 'j': move(1); return true
          case 'k': move(-1); return true
          case '?': setHelp(true); return true
          case '.': refreshPage(); return true
          case 'g': chord.current = Date.now(); return true
          case 'Enter': {
            // Only the post itself: Enter on a button or link inside it is
            // that button's or link's.
            const post = selected()
            if (!post || document.activeElement !== post) return false
            shortcutsOf(post)?.open?.()
            return true
          }
        }
        if (member) {
          switch (key) {
            case 'n': openCompose(); return true
            case 'm': openNewMessage(); return true
            case 'i': navigate('/messages'); return true
            case '/': {
              const box = Array.from(document.querySelectorAll<HTMLInputElement>('.right-sidebar input[type="search"]'))
                .find((el) => el.getClientRects().length > 0)
              if (box) box.focus()
              else navigate('/search')
              return true
            }
          }
        }
        const action = POST_KEYS[key]
        const post = selected()
        if (!action || !post) return false
        shortcutsOf(post)?.[action]?.()
        return true
      })()
      if (handled) event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate, openCompose, openDrafts, openNewMessage])

  return (
    <>
      <ShortcutsHelp open={help} onOpenChange={setHelp} />
      <GoToUser
        open={goToUser}
        onOpenChange={setGoToUser}
        onGo={(acct) => {
          setGoToUser(false)
          navigate(`/@${acct}`)
        }}
      />
    </>
  )
}

function Keys({ keys }: { keys: string[] }) {
  return (
    <KbdGroup>
      {keys.map((key, i) => <Kbd key={i}>{key}</Kbd>)}
    </KbdGroup>
  )
}

function ShortcutsHelp({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const enter = t({ id: 'eunha.shortcuts.key_enter', defaultMessage: 'Enter' })
  const space = t({ id: 'eunha.shortcuts.key_space', defaultMessage: 'Space' })
  const mod = apple ? '⌘' : t({ id: 'eunha.shortcuts.key_ctrl', defaultMessage: 'Ctrl' })
  const groups: { title: string; rows: [string[], string][] }[] = [
    {
      title: t({ id: 'eunha.shortcuts.actions', defaultMessage: 'Actions' }),
      rows: [
        [['n'], t({ id: 'eunha.shortcuts.new_post', defaultMessage: 'New post' })],
        [[mod, enter], t({ id: 'eunha.shortcuts.send_post', defaultMessage: 'Send post' })],
        [['m'], t({ id: 'eunha.shortcuts.new_message', defaultMessage: 'New message' })],
        [[mod, 'k'], t({ id: 'eunha.shortcuts.command_palette', defaultMessage: 'Search and go to a page' })],
        [['/'], t({ id: 'eunha.shortcuts.search', defaultMessage: 'Search' })],
        [['.'], t({ id: 'eunha.shortcuts.load_new_posts', defaultMessage: 'Load new posts' })],
        [['?'], t({ id: 'eunha.shortcuts.show_shortcuts', defaultMessage: 'Show keyboard shortcuts' })],
      ],
    },
    {
      title: t({ id: 'eunha.shortcuts.navigation', defaultMessage: 'Navigation' }),
      rows: [
        [['j'], t({ id: 'eunha.shortcuts.next_post', defaultMessage: 'Next post' })],
        [['k'], t({ id: 'eunha.shortcuts.previous_post', defaultMessage: 'Previous post' })],
        [[space], t({ id: 'eunha.shortcuts.page_down', defaultMessage: 'Page down' })],
        [[enter], t({ id: 'eunha.shortcuts.open_post', defaultMessage: 'Open post' })],
        [['o'], t({ id: 'eunha.shortcuts.open_media', defaultMessage: 'Open media' })],
        [['i'], t({ id: 'eunha.shortcuts.messages', defaultMessage: 'Messages' })],
      ],
    },
    {
      title: t({ id: 'eunha.shortcuts.selected_post', defaultMessage: 'Selected post' }),
      rows: [
        [['l'], t({ id: 'eunha.shortcuts.like', defaultMessage: 'Like' })],
        [['r'], t({ id: 'eunha.shortcuts.reply', defaultMessage: 'Reply' })],
        [['t'], t({ id: 'eunha.shortcuts.repost', defaultMessage: 'Repost or quote' })],
        [['s'], t({ id: 'eunha.shortcuts.share', defaultMessage: 'Copy link' })],
        [['b'], t({ id: 'eunha.shortcuts.bookmark', defaultMessage: 'Bookmark' })],
        [['u'], t({ id: 'eunha.shortcuts.mute', defaultMessage: 'Mute the author' })],
        [['x'], t({ id: 'eunha.shortcuts.block', defaultMessage: 'Block the author' })],
      ],
    },
    {
      title: t({ id: 'eunha.shortcuts.go_to', defaultMessage: 'Go to' }),
      rows: [
        [['g', 'h'], t({ id: 'eunha.shortcuts.home', defaultMessage: 'Home' })],
        [['g', 'e'], t({ id: 'eunha.shortcuts.explore', defaultMessage: 'Explore' })],
        [['g', 'n'], t({ id: 'eunha.shortcuts.notifications', defaultMessage: 'Notifications' })],
        [['g', 'p'], t({ id: 'eunha.shortcuts.profile', defaultMessage: 'Profile' })],
        [['g', 'i'], t({ id: 'eunha.shortcuts.lists', defaultMessage: 'Lists' })],
        [['g', 'm'], t({ id: 'eunha.shortcuts.messages', defaultMessage: 'Messages' })],
        [['g', 'b'], t({ id: 'eunha.shortcuts.bookmarks', defaultMessage: 'Bookmarks' })],
        [['g', 'l'], t({ id: 'eunha.likes.title', defaultMessage: 'Likes' })],
        [['g', 'f'], t({ id: 'eunha.drafts.title', defaultMessage: 'Drafts' })],
        [['g', 't'], t({ id: 'eunha.shortcuts.scheduled', defaultMessage: 'Scheduled posts' })],
        [['g', 's'], t({ id: 'eunha.shortcuts.settings', defaultMessage: 'Settings' })],
        [['g', 'd'], t({ id: 'eunha.shortcuts.display', defaultMessage: 'Appearance settings' })],
        [['g', 'u'], t({ id: 'eunha.shortcuts.go_to_user', defaultMessage: 'Go to a user' })],
      ],
    },
  ]
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t({ id: 'eunha.shortcuts.title', defaultMessage: 'Keyboard shortcuts' })}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-6 sm:grid-cols-2">
          {groups.map((group) => (
            <section key={group.title} className="space-y-2">
              <h3 className="text-muted-foreground text-xs font-medium">{group.title}</h3>
              <dl className="space-y-1.5 text-sm">
                {group.rows.map(([keys, label]) => (
                  <div key={keys.join(' ')} className="flex items-center justify-between gap-3">
                    <dt>{label}</dt>
                    <dd><Keys keys={keys} /></dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}

// G then U, as on X: asks for a handle and opens that profile.
function GoToUser({
  open,
  onOpenChange,
  onGo,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onGo: (acct: string) => void
}) {
  const [handle, setHandle] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const acct = handle.trim().replace(/^@/, '')
    if (!acct) return
    setHandle('')
    onGo(acct)
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{t({ id: 'eunha.shortcuts.go_to_user', defaultMessage: 'Go to a user' })}</DialogTitle>
            <DialogDescription>
              {t({ id: 'eunha.shortcuts.go_to_user_hint', defaultMessage: 'Type a handle, such as @alice or @alice@example.com.' })}
            </DialogDescription>
          </DialogHeader>
          <Input
            value={handle}
            onChange={(event) => setHandle(event.target.value)}
            aria-label={t({ id: 'eunha.shortcuts.handle', defaultMessage: 'Handle' })}
            placeholder="@"
            autoFocus
          />
          <DialogFooter>
            <Button type="submit" disabled={!handle.trim().replace(/^@/, '')}>
              {t({ id: 'eunha.shortcuts.go', defaultMessage: 'Go' })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
