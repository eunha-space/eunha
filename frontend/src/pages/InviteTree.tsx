import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { ChevronDown, ChevronRight, UserRound } from 'lucide-react'

import { getInviteTree, nestInviteTree, type InviteNode, type InviteTree } from '../eunha-api.ts'
import { getInvitePermissions } from '../api.ts'
import { getSavedAccounts, getToken } from '../auth.ts'
import { SignInNote } from '@/components/page-notes.tsx'
import { Handle } from '@/components/handle.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { PageBody, PageHeader } from '@/components/page-header.tsx'
import { SearchForm } from '@/components/search-input.tsx'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Label } from '@/components/ui/label.tsx'
import { AccountListSkeleton } from '@/components/skeletons.tsx'
import { calendarDay } from '@/lib/date.ts'
import { t } from '@/i18n.tsx'
import { useInvitesAdmit } from '../hooks/use-open-registrations.ts'
import { handle } from '@/lib/handle.ts'

const ROOT_REASONS = {
  get no_recorded_inviter() { return t({ id: 'eunha.invite_tree.no_inviter_recorded', defaultMessage: 'No inviter recorded' }) },
  get lineage_unavailable() { return t({ id: 'eunha.invite_tree.earlier_lineage_is_unavailable', defaultMessage: 'Earlier lineage is unavailable' }) },
}

const PLACEHOLDER_NAMES = {
  get former_member() { return t({ id: 'eunha.invite_tree.a_former_member', defaultMessage: 'A former member' }) },
  get hidden_member() { return t({ id: 'eunha.invite_tree.a_member_who_hides_their_network', defaultMessage: 'A member who hides their network' }) },
}

function nameOf(node: InviteNode): string {
  if (node.kind !== 'member') return PLACEHOLDER_NAMES[node.kind]
  return node.display_name || node.username || ''
}

function searchTree(nodes: InviteNode[], query: string): InviteNode[] {
  // Iterative post-order, so a long chain does not exhaust the stack.
  const result = new Map<InviteNode, InviteNode | null>()
  const stack: [InviteNode, boolean][] = nodes.map(node => [node, false])
  while (stack.length) {
    const [node, expanded] = stack.pop()!
    if (!expanded) {
      stack.push([node, true])
      for (const child of node.children) stack.push([child, false])
      continue
    }
    const children = node.children.map(child => result.get(child)).filter((c): c is InviteNode => !!c)
    const matches = node.kind === 'member'
      && `${node.acct ?? ''} ${node.display_name ?? ''}`.toLowerCase().includes(query)
    result.set(node, matches || children.length ? { ...node, children } : null)
  }
  return nodes.map(node => result.get(node)).filter((n): n is InviteNode => !!n)
}

/** Direct and total invitees of every node, counted without recursion. */
function countInvitees(roots: InviteNode[]): Map<string, { direct: number; total: number }> {
  const counts = new Map<string, { direct: number; total: number }>()
  const order: InviteNode[] = []
  const stack = [...roots]
  while (stack.length) {
    const node = stack.pop()!
    order.push(node)
    stack.push(...node.children)
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const node = order[i]
    const total = node.children.reduce((sum, child) => sum + 1 + (counts.get(child.id)?.total ?? 0), 0)
    counts.set(node.id, { direct: node.children.length, total })
  }
  return counts
}

interface Visible { node: InviteNode; level: number; parent: string | null }

/** The rows on screen, in order: what arrow keys move between. */
function visibleRows(roots: InviteNode[], isOpen: (node: InviteNode) => boolean): Visible[] {
  const rows: Visible[] = []
  const stack: Visible[] = roots.map(node => ({ node, level: 1, parent: null })).reverse()
  while (stack.length) {
    const row = stack.pop()!
    rows.push(row)
    if (row.node.children.length && isOpen(row.node)) {
      for (let i = row.node.children.length - 1; i >= 0; i--)
        stack.push({ node: row.node.children[i], level: row.level + 1, parent: row.node.id })
    }
  }
  return rows
}

interface NodeProps {
  node: InviteNode
  level: number
  isOpen: (node: InviteNode) => boolean
  toggle: (id: string) => void
  counts: Map<string, { direct: number; total: number }>
  searching: boolean
  canGrant: boolean
  me: string | undefined
  active: string | null
  focused: string | null
  setActive: (id: string) => void
}

