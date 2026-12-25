// First, to catch the browser's offer to install, which comes early.
import '@/lib/install.ts'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router-dom'
import { SiteBackground } from '@/components/site-background.tsx'
import Collections from './pages/Collections.tsx'
import Filters from './pages/Filters.tsx'
import Lists from './pages/Lists.tsx'
import NotificationRequests from './pages/NotificationRequests.tsx'
import DomainBlocks from './pages/DomainBlocks.tsx'
import Home from './pages/Home.tsx'
import AuthorizeInteraction from './pages/AuthorizeInteraction.tsx'
import Callback from './pages/Callback.tsx'
import Share from './pages/Share.tsx'
import Profile from './pages/Profile.tsx'
import ProfileSearch from './pages/ProfileSearch.tsx'
import StatusThread from './pages/StatusThread.tsx'
import Notifications from './pages/Notifications.tsx'
import FollowRequests from './pages/FollowRequests.tsx'
import OnboardingProfile from './pages/OnboardingProfile.tsx'
import SearchPage from './pages/Search.tsx'
import FollowedTags from './pages/FollowedTags.tsx'
import TagTimeline from './pages/TagTimeline.tsx'
import AccountList from './pages/AccountList.tsx'
import StatusReactions from './pages/StatusReactions.tsx'
import ScheduledStatuses from './pages/ScheduledStatuses.tsx'
import Messages from './pages/Messages.tsx'
import MessageWith from './pages/MessageWith.tsx'
import Explore from './pages/Explore.tsx'
import Saved from './pages/Saved.tsx'
import StatusHistory from './pages/StatusHistory.tsx'
import BlockedAccounts from './pages/BlockedAccounts.tsx'
import About from './pages/About.tsx'
import TermsOfService from './pages/TermsOfService.tsx'
import PrivacyPolicy from './pages/PrivacyPolicy.tsx'
import InviteTree from './pages/InviteTree.tsx'
import Invites from './pages/Invites.tsx'
import { SignUpForm, Start } from './pages/Start.tsx'
import Settings from './pages/Settings.tsx'
import { SettingsIndex } from '@/components/settings-layout.tsx'
import ImportExport from './pages/ImportExport.tsx'
import AdminIndex from './pages/admin/AdminIndex.tsx'
import AdminDashboard from './pages/admin/Dashboard.tsx'
import AdminReports from './pages/admin/Reports.tsx'
import AdminReportDetail from './pages/admin/ReportDetail.tsx'
import AdminAccounts from './pages/admin/Accounts.tsx'
import AdminAccountDetail from './pages/admin/AccountDetail.tsx'
import AdminDomainBlocks from './pages/admin/DomainBlocks.tsx'
import AdminDomainAllows from './pages/admin/DomainAllows.tsx'
import AdminIpBlocks from './pages/admin/IpBlocks.tsx'
import AdminEmailDomainBlocks from './pages/admin/EmailDomainBlocks.tsx'
import AdminCanonicalEmailBlocks from './pages/admin/CanonicalEmailBlocks.tsx'
import AdminTrends from './pages/admin/Trends.tsx'
import AdminTags from './pages/admin/Tags.tsx'
import AdminCustomEmojis from './pages/admin/CustomEmojis.tsx'
import AdminEmailSubscriptions from './pages/admin/EmailSubscriptions.tsx'
import AdminEmailSubscriptionAccount from './pages/admin/EmailSubscriptionAccount.tsx'
import {
  AdminTermsOfServiceDraft,
  AdminTermsOfServiceGenerate,
  AdminTermsOfServiceHistory,
  AdminTermsOfServiceIndex,
  AdminTermsOfServicePreview,
} from './pages/admin/TermsOfService.tsx'
import { TermsOfServiceInterstitial } from './components/terms-of-service-interstitial.tsx'
import AdminActionLogs from './pages/admin/ActionLogs.tsx'
import AdminAppeals from './pages/admin/Appeals.tsx'
import AdminWarningPresets from './pages/admin/WarningPresets.tsx'
import AdminUsernameBlocks from './pages/admin/UsernameBlocks.tsx'
import AdminAccountStatuses from './pages/admin/AccountStatuses.tsx'
import AdminAccountStatusDetail from './pages/admin/AccountStatusDetail.tsx'
import AdminRelationships from './pages/admin/Relationships.tsx'
// The server administration Mastodon has only as server-rendered admin pages.
import AdminSettings from './pages/admin/Settings.tsx'
import AdminRules from './pages/admin/Rules.tsx'
import AdminRoles from './pages/admin/Roles.tsx'
import AdminAnnouncements from './pages/admin/Announcements.tsx'
import AdminAds from './pages/admin/Ads.tsx'
import AdminAdEdit from './pages/admin/AdEdit.tsx'
import AdminInstances from './pages/admin/Instances.tsx'
import AdminInstanceDetail from './pages/admin/InstanceDetail.tsx'
import AdminRelays from './pages/admin/Relays.tsx'
import {
  FaspDebugCallbacks as AdminFaspDebugCallbacks,
  FaspProviderEdit as AdminFaspProviderEdit,
  FaspProviders as AdminFaspProviders,
  FaspRegistration as AdminFaspRegistration,
} from './pages/admin/Fasp.tsx'
import AdminInvites from './pages/admin/AdminInvites.tsx'
import AdminWebhooks from './pages/admin/Webhooks.tsx'
import AdminFollowRecommendations from './pages/admin/FollowRecommendations.tsx'
import AdminSoftwareUpdates from './pages/admin/SoftwareUpdates.tsx'
import AdminServerChecks from './pages/admin/ServerChecks.tsx'
import {
  ModerationSubscriptionDetail as AdminModerationSubscriptionDetail,
  ModerationSubscriptionLogs as AdminModerationSubscriptionLogs,
  ModerationSubscriptions as AdminModerationSubscriptions,
  ModerationSuggestions as AdminModerationSuggestions,
} from './pages/admin/ModerationSubscriptions.tsx'
import Strikes from './pages/Strikes.tsx'
import StrikeDetail from './pages/StrikeDetail.tsx'
import { ThemeProvider } from './components/theme-provider.tsx'
import { bootLocale, LocaleProvider, t } from './i18n.tsx'
import { ComposeModalProvider } from './components/compose-modal.tsx'
import { ConfirmProvider } from './components/confirm.tsx'
import { KeyboardShortcuts } from '@/components/keyboard-shortcuts.tsx'
import { CommandPalette } from '@/components/command-palette.tsx'
import { InteractionDialogProvider } from './components/interaction-dialog.tsx'
import { toast } from 'sonner'
import { Toaster } from './components/ui/sonner.tsx'
import { getToken, resumeSession, takeSignedOutAccount } from './auth.ts'
import { loadMe } from './me.ts'
import { loadReadingPreferences } from './reading-preferences.ts'
import { NavigationScroll } from './components/navigation-scroll.tsx'
import { NotificationsStream } from './components/notifications-stream.tsx'
import { MessagesStream } from './components/messages-stream.tsx'
import './styles.css'
// After the styles, so the page's ground can be read at once.
import '@/lib/system-bars.ts'

