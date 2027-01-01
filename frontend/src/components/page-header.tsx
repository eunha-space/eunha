import type { ReactNode } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button.tsx'
import { PullRoom } from '@/components/pull-to-refresh.tsx'
import { RefreshBar } from '@/components/refresh-bar.tsx'
import { cn } from '@/lib/utils.ts'
import { useIsMobile } from '@/hooks/use-mobile.ts'
import { hostDrawsSidebar } from '@/lib/host.ts'
import { useGoBack } from '@/hooks/use-go-back.ts'
import { useRefreshEdge } from '@/lib/refresh.ts'
import { t } from '@/i18n.tsx'

/**
 * A page's heading, as /explore has it: the title in bold, with whatever the
 * page can do on the right, ruled off from the content by a line that runs
 * to the column's edges. Every page with a title has one, so the refresh bar
 * always runs over that line and nothing moves.
 *
 * It leaves no room under the line. Rows (`TimelineStack`), and an empty note
 * or an error in their place, have room of their own, and a profile's header
 * image meets the line; anything else goes in a `PageBody`.
 *
 * `rule={false}` where a tab row right under it (`PageTabs`) draws the line
 * instead; the bar then runs along the top of the tab row. `back`: a back
 * button before the title, for a page reached from another (a profile, a post),
 * going back where there is somewhere to go back to and to `back` otherwise.
 *
 * On a phone, a member's page with a way back has this header alone: it takes
 * the top bar's place (`.page-header-inner` in styles.css). `phoneBack` is
 * `back` for a page that has one only there, being in the sidebar on a wider
 * screen. `keepsBar` leaves the top bar, for the member's own profile, which is
 * one of the tab bar's.
 *
 * `title` may carry custom emoji (`DisplayName`), so a profile's or a
 * conversation's heading draws them as the name under it does.
 *
 * The advanced layout's columns keep `ColumnHeader`, a bar that is also the
 * handle a column is dragged by.
 */
export function PageHeader({
  title,
  children,
  rule = true,
  back: always,
  phoneBack,
  keepsBar = false,
}: {
  title: ReactNode
  children?: ReactNode
  rule?: boolean
  back?: string
  phoneBack?: string
  keepsBar?: boolean
}) {
  const narrow = usePhonePage()
  const back = always ?? (narrow ? phoneBack : undefined)
  useRefreshEdge(rule)
  return (
    <>
      <div
        className={cn(
          // Wrapping, so an admin page's row of actions goes under a long title
          // rather than squeezing it to nothing on a phone.
          'relative flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1',
          rule ? 'page-rule frame-bleed border-b px-3 pb-2' : 'mb-2',
          back && rule && 'pl-1',
          // A page one goes back from keeps the way back on screen.
          back && rule && 'page-header-sticky',
          back && !keepsBar && 'page-header-inner',
        )}
      >
        {back && <BackButton fallback={back} />}
        <h1 className="min-w-0 flex-1 truncate text-lg font-bold">{title}</h1>
        {children && <div className="flex shrink-0 items-center gap-1">{children}</div>}
        {rule && <RefreshBar at="edge" />}
      </div>
      {rule && <PullRoom />}
    </>
  )
}

/** Whether a page is drawn as on a phone, with no sidebar of its own beside it,
    so that one with `phoneBack` has a way back. */
export function usePhonePage() {
  const isMobile = useIsMobile()
  return isMobile || hostDrawsSidebar()
}

/**
 * What a page has under its `PageHeader` other than a timeline: text, forms,
 * cards. It keeps them off the header's line, however they are nested and
 * whatever else the page shows in their place.
 */
export function PageBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('pt-3', className)}>{children}</div>
}

/**
 * A row of tabs under a `PageHeader rule={false}`, ruled off like the header
 * would be, with the refresh bar along its top.
 */
export function PageTabs({ label, children }: { label?: string; children: ReactNode }) {
  useRefreshEdge()
  return (
    <>
      <nav aria-label={label} className="frame-bleed relative mb-2 flex gap-1 border-b px-3 [&>:is(a,button)]:flex-auto [&>:is(a,button)]:text-center">
        {children}
        <RefreshBar at="edge" />
      </nav>
      <PullRoom />
    </>
  )
}

function BackButton({ fallback }: { fallback: string }) {
  const goBack = useGoBack(fallback)
  const label = t({ id: 'column_back_button.label', defaultMessage: 'Back' })
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      onClick={goBack}
    >
      <ArrowLeft />
    </Button>
  )
}
