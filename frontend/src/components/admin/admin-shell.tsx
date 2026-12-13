import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'

import { can, type Permission } from '../../admin-api.ts'
import { getDashboard } from '../../admin-server-api.ts'
import { getCachedInstance, getInstance } from '../../api.ts'
import { getToken } from '../../auth.ts'
import { SERVER_GROUP_START, ADMIN_SECTIONS, type AdminSection } from '../../lib/admin-sections.ts'
import { useAdminSections, useRolePermissions } from '@/components/admin/admin-layout.tsx'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar.tsx'
import { LanguageButton } from '@/components/language-menu.tsx'
import { ModeToggle } from '@/components/mode-toggle.tsx'
import { t } from '@/i18n.tsx'

// The administration's own frame, apart from the reading column: a bar across
// the top with the way back, every section this role may open down the left,
// and the page across the rest of the window. Below `md` the sections fold
// into a drawer that the bar's button opens.

const serverTitle =
  document.querySelector<HTMLMetaElement>('meta[name="application-name"]')?.content || null

/** Whether `path` is `to` or a page under it. */
const under = (path: string, to: string) => path === to || path.startsWith(`${to}/`)

/** The paths a section owns: its own and each of its pages'. */
const roots = (s: AdminSection) => [s.to, ...(s.pages ?? []).map((p) => p.to)]

/** The section `path` belongs to: the one with the longest root above it. */
function currentSection(sections: AdminSection[], path: string): AdminSection | null {
  let best: AdminSection | null = null
  let length = 0
  for (const s of sections) {
    for (const root of roots(s)) {
      if (under(path, root) && root.length > length) {
        best = s
        length = root.length
      }
    }
  }
  return best
}

/** Of a section's pages, the one `path` is on. */
function currentPage(section: AdminSection, path: string): string | null {
  let best: string | null = null
  for (const p of section.pages ?? []) {
    if (under(path, p.to) && (!best || p.to.length > best.length)) best = p.to
  }
  return best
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
          ['/admin/accounts', d.pending_users_count, 'manage_users'],
          ['/admin/trends/links', d.pending_tags_count, 'manage_taxonomies'],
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
  // `/admin` is the dashboard.
  const location = useLocation().pathname
  const pathname = location === '/admin' ? '/admin/dashboard' : location
  const { setOpenMobile } = useSidebar()
  const [filter, setFilter] = useState('')
  const close = () => setOpenMobile(false)

  const current = sections ? currentSection(sections, pathname) : null
  const query = filter.trim().toLocaleLowerCase()
  const matches = (label: string) => label.toLocaleLowerCase().includes(query)
  const start = ADMIN_SECTIONS.findIndex((s) => s.to === SERVER_GROUP_START)
  const isServer = (s: AdminSection) => ADMIN_SECTIONS.indexOf(s) >= start

  // Filtering, a section stays for its own name or any of its pages', and
  // shows the pages that matched.
  const shown = (sections ?? []).filter(
    (s) => !query || matches(s.label) || (s.pages ?? []).some((p) => matches(p.label)),
  )
  const groups = [
    { label: t({ id: 'navigation_bar.moderation', defaultMessage: 'Moderation' }), sections: shown.filter((s) => !isServer(s)) },
    { label: t({ id: 'navigation_bar.administration', defaultMessage: 'Administration' }), sections: shown.filter(isServer) },
  ].filter((g) => g.sections.length > 0)

  return (
    <Sidebar className="top-(--admin-header-height) h-[calc(100svh-var(--admin-header-height))]!">
      <SidebarHeader>
        <SidebarInput
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t({ id: 'eunha.admin.shell.filter', defaultMessage: 'Find a page' })}
          aria-label={t({ id: 'eunha.admin.shell.filter', defaultMessage: 'Find a page' })}
        />
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label={t({ id: 'eunha.admin.admin_layout.moderation_sections', defaultMessage: 'Administration sections' })}>
          {groups.map((group) => (
            <SidebarGroup key={group.label} className="py-1">
              <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
              <SidebarMenu>
                {group.sections.map((s) => {
                  const active = s === current
                  const count = counts[s.to]
                  // A section's pages show while one of them is open, and
                  // while filtering finds them.
                  const pages = (s.pages ?? []).filter((p) => (query ? matches(p.label) || matches(s.label) : active))
                  const page = active ? currentPage(s, pathname) : null
                  return (
                    <SidebarMenuItem key={s.to}>
                      <SidebarMenuButton
                        isActive={active && !page}
                        className={active ? 'font-medium' : undefined}
                        onClick={close}
                        render={<NavLink to={s.to} />}
                      >
                        <s.icon />
                        <span>{s.label}</span>
                      </SidebarMenuButton>
                      {count ? <SidebarMenuBadge>{count}</SidebarMenuBadge> : null}
                      {pages.length > 0 && (
                        <SidebarMenuSub>
                          {pages.map((p) => (
                            <SidebarMenuSubItem key={p.to}>
                              <SidebarMenuSubButton
                                isActive={p.to === page}
                                onClick={close}
                                render={<NavLink to={p.to} end />}
                              >
                                <span>{p.label}</span>
                              </SidebarMenuSubButton>
                            </SidebarMenuSubItem>
                          ))}
                        </SidebarMenuSub>
                      )}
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
      {/* The reading side keeps the theme and the language in its account
          menu, which this window has none of; here they sit as a visitor's
          do in the rail. */}
      <SidebarFooter className="flex-row items-center gap-2 border-t">
        <ModeToggle />
        <LanguageButton />
      </SidebarFooter>
    </Sidebar>
  )
}

/** The bar across the top: the drawer's button, the server, and the way back. */
function AdminHeader({ siteTitle, icon }: { siteTitle: string; icon: string | null }) {
  return (
    <header className="bg-brand-navy text-brand-cream border-brand-cream/10 sticky top-0 z-20 flex border-b h-(--admin-header-height) shrink-0 items-center gap-3 px-3 md:px-4">
      <SidebarTrigger className="hover:bg-brand-cream/10 hover:text-brand-cream md:hidden" />
      <Link to="/admin" className="text-brand-cream flex min-w-0 items-center gap-2.5 no-underline">
        {icon && <img src={icon} alt="" className="size-7 shrink-0 rounded-md object-cover" />}
        <span className="truncate font-semibold">{siteTitle}</span>
        <span className="text-brand-cream/70 hidden text-sm sm:inline">
          {t({ id: 'navigation_bar.administration', defaultMessage: 'Administration' })}
        </span>
      </Link>
      <Link to="/" className="text-brand-mint ml-auto flex shrink-0 items-center gap-1.5 text-sm no-underline hover:underline">
        <ArrowLeft className="size-4" aria-hidden />
        {t({ id: 'eunha.admin.shell.back', defaultMessage: 'Back to eunha' })}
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