// Warm the current-user id cache for edit/delete controls, and fetch how the
// account wants posts shown. Switching accounts reloads the page, so each
// account's preferences are loaded afresh.
const token = getToken()
if (token) {
  void loadMe(token)
  void loadReadingPreferences(token)
}

// Static routes outrank dynamic ones in React Router's ranking, so
// `/auth/callback`, `/local`, etc. are matched before `/:acct`. `:acct`
// captures the `@username` (or `@username@domain`) segment of Mastodon-style
// permalinks — bare words like `/local` never collide because profiles carry
// the `@` prefix.
const routes = [
  { path: '/', element: <Home /> },
  { path: '/auth/callback', element: <Callback /> },
  { path: '/authorize_interaction', element: <AuthorizeInteraction /> },
  { path: '/resolve', element: <AuthorizeInteraction lookup /> },
  { path: '/share', element: <Share /> },
  { path: '/local', element: <Home /> },
  { path: '/public', element: <Home /> },
  { path: '/notifications/requests', element: <NotificationRequests /> },
  { path: '/notifications', element: <Notifications /> },
  { path: '/notifications/mentions', element: <Notifications /> },
  { path: '/notifications/moderation', element: <Notifications /> },
  { path: '/follow-requests', element: <FollowRequests /> },
  // Mastodon's address for it, which its notification emails link.
  { path: '/follow_requests', element: <Navigate to="/follow-requests" replace /> },
  { path: '/search', element: <SearchPage /> },
  { path: '/about', element: <About /> },
  // Mastodon's policy pages, which `urls.privacy_policy` and
  // `urls.terms_of_service` point at; `/terms` is its old address.
  { path: '/privacy-policy', element: <PrivacyPolicy /> },
  { path: '/terms-of-service', element: <TermsOfService /> },
  { path: '/terms-of-service/:date', element: <TermsOfService /> },
  { path: '/terms', element: <Navigate to="/terms-of-service" replace /> },
  { path: '/invite-tree', element: <InviteTree /> },
  { path: '/invites', element: <Invites /> },
  // The sign-up form is the server's, at `/auth/signup`.
  { path: '/signup', element: <SignUpForm /> },
  { path: '/invite/:code', element: <SignUpForm /> },
  // Mastodon's `start`, where signing in after confirming an address lands.
  { path: '/start', element: <Start /> },
  // Its profile step, where a new account chooses to be discoverable.
  { path: '/start/profile', element: <OnboardingProfile /> },
  { path: '/filters', element: <Filters /> },
  // The settings pages, at Mastodon's paths, listed at `/settings`.
  { path: '/settings', element: <SettingsIndex /> },
  { path: '/settings/account', element: <Settings page="account" /> },
  { path: '/settings/privacy', element: <Settings page="privacy" /> },
  { path: '/settings/preferences', element: <Navigate to="/settings" replace /> },
  { path: '/settings/preferences/appearance', element: <Settings page="appearance" /> },
  // eunha has no such page: what is left of it is with privacy.
  { path: '/settings/preferences/posting_defaults', element: <Navigate to="/settings/privacy" replace /> },
  { path: '/settings/preferences/notifications', element: <Settings page="notifications" /> },
  { path: '/settings/statuses_cleanup', element: <Settings page="statuses_cleanup" /> },
  // Mastodon's own address for it.
  { path: '/statuses_cleanup', element: <Navigate to="/settings/statuses_cleanup" replace /> },
  // Mastodon's import and export pages, at its paths.
  { path: '/settings/export', element: <ImportExport /> },
  { path: '/settings/imports', element: <ImportExport /> },
  { path: '/bookmarks', element: <Saved /> },
  { path: '/favourites', element: <Saved /> },
  { path: '/scheduled', element: <ScheduledStatuses /> },
  { path: '/messages', element: <Messages /> },
  // The conversation with one account, `@acct` as a profile's own path has it.
  { path: '/messages/:acct', element: <MessageWith /> },
  { path: '/explore', element: <Explore /> },
  { path: '/explore/posts', element: <Explore /> },
  { path: '/explore/tags', element: <Explore /> },
  { path: '/explore/links', element: <Explore /> },
  { path: '/explore/suggestions', element: <Explore /> },
  { path: '/explore/directory', element: <Explore /> },
  { path: '/blocked', element: <BlockedAccounts /> },
  { path: '/domain_blocks', element: <DomainBlocks /> },
  { path: '/muted', element: <BlockedAccounts /> },
  { path: '/collections', element: <Collections /> },
  { path: '/collections/:id', element: <Collections /> },
  { path: '/lists', element: <Lists /> },
  { path: '/lists/:id', element: <Lists /> },
  { path: '/followed_tags', element: <FollowedTags /> },
  { path: '/tags/:name', element: <TagTimeline /> },
  // Moderation, at Mastodon's own admin paths so the links its notifications
  // and emails carry — `/admin/reports/:id`, `/admin/accounts/:id` — land on
  // the matching page. Every segment is static or comes after one, so none of
  // these compete with the profile and thread routes below.
  { path: '/admin', element: <AdminIndex /> },
  { path: '/admin/dashboard', element: <AdminDashboard /> },
  { path: '/admin/reports', element: <AdminReports /> },
  { path: '/admin/reports/:id', element: <AdminReportDetail /> },
  { path: '/admin/accounts', element: <AdminAccounts /> },
  { path: '/admin/accounts/:id', element: <AdminAccountDetail /> },
  { path: '/admin/domain_blocks', element: <AdminDomainBlocks /> },
  { path: '/admin/domain_allows', element: <AdminDomainAllows /> },
  { path: '/admin/ip_blocks', element: <AdminIpBlocks /> },
  { path: '/admin/email_domain_blocks', element: <AdminEmailDomainBlocks /> },
  { path: '/admin/canonical_email_blocks', element: <AdminCanonicalEmailBlocks /> },
  { path: '/admin/trends/links', element: <AdminTrends /> },
  { path: '/admin/trends/links/preview_card_providers', element: <AdminTrends /> },
  { path: '/admin/trends/statuses', element: <AdminTrends /> },
  { path: '/admin/trends/tags', element: <AdminTrends /> },
  { path: '/admin/tags', element: <AdminTags /> },
  { path: '/admin/custom_emojis', element: <AdminCustomEmojis /> },
  { path: '/admin/email_subscriptions', element: <AdminEmailSubscriptions /> },
  {
    path: '/admin/email_subscriptions/accounts/:id',
    element: <AdminEmailSubscriptionAccount />,
  },
  { path: '/admin/terms_of_service', element: <AdminTermsOfServiceIndex /> },
  { path: '/admin/terms_of_service/draft', element: <AdminTermsOfServiceDraft /> },
  { path: '/admin/terms_of_service/history', element: <AdminTermsOfServiceHistory /> },
  { path: '/admin/terms_of_service/generate', element: <AdminTermsOfServiceGenerate /> },
  { path: '/admin/terms_of_service/:id/preview', element: <AdminTermsOfServicePreview /> },
  { path: '/admin/action_logs', element: <AdminActionLogs /> },
  { path: '/admin/disputes/appeals', element: <AdminAppeals /> },
  { path: '/admin/warning_presets', element: <AdminWarningPresets /> },
  { path: '/admin/username_blocks', element: <AdminUsernameBlocks /> },
  { path: '/admin/accounts/:id/statuses', element: <AdminAccountStatuses /> },
  { path: '/admin/accounts/:id/statuses/:statusId', element: <AdminAccountStatusDetail /> },
  { path: '/admin/accounts/:id/relationships', element: <AdminRelationships /> },
  // Server administration, at Mastodon's admin paths.
  { path: '/admin/settings', element: <AdminSettings /> },
  { path: '/admin/settings/:page', element: <AdminSettings /> },
  { path: '/admin/rules', element: <AdminRules /> },
  { path: '/admin/roles', element: <AdminRoles /> },
  { path: '/admin/announcements', element: <AdminAnnouncements /> },
  { path: '/admin/ads', element: <AdminAds /> },
  { path: '/admin/ads/new', element: <AdminAdEdit /> },
  { path: '/admin/ads/:id/edit', element: <AdminAdEdit /> },
  { path: '/admin/instances', element: <AdminInstances /> },
  { path: '/admin/instances/:domain', element: <AdminInstanceDetail /> },
  { path: '/admin/relays', element: <AdminRelays /> },
  { path: '/admin/fasp/providers', element: <AdminFaspProviders /> },
  { path: '/admin/fasp/providers/:id/edit', element: <AdminFaspProviderEdit /> },
  // Where a provider's registration answer sends the administrator.
  { path: '/admin/fasp/providers/:id/registration/new', element: <AdminFaspRegistration /> },
  { path: '/admin/fasp/debug/callbacks', element: <AdminFaspDebugCallbacks /> },
  { path: '/admin/invites', element: <AdminInvites /> },
  { path: '/admin/webhooks', element: <AdminWebhooks /> },
  { path: '/admin/follow_recommendations', element: <AdminFollowRecommendations /> },
  { path: '/admin/software_updates', element: <AdminSoftwareUpdates /> },
  { path: '/admin/server_checks', element: <AdminServerChecks /> },
  { path: '/admin/moderation_subscriptions', element: <AdminModerationSubscriptions /> },
  { path: '/admin/moderation_subscriptions/logs', element: <AdminModerationSubscriptionLogs /> },
  { path: '/admin/moderation_subscriptions/:id', element: <AdminModerationSubscriptionDetail /> },
  { path: '/admin/moderation_suggestions', element: <AdminModerationSuggestions /> },
  // Strikes and appeals, at Mastodon's paths, which its moderation warning
  // notifications and emails link to.
  { path: '/disputes/strikes', element: <Strikes /> },
  { path: '/disputes/strikes/:id', element: <StrikeDetail /> },
  { path: '/:acct', element: <Profile /> },
  // Static second segments outrank the dynamic `:id` thread route, so these
  // win over `/:acct/:id` (status ids are numeric and never collide).
  // The profile's tabs, at Mastodon's paths.
  { path: '/:acct/with_replies', element: <Profile /> },
  { path: '/:acct/media', element: <Profile /> },
  { path: '/:acct/featured', element: <Profile /> },
  { path: '/:acct/tagged/:tagged', element: <Profile /> },
  { path: '/:acct/search', element: <ProfileSearch /> },
  { path: '/:acct/followers', element: <AccountList /> },
  { path: '/:acct/following', element: <AccountList /> },
  { path: '/:acct/:id', element: <StatusThread /> },
  // Three segments, so these never compete with `/:acct/:id` above.
  { path: '/:acct/:id/favourites', element: <StatusReactions /> },
  { path: '/:acct/:id/reblogs', element: <StatusReactions /> },
  { path: '/:acct/:id/history', element: <StatusHistory /> },
  { path: '*', element: <Home /> },
]

