import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { ArrowLeft, ChevronDown } from 'lucide-react'

import { can, type Permission } from '../../admin-api.ts'
import { getDashboard } from '../../admin-server-api.ts'
import { getCachedInstance, getInstance } from '../../api.ts'
import { getToken } from '../../auth.ts'
import { ADMIN_GROUPS, type AdminGroup, type AdminSection } from '../../lib/admin-sections.ts'
import { useAdminSections, useLimitedFederation, useRolePermissions } from '@/components/admin/admin-layout.tsx'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar.tsx'
import { LanguageButton } from '@/components/language-menu.tsx'
import { ModeToggle } from '@/components/mode-toggle.tsx'
import { SearchForm, SearchInput } from '@/components/search-input.tsx'
import { Badge } from '@/components/ui/badge.tsx'
import { fitParticles } from '@/lib/particles.ts'
import { cn } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

// The administration's own frame, apart from the reading column: a bar across
// the top with the way back, every section this role may open down the left,
// and the page across the rest of the window. Below `md` the sections fold
// into a drawer that the bar's button opens.

const serverTitle =
  document.querySelector<HTMLMetaElement>('meta[name="application-name"]')?.content || null

/** Whether `path` is `to` or a page under it. */
const under = (path: string, to: string) => path === to || path.startsWith(`${to}/`)

/** The row `path` belongs to: the one with the longest path above it. */
function currentSection(sections: AdminSection[], path: string): AdminSection | null {
  let best: AdminSection | null = null
  for (const s of sections) {
    if (under(path, s.to) && (!best || s.to.length > best.to.length)) best = s
  }
  return best
}

// The groups someone has folded or opened, kept in this browser. The rest are
// as ADMIN_GROUPS has them.
const FOLDED_KEY = 'eunha:admin-folded'
type Folds = Partial<Record<AdminGroup, boolean>>

function storedFolds(): Folds {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? '{}')
    // It used to be a list of the folded groups.
    if (Array.isArray(stored)) return Object.fromEntries(stored.map((group) => [group, true]))
    return stored && typeof stored === 'object' ? stored : {}
  } catch {
    return {}
  }
}

function useFolded(): [(group: AdminGroup) => boolean, (group: AdminGroup) => void] {
  const [folds, setFolds] = useState(storedFolds)
  const isFolded = (group: AdminGroup) =>
    folds[group] ?? ADMIN_GROUPS.some((g) => g.id === group && g.folded)
  const toggle = (group: AdminGroup) => {
    const next = { ...folds, [group]: !isFolded(group) }
    localStorage.setItem(FOLDED_KEY, JSON.stringify(next))
    setFolds(next)
  }
  return [isFolded, toggle]
}

// What waits for a moderator, as the nav's counts, kept between pages so a
// count does not blink out each time one opens.
type Counts = Partial<Record<string, number>>
let cachedCounts: Counts = {}

