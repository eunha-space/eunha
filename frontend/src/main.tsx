// First, to catch the browser's offer to install, which comes early.
import '@/lib/install.ts'
import { StrictMode, type ComponentProps, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { navigateOverOverlays } from '@/hooks/use-back-dismiss.ts'
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router-dom'
import { SiteBackground } from '@/components/site-background.tsx'
import Home from './pages/Home.tsx'
import Callback from './pages/Callback.tsx'
import Profile from './pages/Profile.tsx'
import StatusThread from './pages/StatusThread.tsx'
import Notifications from './pages/Notifications.tsx'
import SearchPage from './pages/Search.tsx'
import TagTimeline from './pages/TagTimeline.tsx'
import Messages from './pages/Messages.tsx'
import MessageWith from './pages/MessageWith.tsx'
import Explore from './pages/Explore.tsx'
import About from './pages/About.tsx'
import { TermsOfServiceInterstitial } from './components/terms-of-service-interstitial.tsx'
import { ThemeProvider } from './components/theme-provider.tsx'
import { bootLocale, LocaleProvider, t } from './i18n.tsx'
import { ComposeModalProvider } from './components/compose-modal.tsx'
import { ConfirmProvider } from './components/confirm.tsx'
import { KeyboardShortcuts } from '@/components/keyboard-shortcuts.tsx'
import { CommandPaletteKey } from '@/components/command-palette-key.tsx'
import { InteractionDialogProvider } from './components/interaction-dialog.tsx'
import { toast } from 'sonner'
import { Toaster } from './components/ui/sonner.tsx'
import { getToken, resumeSession, takeSignedOutAccount } from './auth.ts'
import { loadMe } from './me.ts'
import { preloadTabs } from './preload-tabs.ts'
import { loadReadingPreferences } from './reading-preferences.ts'
import { NavigationScroll } from './components/navigation-scroll.tsx'
import { NotificationsStream } from './components/notifications-stream.tsx'
import { MessagesStream } from './components/messages-stream.tsx'
import { NewMessageProvider } from './components/new-message.tsx'
import { fetchLater, lazyPage } from '@/lib/lazy-page.ts'
import { openForHost } from '@/lib/host.ts'
import { animatePageChanges } from '@/lib/page-change.ts'
import { HostState } from '@/components/host-state.tsx'
import './styles.css'
// After the styles, so the page's ground can be read at once.
import '@/lib/system-bars.ts'
import '@/lib/keyboard.ts'
import '@/lib/phone-text.ts'
import '@/lib/keyboard-glide.ts'

// Warm the current-user id cache for edit/delete controls, and fetch how the
// account wants posts shown. Switching accounts reloads the page, so each
// account's preferences are loaded afresh.
const token = getToken()
if (token) {
  void loadMe(token)
  void loadReadingPreferences(token)
}

// The pages a visit seldom opens first come in a file of their own, fetched
// once the page that was opened is there (pages/occasional.ts).
type OccasionalPages = typeof import('./pages/occasional.ts')
const occasionalPages = () => import('./pages/occasional.ts')
const occasionalPage = <Name extends keyof OccasionalPages>(name: Name) =>
  lazyPage<ComponentProps<OccasionalPages[Name]>>(() =>
    occasionalPages().then((pages) => pages[name] as ComponentType<ComponentProps<OccasionalPages[Name]>>),
  )
const AccountList = occasionalPage('AccountList')
const Applications = occasionalPage('Applications')
const AuthorizeInteraction = occasionalPage('AuthorizeInteraction')
const BlockedAccounts = occasionalPage('BlockedAccounts')
const Collections = occasionalPage('Collections')
const DomainBlocks = occasionalPage('DomainBlocks')
const EditApplication = occasionalPage('EditApplication')
const Filters = occasionalPage('Filters')
const FollowRequests = occasionalPage('FollowRequests')
const FollowedTags = occasionalPage('FollowedTags')
const ImportExport = occasionalPage('ImportExport')
const InviteTree = occasionalPage('InviteTree')
const Invites = occasionalPage('Invites')
const Lists = occasionalPage('Lists')
const NewApplication = occasionalPage('NewApplication')
const NotificationGroup = occasionalPage('NotificationGroup')
const NotificationRequests = occasionalPage('NotificationRequests')
const OnboardingProfile = occasionalPage('OnboardingProfile')
const PrivacyPolicy = occasionalPage('PrivacyPolicy')
const ProfileSearch = occasionalPage('ProfileSearch')
const Saved = occasionalPage('Saved')
const ScheduledStatuses = occasionalPage('ScheduledStatuses')
const Settings = occasionalPage('Settings')
const SettingsIndex = occasionalPage('SettingsIndex')
const Share = occasionalPage('Share')
const SignUpForm = occasionalPage('SignUpForm')
const Start = occasionalPage('Start')
const StatusHistory = occasionalPage('StatusHistory')
const StatusReactions = occasionalPage('StatusReactions')
const StrikeDetail = occasionalPage('StrikeDetail')
const Strikes = occasionalPage('Strikes')
const TermsOfService = occasionalPage('TermsOfService')

// The moderation and administration pages come in a file of their own, with the
// first of them opened (pages/admin/pages.ts).
type AdminPages = typeof import('./pages/admin/pages.ts')
const adminPage = (name: keyof AdminPages) =>
  lazyPage(() => import('./pages/admin/pages.ts').then((pages): ComponentType => pages[name]))
const AdminIndex = adminPage('AdminIndex')
const AdminDashboard = adminPage('AdminDashboard')
const AdminReports = adminPage('AdminReports')
const AdminReportDetail = adminPage('AdminReportDetail')
const AdminAccounts = adminPage('AdminAccounts')
const AdminAccountDetail = adminPage('AdminAccountDetail')
const AdminDomainBlocks = adminPage('AdminDomainBlocks')
const AdminDomainAllows = adminPage('AdminDomainAllows')
const AdminIpBlocks = adminPage('AdminIpBlocks')
const AdminEmailDomainBlocks = adminPage('AdminEmailDomainBlocks')
const AdminCanonicalEmailBlocks = adminPage('AdminCanonicalEmailBlocks')
const AdminTrends = adminPage('AdminTrends')
const AdminTags = adminPage('AdminTags')
const AdminCustomEmojis = adminPage('AdminCustomEmojis')
const AdminEmailSubscriptions = adminPage('AdminEmailSubscriptions')
const AdminEmailSubscriptionAccount = adminPage('AdminEmailSubscriptionAccount')
const AdminActionLogs = adminPage('AdminActionLogs')
const AdminAppeals = adminPage('AdminAppeals')
const AdminWarningPresets = adminPage('AdminWarningPresets')
const AdminUsernameBlocks = adminPage('AdminUsernameBlocks')
const AdminAccountStatuses = adminPage('AdminAccountStatuses')
const AdminAccountStatusDetail = adminPage('AdminAccountStatusDetail')
const AdminRelationships = adminPage('AdminRelationships')
const AdminSettings = adminPage('AdminSettings')
const AdminRules = adminPage('AdminRules')
const AdminRoles = adminPage('AdminRoles')
const AdminAnnouncements = adminPage('AdminAnnouncements')
const AdminAds = adminPage('AdminAds')
const AdminAdEdit = adminPage('AdminAdEdit')
const AdminAdReports = adminPage('AdminAdReports')
const AdminInstances = adminPage('AdminInstances')
const AdminInstanceDetail = adminPage('AdminInstanceDetail')
const AdminRelays = adminPage('AdminRelays')
const AdminInvites = adminPage('AdminInvites')
const AdminWebhooks = adminPage('AdminWebhooks')
const AdminFollowRecommendations = adminPage('AdminFollowRecommendations')
const AdminSoftwareUpdates = adminPage('AdminSoftwareUpdates')
const AdminServerChecks = adminPage('AdminServerChecks')
const AdminTermsOfServiceDraft = adminPage('AdminTermsOfServiceDraft')
const AdminTermsOfServiceGenerate = adminPage('AdminTermsOfServiceGenerate')
const AdminTermsOfServiceHistory = adminPage('AdminTermsOfServiceHistory')
const AdminTermsOfServiceIndex = adminPage('AdminTermsOfServiceIndex')
const AdminTermsOfServicePreview = adminPage('AdminTermsOfServicePreview')
const AdminFaspDebugCallbacks = adminPage('AdminFaspDebugCallbacks')
const AdminFaspProviderEdit = adminPage('AdminFaspProviderEdit')
const AdminFaspProviders = adminPage('AdminFaspProviders')
const AdminFaspRegistration = adminPage('AdminFaspRegistration')
const AdminModerationSubscriptionDetail = adminPage('AdminModerationSubscriptionDetail')
const AdminModerationSubscriptionLogs = adminPage('AdminModerationSubscriptionLogs')
const AdminModerationSubscriptions = adminPage('AdminModerationSubscriptions')
const AdminModerationSuggestions = adminPage('AdminModerationSuggestions')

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
  { path: '/notifications/groups/:id', element: <NotificationGroup /> },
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
  // Mastodon's Development page, at its paths.
  { path: '/settings/applications', element: <Applications /> },
  { path: '/settings/applications/new', element: <NewApplication /> },
  { path: '/settings/applications/:id', element: <EditApplication /> },
  { path: '/bookmarks', element: <Saved /> },
  { path: '/favourites', element: <Saved /> },
  { path: '/scheduled', element: <ScheduledStatuses /> },
  { path: '/messages', element: <Messages /> },
  // The conversation with one account, `@acct` as a profile's own path has it,
  // or with several, separated by commas.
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
  { path: '/admin/ads/reports', element: <AdminAdReports /> },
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
  { path: '/:acct/followers_you_know', element: <AccountList /> },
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
      <NewMessageProvider>
        <ComposeModalProvider>
          <InteractionDialogProvider>
            <SiteBackground />
            <NavigationScroll />
            <HostState />
            <NotificationsStream />
            <MessagesStream />
            <KeyboardShortcuts />
            <CommandPaletteKey />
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
      </NewMessageProvider>
    </ConfirmProvider>
  )
}

const router = createBrowserRouter([{ element: <Root />, children: routes }])
// THROWAWAY: draws every page late, as a very slow machine would.
{
  const subscribe = router.subscribe.bind(router)
  router.subscribe = (draw) => subscribe((...args) => void window.setTimeout(() => draw(...args), 300))
}
navigateOverOverlays(router)
// Before the changes are drawn, which the page is told of only as they are.
openForHost(routes, router)
animatePageChanges(router)
fetchLater(occasionalPages)
if (token) preloadTabs(token)

// Signed in on the account pages but not here (after single sign-on, say):
// the web app signs itself in, leaving this page for a moment.
const resuming = resumeSession()

// The page of something on another server is for members: the server names the
// page a visitor goes to instead, which links the original (src/web/redirect.rs).
const visitorsGoTo = token
  ? undefined
  : document.querySelector<HTMLMetaElement>('meta[name="visitors-go-to"]')?.content

// The interface language's messages load before the first render, so the
// page never paints in English on its way to another language.
void bootLocale().then(async ({ locale, messages }) => {
  if (visitorsGoTo) {
    // Nothing is drawn meanwhile, not even for one who is being signed in.
    if (!(await resuming.catch(() => false))) window.location.replace(visitorsGoTo)
    return
  }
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