// The compose modal renders posts (a quote's preview, a reply's parent) whose
// links and click handlers need the router, so it mounts inside it.
function Root() {
  return (
    <ConfirmProvider>
      <ComposeModalProvider>
        <InteractionDialogProvider>
          <SiteBackground />
          <NavigationScroll />
          <NotificationsStream />
          <MessagesStream />
          <KeyboardShortcuts />
          <CommandPalette />
          <TermsOfServiceInterstitial />
          {/* On a phone, clear of the tab bar (`--tab-bar-height`, styles.css)
              and, for one shown at the top, of the status bar. */}
          <Toaster
            mobileOffset={{
              top: 'calc(env(safe-area-inset-top) + 16px)',
              bottom: 'calc(var(--tab-bar-height) + 16px)',
            }}
          />
        </InteractionDialogProvider>
      </ComposeModalProvider>
    </ConfirmProvider>
  )
}

const router = createBrowserRouter([{ element: <Root />, children: routes }])

// Signed in on the account pages but not here (after single sign-on, say):
// the web app signs itself in, leaving this page for a moment.
const resuming = resumeSession()

// The interface language's messages load before the first render, so the
// page never paints in English on its way to another language.
void bootLocale().then(({ locale, messages }) => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <LocaleProvider initial={locale} initialMessages={messages}>
        <ThemeProvider defaultTheme="system" storageKey="eunha-theme">
          <RouterProvider router={router} />
        </ThemeProvider>
      </LocaleProvider>
    </StrictMode>,
  )
  // A sign-in the server stopped taking was just dropped (`forgetToken`): say
  // so, in the page's language, unless the page is signing in again.
  void resuming.then((leaving) => {
    const acct = leaving ? null : takeSignedOutAccount()
    if (acct) {
      toast(t(
        { id: 'eunha.auth.signed_out_notice', defaultMessage: '@{acct} was signed out on this browser. Sign in again to go on.' },
        { acct },
      ))
    }
  })
})
