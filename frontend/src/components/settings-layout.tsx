import type { ComponentType, ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowLeftRight, Bell, ChevronLeft, ChevronRight, Code, EyeOff, Hash, History, KeyRound, List, Palette,
} from 'lucide-react'

import { getToken } from '../auth.ts'
import { SignInNote } from '@/components/page-notes.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { PageBody, PageHeader, usePhonePage } from '@/components/page-header.tsx'
import {
  Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle,
} from '@/components/ui/item.tsx'
import { signUpThroughProviderOnly } from '@/lib/server-meta.ts'
import { t } from '@/i18n.tsx'

type PageLink = {
  to: string
  icon: ComponentType<{ className?: string }>
  label: () => string
  summary: () => string
}

/**
 * The settings pages, at Mastodon's paths for them and in the order its
 * `config/navigation.rb` lists them, so a link Mastodon or an app makes to one
 * lands on the matching page. `/settings` itself lists them.
 */
export const SETTINGS_PAGES: PageLink[] = [
  {
    to: '/settings/account',
    icon: KeyRound,
    label: () => signUpThroughProviderOnly()
      ? t({ id: 'eunha.settings_layout.account', defaultMessage: 'Account' })
      : t({ id: 'eunha.navigation_bar.account_settings', defaultMessage: 'Password and security' }),
    summary: () => signUpThroughProviderOnly()
      ? t({ id: 'eunha.settings_layout.account_apps_summary', defaultMessage: 'Authorized apps, deleting the account' })
      : t({ id: 'eunha.settings_layout.account_summary', defaultMessage: 'Email, password, two-factor, sessions' }),
  },
  {
    to: '/settings/privacy',
    icon: EyeOff,
    label: () => t({ id: 'eunha.navigation_bar.privacy_and_reach', defaultMessage: 'Privacy and safety' }),
    summary: () => t({ id: 'eunha.settings_layout.privacy_summary', defaultMessage: 'Protected posts, blocks, filters' }),
  },
  {
    to: '/settings/preferences/appearance',
    icon: Palette,
    label: () => t({ id: 'mastodon.settings.appearance', defaultMessage: 'Appearance' }),
    summary: () => t({ id: 'eunha.settings_layout.appearance_summary', defaultMessage: 'Palette, layout, timelines' }),
  },
  {
    to: '/settings/preferences/notifications',
    icon: Bell,
    label: () => t({ id: 'column.notifications', defaultMessage: 'Notifications' }),
    summary: () => t({ id: 'eunha.settings_layout.notifications_and_policy_summary', defaultMessage: 'Email, browser and who to hold back' }),
  },
  {
    to: '/settings/statuses_cleanup',
    icon: History,
    label: () => t({ id: 'eunha.navigation_bar.automated_deletion', defaultMessage: 'Automated post deletion' }),
    summary: () => t({ id: 'eunha.settings_layout.statuses_cleanup_summary', defaultMessage: 'Delete old posts on a schedule' }),
  },
  {
    to: '/settings/export',
    icon: ArrowLeftRight,
    label: () => t({ id: 'eunha.navigation_bar.import_export', defaultMessage: 'Import and export' }),
    summary: () => t({ id: 'eunha.settings_layout.import_export_summary', defaultMessage: 'Download your data, bring lists in' }),
  },
  {
    to: '/settings/applications',
    icon: Code,
    label: () => t({ id: 'mastodon.settings.development', defaultMessage: 'Development' }),
    summary: () => t({ id: 'eunha.settings_layout.development_summary', defaultMessage: 'Applications and access tokens for bots' }),
  },
]

// The pages that manage the feeds, which the navigation names one by one. They
// are linked from here whether or not the member has any yet, as Lists is where
// the first is made.
const FEED_PAGES: PageLink[] = [
  {
    to: '/lists',
    icon: List,
    label: () => t({ id: 'column.lists', defaultMessage: 'Lists' }),
    summary: () => t({ id: 'eunha.settings_layout.lists_summary', defaultMessage: 'Make lists and choose who is in them' }),
  },
  {
    to: '/followed_tags',
    icon: Hash,
    label: () => t({ id: 'search_results.hashtags', defaultMessage: 'Hashtags' }),
    summary: () => t({ id: 'eunha.settings_layout.hashtags_summary', defaultMessage: 'The hashtags you follow' }),
  },
]

function SignIn() {
  return (
    <SignInNote>
      {t({ id: 'eunha.settings.sign_in_to_manage_your_account', defaultMessage: 'Sign in to manage your account.' })}
    </SignInNote>
  )
}

function PageList({ pages, labelledBy }: { pages: PageLink[]; labelledBy?: string }) {
  return (
    <ItemGroup aria-labelledby={labelledBy} className="gap-2">
      {pages.map(({ to, icon: Icon, label, summary }) => (
        <div key={to} role="listitem">
          <Item variant="outline" render={<Link to={to} />} className="text-inherit no-underline">
            <ItemMedia variant="icon" className="bg-muted size-9 rounded-md">
              <Icon className="size-4" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{label()}</ItemTitle>
              <ItemDescription>{summary()}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <ChevronRight className="text-muted-foreground size-4" aria-hidden />
            </ItemActions>
          </Item>
        </div>
      ))}
    </ItemGroup>
  )
}

/** `/settings`: the settings pages to open. */
export function SettingsIndex() {
  const token = getToken()

  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={t({ id: 'tabs_bar.settings', defaultMessage: 'Settings' })} phoneBack="/" />
      <PageBody>
        {!token ? (
          <SignIn />
        ) : (
          <nav aria-label={t({ id: 'eunha.settings_layout.settings_pages', defaultMessage: 'Settings pages' })}>
            <PageList pages={SETTINGS_PAGES} />
            <h2 id="settings-feeds" className="text-muted-foreground mt-6 mb-2 text-sm font-semibold">
              {t({ id: 'eunha.navigation.feeds', defaultMessage: 'Feeds' })}
            </h2>
            <PageList pages={FEED_PAGES} labelledBy="settings-feeds" />
          </nav>
        )}
      </PageBody>
    </div>
  )
}

/**
 * The frame every settings page sits in: the way back to the list, which on a
 * phone is the header's arrow, the page's name, then the page — or, signed out, a way to sign in. A page under
 * one of them gives its own `title`, and goes back to that one.
 */
export function SettingsLayout({ to, title, children }: { to: string; title?: string; children: (token: string) => ReactNode }) {
  const token = getToken()
  const page = SETTINGS_PAGES.find((p) => p.to === to)
  const isPhone = usePhonePage()
  const above = title === undefined ? '/settings' : to

  return (
    <div className="page-frame">
      <TopBar />
      {!isPhone && (
        <Link to={above} className="text-muted-foreground hover:text-foreground mb-1 inline-flex items-center gap-1 text-sm no-underline">
          <ChevronLeft className="size-4" aria-hidden />
          {title === undefined ? t({ id: 'tabs_bar.settings', defaultMessage: 'Settings' }) : page?.label()}
        </Link>
      )}
      <PageHeader title={title ?? page?.label() ?? ''} phoneBack={above} />
      <PageBody className="space-y-4">
        {!token ? <SignIn /> : children(token)}
      </PageBody>
    </div>
  )
}
