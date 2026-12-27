// Every moderation and administration page, which main.tsx fetches together
// when the first of them is opened: most members never see one.
export { default as AdminIndex } from './AdminIndex.tsx'
export { default as AdminDashboard } from './Dashboard.tsx'
export { default as AdminReports } from './Reports.tsx'
export { default as AdminReportDetail } from './ReportDetail.tsx'
export { default as AdminAccounts } from './Accounts.tsx'
export { default as AdminAccountDetail } from './AccountDetail.tsx'
export { default as AdminDomainBlocks } from './DomainBlocks.tsx'
export { default as AdminDomainAllows } from './DomainAllows.tsx'
export { default as AdminIpBlocks } from './IpBlocks.tsx'
export { default as AdminEmailDomainBlocks } from './EmailDomainBlocks.tsx'
export { default as AdminCanonicalEmailBlocks } from './CanonicalEmailBlocks.tsx'
export { default as AdminTrends } from './Trends.tsx'
export { default as AdminTags } from './Tags.tsx'
export { default as AdminCustomEmojis } from './CustomEmojis.tsx'
export { default as AdminEmailSubscriptions } from './EmailSubscriptions.tsx'
export { default as AdminEmailSubscriptionAccount } from './EmailSubscriptionAccount.tsx'
export { default as AdminActionLogs } from './ActionLogs.tsx'
export { default as AdminAppeals } from './Appeals.tsx'
export { default as AdminWarningPresets } from './WarningPresets.tsx'
export { default as AdminUsernameBlocks } from './UsernameBlocks.tsx'
export { default as AdminAccountStatuses } from './AccountStatuses.tsx'
export { default as AdminAccountStatusDetail } from './AccountStatusDetail.tsx'
export { default as AdminRelationships } from './Relationships.tsx'
export { default as AdminSettings } from './Settings.tsx'
export { default as AdminRules } from './Rules.tsx'
export { default as AdminRoles } from './Roles.tsx'
export { default as AdminAnnouncements } from './Announcements.tsx'
export { default as AdminAds } from './Ads.tsx'
export { default as AdminAdEdit } from './AdEdit.tsx'
export { default as AdminAdReports } from './AdReports.tsx'
export { default as AdminInstances } from './Instances.tsx'
export { default as AdminInstanceDetail } from './InstanceDetail.tsx'
export { default as AdminRelays } from './Relays.tsx'
export { default as AdminInvites } from './AdminInvites.tsx'
export { default as AdminWebhooks } from './Webhooks.tsx'
export { default as AdminFollowRecommendations } from './FollowRecommendations.tsx'
export { default as AdminSoftwareUpdates } from './SoftwareUpdates.tsx'
export { default as AdminServerChecks } from './ServerChecks.tsx'
export {
  AdminTermsOfServiceDraft,
  AdminTermsOfServiceGenerate,
  AdminTermsOfServiceHistory,
  AdminTermsOfServiceIndex,
  AdminTermsOfServicePreview,
} from './TermsOfService.tsx'
export {
  FaspDebugCallbacks as AdminFaspDebugCallbacks,
  FaspProviderEdit as AdminFaspProviderEdit,
  FaspProviders as AdminFaspProviders,
  FaspRegistration as AdminFaspRegistration,
} from './Fasp.tsx'
export {
  ModerationSubscriptionDetail as AdminModerationSubscriptionDetail,
  ModerationSubscriptionLogs as AdminModerationSubscriptionLogs,
  ModerationSubscriptions as AdminModerationSubscriptions,
  ModerationSuggestions as AdminModerationSuggestions,
} from './ModerationSubscriptions.tsx'