function TreeNode(props: NodeProps) {
  const { node, level, isOpen, toggle, counts, searching, canGrant, me, active, focused, setActive } = props
  const open = isOpen(node)
  const count = counts.get(node.id) ?? { direct: 0, total: 0 }
  const avatar = useAnimatedImage(node.avatar ?? '', node.avatar_static)
  const name = nameOf(node)
  const isMember = node.kind === 'member'
  return (
    <li role="treeitem" id={`invite-member-${node.id}`} aria-level={level}
      aria-expanded={node.children.length ? open : undefined}
      aria-selected={active === node.id}
      aria-label={isMember ? `${name} @${node.acct}` : name}
      tabIndex={active === node.id ? 0 : -1}
      onFocus={e => { if (e.target === e.currentTarget) setActive(node.id) }}
      className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-primary">
      <div className={`rounded-lg p-2 ${focused === node.id ? 'bg-muted ring-primary ring-2' : ''}`}>
        <div className="flex min-w-0 items-center gap-2">
          {node.children.length > 0 ? <Button size="icon-sm" variant="ghost" tabIndex={-1}
            aria-label={`${open ? t({ id: 'eunha.invite_tree.collapse', defaultMessage: 'Collapse' }) : t({ id: 'eunha.invite_tree.expand', defaultMessage: 'Expand' })} ${isMember ? handle(node.acct) : name}`}
            disabled={searching} onClick={() => toggle(node.id)}>
            {open ? <ChevronDown /> : <ChevronRight />}
          </Button> : <span className="size-7 shrink-0" />}
          {isMember ? <Link to={`/@${node.acct}`} tabIndex={-1} className="flex min-w-0 flex-1 items-center gap-2 no-underline">
            <Avatar className="size-8 shrink-0" {...avatar.hover}>
              <AvatarImage src={avatar.src} alt="" />
              <AvatarFallback acct={node.acct} />
            </Avatar>
            <div className="min-w-0">
              <div className="truncate font-medium">{name}{node.id === me && <span className="text-muted-foreground text-xs"> {t({ id: 'eunha.invite_tree.you', defaultMessage: '(you)' })}</span>}</div>
              <Handle acct={node.acct} className="text-muted-foreground block text-sm" />
            </div>
          </Link> : <div className="text-muted-foreground flex min-w-0 flex-1 items-center gap-2">
            <span className="bg-avatar flex size-8 shrink-0 items-center justify-center rounded-full"><UserRound className="size-4" /></span>
            <span className="truncate italic">{name}</span>
          </div>}
        </div>
        <div className="text-muted-foreground ml-9 mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs">
          <span>{t({ id: 'eunha.invite_tree.direct_invitees', defaultMessage: '{count, plural, one {# direct invitee} other {# direct invitees}}' }, { count: count.direct })}
            {count.total > count.direct && t({ id: 'eunha.invite_tree.in_all', defaultMessage: ', {count} in all' }, { count: count.total })}</span>
          {node.joined_at && <time dateTime={node.joined_at}>{t({ id: 'eunha.invite_tree.joined_on', defaultMessage: 'Joined {date}' }, { date: calendarDay(node.joined_at) })}</time>}
          {node.root_reason && <span>{ROOT_REASONS[node.root_reason]}</span>}
          {canGrant && isMember && <Link to={`/admin/invites?grant_to=${encodeURIComponent(node.id)}`} className="underline"
            tabIndex={active === node.id ? 0 : -1} aria-label={t({ id: 'eunha.invite_tree.hand_out_invites_to', defaultMessage: 'Hand out invites to @{acct}' }, { acct: node.acct })}>{t({ id: 'eunha.invite_tree.hand_out_invites', defaultMessage: 'Hand out invites' })}</Link>}
        </div>
      </div>
      {node.children.length > 0 && open && (
        <ul role="group" className={level < 5 ? "border-muted ml-3 border-l pl-1 sm:ml-5 sm:pl-2" : "border-muted border-l"}>
          {node.children.map(child => <TreeNode key={child.id} {...props} node={child} level={level + 1} />)}
        </ul>
      )}
    </li>
  )
}