function usePendingCounts(): Counts {
  const token = getToken()
  const permissions = useRolePermissions()
  const [counts, setCounts] = useState(cachedCounts)
  useEffect(() => {
    if (!token || permissions === null) return
    let cancelled = false
    getDashboard(token)
      .then((d) => {
        const all: [string, number, Permission][] = [
          ['/admin/reports', d.pending_reports_count, 'manage_reports'],
          ['/admin/ads', d.pending_ad_reports_count, 'manage_settings'],
          ['/admin/accounts', d.pending_users_count, 'manage_users'],
          ['/admin/trends/tags', d.pending_tags_count, 'manage_taxonomies'],
          ['/admin/disputes/appeals', d.pending_appeals_count, 'manage_appeals'],
          ['/admin/server_checks', d.pending_server_checks, 'view_dashboard'],
        ]
        cachedCounts = Object.fromEntries(all.filter(([, , p]) => can(permissions, p)).map(([to, n]) => [to, n]))
        if (!cancelled) setCounts(cachedCounts)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [token, permissions])
  return counts
}

function AdminNav() {
  const sections = useAdminSections()
  const counts = usePendingCounts()
  const limited = useLimitedFederation()
  // `/admin` is the dashboard.
  const location = useLocation().pathname
  const pathname = location === '/admin' ? '/admin/dashboard' : location
  const { setOpenMobile } = useSidebar()
  const [filter, setFilter] = useState('')
  const [isFolded, toggle] = useFolded()
  const close = () => setOpenMobile(false)

  const current = sections ? currentSection(sections, pathname) : null
  const query = filter.trim().toLocaleLowerCase()
  const matches = (label: string | null) => !!label && label.toLocaleLowerCase().includes(query)

  const groups = ADMIN_GROUPS.map((group) => {
    const all = (sections ?? []).filter((s) => s.group === group.id)
    // Finding a page keeps the rows it names, or every row of a group it
    // names. A folded group shows the page that is open, and nothing else.
    const rows = query
      ? all.filter((s) => matches(s.label) || matches(group.label))
      : isFolded(group.id)
        ? all.filter((s) => s === current)
        : all
    // What waits in the rows a folded group hides, so folding never loses it.
    const hidden = all.filter((s) => !rows.includes(s)).reduce((sum, s) => sum + (counts[s.to] ?? 0), 0)
    return { ...group, all, rows, hidden, open: !!query || !isFolded(group.id) }
  }).filter((g) => (query ? g.rows.length > 0 : g.all.length > 0))

  return (
    <Sidebar className="top-(--admin-header-height) h-[calc(100svh-var(--admin-header-height))]!">
      <SidebarHeader>
        <SearchForm>
          <SearchInput
            className="bg-background shadow-none"
            value={filter}
            onValueChange={setFilter}
            placeholder={t({ id: 'eunha.admin.shell.filter', defaultMessage: 'Find a page' })}
            aria-label={t({ id: 'eunha.admin.shell.filter', defaultMessage: 'Find a page' })}
          />
        </SearchForm>
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label={t({ id: 'eunha.admin.admin_layout.moderation_sections', defaultMessage: 'Administration sections' })}>
          {groups.map((group) => (
            <SidebarGroup key={group.id} className="py-1">
              {group.label && (
                <SidebarGroupLabel
                  render={<button type="button" aria-expanded={group.open} disabled={!!query} />}
                  onClick={() => toggle(group.id)}
                  className="hover:text-sidebar-foreground w-full cursor-pointer gap-1.5 text-left disabled:cursor-default"
                >
                  <span className="flex-1">{group.label}</span>
                  {!group.open && (
                    <span className="font-normal">
                      {t(
                        { id: 'eunha.admin.shell.pages', defaultMessage: '{count, plural, one {# page} other {# pages}}' },
                        { count: group.all.length },
                      )}
                    </span>
                  )}
                  {!group.open && group.hidden > 0 && (
                    <Badge
                      variant="secondary"
                      aria-label={t(
                        { id: 'eunha.admin.shell.waiting', defaultMessage: '{count, plural, one {# waiting} other {# waiting}}' },
                        { count: group.hidden },
                      )}
                    >
                      {group.hidden}
                    </Badge>
                  )}
                  <ChevronDown className={cn('transition-transform', !group.open && '-rotate-90')} aria-hidden />
                </SidebarGroupLabel>
              )}
              <SidebarMenu>
                {group.rows.map((s) => {
                  const count = counts[s.to]
                  return (
                    <SidebarMenuItem key={s.to}>
                      <SidebarMenuButton
                        isActive={s === current}
                        onClick={close}
                        render={<NavLink to={s.to} end />}
                        className={cn(limited && s.skippedWhenLimited && 'opacity-50')}
                        title={
                          limited && s.skippedWhenLimited
                            ? t({ id: 'eunha.admin.shell.skipped_when_limited', defaultMessage: 'Does nothing in limited federation mode' })
                            : undefined
                        }
                      >
                        <s.icon />
                        <span>{s.label}</span>
                      </SidebarMenuButton>
                      {count ? <SidebarMenuBadge>{count}</SidebarMenuBadge> : null}
                    </SidebarMenuItem>
                  )
                })}
              </SidebarMenu>
            </SidebarGroup>
          ))}
          {sections && groups.length === 0 && (
            <p className="text-muted-foreground px-4 py-2 text-sm">
              {t({ id: 'eunha.admin.shell.no_match', defaultMessage: 'No page matches.' })}
            </p>
          )}
        </nav>
      </SidebarContent>
      {/* The theme and the language, as they sit at the foot of the
          reading side's rail. */}
      <SidebarFooter className="flex-row items-center gap-2 border-t">
        <ModeToggle />
        <LanguageButton />
      </SidebarFooter>
    </Sidebar>
  )
}

/**
 * The bar across the top: the drawer's button, the server, and the way back.
 * In the sidebar's colours, light or dark as the theme is, so the two read as
 * one frame around the page.
 */
function AdminHeader({ siteTitle, icon }: { siteTitle: string; icon: string | null }) {
  return (
    <header className="bg-sidebar text-sidebar-foreground border-sidebar-border sticky top-0 z-20 flex border-b h-(--admin-header-height) shrink-0 items-center gap-3 px-3 md:px-4">
      <SidebarTrigger className="hover:bg-sidebar-accent hover:text-sidebar-accent-foreground md:hidden" />
      <Link to="/admin" className="text-sidebar-foreground flex min-w-0 items-center gap-2.5 no-underline">
        {icon && <img src={icon} alt="" className="size-7 shrink-0 rounded-md object-cover" />}
        <span className="truncate font-semibold">{siteTitle}</span>
        <span className="text-muted-foreground hidden text-sm sm:inline">
          {t({ id: 'navigation_bar.administration', defaultMessage: 'Administration' })}
        </span>
      </Link>
      <Link to="/" className="text-primary ml-auto flex min-w-0 items-center gap-1.5 text-sm no-underline hover:underline">
        <ArrowLeft className="size-4 shrink-0" aria-hidden />
        {/* A server's name may be long, on a phone above all. */}
        <span className="truncate">
          {fitParticles(t({ id: 'eunha.admin.shell.back', defaultMessage: 'Back to {name}' }, { name: siteTitle || location.host }))}
        </span>
      </Link>
    </header>
  )
}

/**
 * The frame of every administration page: the top bar, the sections, and the
 * page. `title` names the browser tab, as the server writes it.
 */
export function AdminShell({ title, children }: { title: string; children: ReactNode }) {
  const [instance, setInstance] = useState(getCachedInstance)
  useEffect(() => {
    let cancelled = false
    getInstance()
      .then((i) => {
        if (!cancelled) setInstance(i)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])
  const siteTitle = instance?.title ?? serverTitle ?? ''
  const icons = instance?.icon as { src?: string }[] | undefined
  const icon = icons?.at(-1)?.src ?? null

  useEffect(() => {
    document.title = siteTitle ? `${title} - ${siteTitle}` : title
  }, [title, siteTitle])

  const style = useMemo(() => ({ '--admin-header-height': '3rem' }) as CSSProperties, [])
  return (
    <SidebarProvider className="admin-shell flex-col" style={style}>
      <AdminHeader siteTitle={siteTitle} icon={icon} />
      <div className="flex flex-1">
        <AdminNav />
        <SidebarInset>
          <div className="mx-auto w-full max-w-6xl px-4 py-4 md:px-6">{children}</div>
        </SidebarInset>
      </div>
    </SidebarProvider>
  )
}