function InviteTreePage() {
  const token = getToken()
  const me = getSavedAccounts().find(account => account.token === token)?.account.id
  // The view, the search and the member in focus live in the URL, so a link
  // can point at one member's place and Back undoes a change of view.
  const [params, setParams] = useSearchParams()
  const view: 'mine' | 'all' = params.get('view') === 'all' ? 'all' : 'mine'
  const query = params.get('q') ?? ''
  const focused = params.get('member')
  const update = useCallback((changes: Record<string, string | null>, replace = false) => {
    setParams(current => {
      const next = new URLSearchParams(current)
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value)
        else next.delete(key)
      }
      return next
    }, { replace })
  }, [setParams])

  const [trees, setTrees] = useState<{ mine?: InviteTree; all?: InviteTree }>({})
  const [error, setError] = useState<string | null>(null)
  const [canGrant, setCanGrant] = useState(false)
  const [expanded, setExpanded] = useState<Set<string> | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  // Not in your own branch (no member row yet, or none in this view): show the
  // whole instance instead of an empty branch.
  const [noBranch, setNoBranch] = useState(false)
  const effectiveView = noBranch ? 'all' : view

  useEffect(() => {
    if (!token) return
    let live = true
    setError(null)
    getInviteTree(token, effectiveView === 'mine' ? 'branch' : 'all').then(result => {
      if (!live) return
      if (effectiveView === 'mine' && result.members.length === 0) { setNoBranch(true); return }
      setTrees(current => ({ ...current, [effectiveView]: result }))
    }).catch(() => { if (live) setError(t({ id: 'eunha.invite_tree.could_not_load_the_invite_tree', defaultMessage: 'Could not load the invite tree. Please try again.' })) })
    return () => { live = false }
  }, [token, effectiveView, reload])
  useEffect(() => {
    if (!token) return
    let live = true
    getInvitePermissions(token).then(perms => { if (live) setCanGrant(perms.canGrant) }).catch(() => {})
    return () => { live = false }
  }, [token])

  // While the other view loads, keep the last one on screen rather than
  // blanking the page; aria-busy says it is about to change.
  const loading = !trees[effectiveView]
  const tree = trees[effectiveView] ?? trees[effectiveView === 'all' ? 'mine' : 'all']
  const fullRoots = useMemo(() => tree ? nestInviteTree(tree.members) : [], [tree])
  const parents = useMemo(() => new Map(tree?.members.map(m => [m.id, m.parent_id]) ?? []), [tree])
  const lineOf = useCallback((id: string | null | undefined) => {
    const line: string[] = []
    const seen = new Set<string>()
    for (let at = id ?? null; at && !seen.has(at); at = parents.get(at) ?? null) {
      seen.add(at)
      line.push(at)
    }
    return line
  }, [parents])
  // Until the reader folds or unfolds something, open the way to the member
  // in focus, or to the viewer.
  const defaultOpen = useMemo(() => new Set(lineOf(focused ?? me)), [lineOf, focused, me])
  const openSet = expanded ?? defaultOpen
  const counts = useMemo(() => countInvitees(fullRoots), [fullRoots])
  const searching = query.trim().length > 0
  const isOpen = useCallback((node: InviteNode) => searching || openSet.has(node.id), [searching, openSet])
  const roots = useMemo(
    () => searching ? searchTree(fullRoots, query.trim().toLowerCase()) : fullRoots,
    [fullRoots, searching, query],
  )
  const rows = useMemo(() => visibleRows(roots, isOpen), [roots, isOpen])
  const rowIndex = useMemo(() => new Map(rows.map((row, i) => [row.node.id, i])), [rows])
  const current = active && rowIndex.has(active) ? active : rows[0]?.node.id ?? null

  useEffect(() => {
    if (!focused || !rowIndex.has(focused)) return
    const element = document.getElementById(`invite-member-${focused}`)
    element?.focus({ preventScroll: true })
    element?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [focused, rowIndex])

  const toggle = (id: string) => {
    if (focused) update({ member: null }, true)
    setExpanded(() => {
      const next = new Set(openSet)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const focusRow = (id: string | undefined) => {
    if (!id) return
    setActive(id)
    document.getElementById(`invite-member-${id}`)?.focus()
  }
  // The WAI-ARIA tree pattern: arrows move, Right/Left open and close.
  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    if (!current) return
    const i = rowIndex.get(current) ?? 0
    const row = rows[i]
    const hasChildren = row.node.children.length > 0
    const handled = (() => {
      switch (e.key) {
        case 'ArrowDown': focusRow(rows[i + 1]?.node.id); return true
        case 'ArrowUp': focusRow(rows[i - 1]?.node.id); return true
        case 'Home': focusRow(rows[0]?.node.id); return true
        case 'End': focusRow(rows[rows.length - 1]?.node.id); return true
        case 'ArrowRight':
          if (hasChildren && !isOpen(row.node) && !searching) toggle(row.node.id)
          else if (hasChildren) focusRow(row.node.children[0].id)
          return true
        case 'ArrowLeft':
          if (hasChildren && isOpen(row.node) && !searching) toggle(row.node.id)
          else focusRow(row.parent ?? undefined)
          return true
        case 'Enter':
          if (row.node.kind === 'member' && (e.target as HTMLElement).getAttribute('role') === 'treeitem')
            document.querySelector<HTMLAnchorElement>(`#invite-member-${row.node.id} a`)?.click()
          return true
        default: return false
      }
    })()
    if (handled) e.preventDefault()
  }

  const setView = (next: 'mine' | 'all') => {
    setNoBranch(false)
    setExpanded(null)
    update({ view: next === 'all' ? 'all' : null, q: null, member: null })
  }
  const findMe = () => {
    if (!me) return
    setExpanded(null)
    update({ q: null, member: me })
  }

  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={t({ id: 'eunha.invite_tree.invite_tree', defaultMessage: 'Invite tree' })} phoneBack="/invites">
        <Button variant="outline" size="sm" render={<Link to="/invites" />}>{t({ id: 'eunha.invite_tree.your_invites', defaultMessage: 'Your invites' })}</Button>
      </PageHeader>
      <PageBody>
        <p className="text-muted-foreground mb-4 text-sm">{t({ id: 'eunha.invite_tree.who_joined_through_whose_invite_a', defaultMessage: 'Who joined through whose invite. A former member stands in for an inviter no longer here, and members who hide their network appear without their name.' })}</p>
        {!token ? <SignInNote>{t({ id: 'eunha.invite_tree.sign_in_to_view_the_invite', defaultMessage: 'Sign in to view the invite tree.' })}</SignInNote> : <>
          {error && <div role="alert" className="text-destructive mb-3 text-sm">{error} <Button size="sm" variant="outline" onClick={() => setReload(n => n + 1)}>{t({ id: 'bundle_column_error.retry', defaultMessage: 'Try again' })}</Button></div>}
          {!tree && !error && <AccountListSkeleton count={6} />}
          {tree && <>
            <p className="text-muted-foreground mb-3 text-sm">{t({ id: 'eunha.invite_tree.member_count', defaultMessage: '{count, plural, one {# member} other {# members}} in all' }, { count: tree.total })}</p>
            <div className="mb-3 flex flex-wrap gap-2">
              <Button size="sm" variant={effectiveView === 'mine' ? 'secondary' : 'outline'} aria-pressed={effectiveView === 'mine'} disabled={noBranch}
                onClick={() => setView('mine')}>{t({ id: 'eunha.invite_tree.my_branch', defaultMessage: 'My branch' })}</Button>
              <Button size="sm" variant={effectiveView === 'all' ? 'secondary' : 'outline'} aria-pressed={effectiveView === 'all'} onClick={() => setView('all')}>{t({ id: 'eunha.invite_tree.everyone', defaultMessage: 'Everyone' })}</Button>
              <Button size="sm" variant="outline" disabled={!me || !parents.has(me)} onClick={findMe}>{t({ id: 'eunha.invite_tree.find_me', defaultMessage: 'Find me' })}</Button>
              <Button size="sm" variant="ghost" disabled={searching} onClick={() => { setExpanded(new Set()); update({ member: null }) }}>{t({ id: 'eunha.invite_tree.collapse_all', defaultMessage: 'Collapse all' })}</Button>
            </div>
            <SearchForm className="mb-3 space-y-1">
              <Label htmlFor="tree-search">{t({ id: 'eunha.invite_tree.search_members', defaultMessage: 'Search members' })}</Label>
              <Input id="tree-search" enterKeyHint="search" value={query} onChange={e => update({ q: e.target.value || null, member: null }, true)} placeholder={effectiveView === 'mine' ? t({ id: 'eunha.invite_tree.search_your_branch', defaultMessage: 'Search your branch' }) : t({ id: 'eunha.invite_tree.search_everyone', defaultMessage: 'Search everyone' })} />
            </SearchForm>
            {tree.members.length === 0 ? <p className="text-muted-foreground text-sm">{t({ id: 'lists.no_members_yet', defaultMessage: 'No members yet.' })}</p>
              : roots.length === 0 ? <p role="status" className="text-muted-foreground text-sm">{t({ id: 'eunha.invite_tree.no_matching_members_in_this_view', defaultMessage: 'No matching members in this view.' })}</p>
              : <ul role="tree" aria-label={t({ id: 'eunha.invite_tree.invite_lineage', defaultMessage: 'Invite lineage' })} aria-busy={loading} className="space-y-1" onKeyDown={onKeyDown}>{roots.map(node => <TreeNode key={node.id} node={node} level={1}
                {...{ isOpen, toggle, counts, searching, canGrant, me, focused }} active={current} setActive={setActive} />)}</ul>}
          </>}
        </>}
      </PageBody>
    </div>
  )
}

// While invites admit no one (open registrations, or the provider as the only
// way in), the page is hidden, and its address goes home.
export default function InviteTree() {
  const invitesAdmit = useInvitesAdmit()
  if (invitesAdmit === false) return <Navigate to="/" replace />
  return <InviteTreePage />
}
