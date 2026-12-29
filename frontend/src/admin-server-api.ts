// The server administration Mastodon has only as server-rendered admin pages
// (`Admin::SettingsController`, rules, roles, announcements, instances,
// relays, invites, webhooks, follow recommendations, software updates and the
// dashboard), as eunha serves it under `/api/v1/admin/`. Kept apart from
// `admin-api.ts`, which is Mastodon's own admin API, over the same transport.
import { AdminApiError, json, query, request, type ActionLog, type Account, type Measure, type Permission } from './admin-api.ts'
import { INVITES_CHANGED } from './eunha-api.ts'

// ── Server settings ─────────────────────────────────────────────────────────

/** `SiteUpload`, as the settings show an uploaded image. */
export interface SiteUpload {
  id: string
  var: string
  url: string | null
  content_type: string | null
  file_size: number | null
  blurhash: string | null
  meta: { width?: number; height?: number } | null
  updated_at: string
}

/**
 * `Form::AdminSettings`: every key, as saved or as defaulted.
 */
export interface AdminSettings {
  site_contact_username: string
  site_contact_email: string
  site_title: string
  site_short_description: string
  site_extended_description: string
  site_terms: string
  registrations_mode: 'open' | 'approved' | 'none'
  closed_registrations_message: string
  bootstrap_timeline_accounts: string
  local_suggestions_only: boolean
  theme: string
  activity_api_enabled: boolean
  peers_api_enabled: boolean
  preview_sensitive_media: boolean
  custom_css: string
  profile_directory: boolean
  thumbnail: SiteUpload | null
  thumbnail_description: string
  mascot: SiteUpload | null
  /** eunha's own: drawn behind every page, as the `background_*` keys say. */
  background: SiteUpload | null
  background_dark: SiteUpload | null
  background_portrait: SiteUpload | null
  background_fit: 'cover' | 'contain' | 'tile' | 'stretch' | 'original'
  /** `x,y`, percent from the picture's left and top edges. */
  background_focal_point: string
  background_tile_width: number | null
  /** `#rrggbb`, or blank for the page's own colour. */
  background_fill: string
  background_fade: number
  /** Blank: the same as `background_fade`. */
  background_dark_fade: number | null
  background_blur: number
  background_phones: 'none' | 'drawer'
  trends: boolean
  trendable_by_default: boolean
  /** eunha's own: everyday words such as #art do not trend. */
  skip_generic_hashtags: boolean
  show_domain_blocks: 'disabled' | 'users' | 'all'
  show_domain_blocks_rationale: 'disabled' | 'users' | 'all'
  allow_referrer_origin: boolean
  noindex: boolean
  require_invite_text: boolean
  media_cache_retention_period: number | null
  content_cache_retention_period: number | null
  backups_retention_period: number | null
  status_page_url: string
  captcha_enabled: boolean
  opt_in_server_directory: boolean
  opt_in_server_recommendation: boolean
  postpone_confirmation_emails: boolean
  welcome_email: boolean
  /** One of eunha's palettes, or `custom` for `accent_color`. */
  theme_color: string
  /** eunha's own (`site_look`): `#rrggbb`, or blank. */
  accent_color: string
  background_color: string
  background_color_dark: string
  font_family: 'default' | 'serif' | 'rounded' | 'mono'
  /** One link a line, `Label | https://…`. */
  sidebar_links: string
  custom_robots: string
  override_robots: boolean
  app_icon: SiteUpload | null
  favicon: SiteUpload | null
  min_age: number | null
  local_live_feed_access: string
  remote_live_feed_access: string
  local_topic_feed_access: string
  remote_topic_feed_access: string
  landing_page: string
  email_footer_text: string
}

export function getAdminSettings(token: string) {
  return json<AdminSettings>(token, 'GET', '/api/v1/admin/settings')
}

/**
 * Save the keys given, and only those, as one settings page posts its own.
 * Files go in a multipart body; everything else is sent as text the way the
 * form sends it, booleans as `1` and `0`.
 */
export function updateAdminSettings(
  token: string,
  values: Record<string, string | number | boolean | null | File>,
) {
  const body = new FormData()
  for (const [key, value] of Object.entries(values)) {
    if (value instanceof File) body.append(key, value)
    else if (typeof value === 'boolean') body.append(key, value ? '1' : '0')
    else body.append(key, value === null ? '' : String(value))
  }
  return json<AdminSettings>(token, 'PATCH', '/api/v1/admin/settings', body)
}

export function deleteSiteUpload(token: string, id: string) {
  return json<Record<string, never>>(token, 'DELETE', `/api/v1/admin/site_uploads/${id}`)
}

// ── Rules ───────────────────────────────────────────────────────────────────

export interface AdminRuleTranslation {
  id: string
  language: string
  text: string
  hint: string
}

export interface AdminRule {
  id: string
  text: string
  hint: string
  priority: number
  translations: AdminRuleTranslation[]
  created_at: string
  updated_at: string
}

/** A rule's form: `translations_attributes` as Rails' nested attributes. */
export interface RuleParams {
  text: string
  hint: string
  translations_attributes: {
    id?: string
    language: string
    text: string
    hint: string
    _destroy?: boolean
  }[]
}

export function listRules(token: string) {
  return json<AdminRule[]>(token, 'GET', '/api/v1/admin/rules')
}

export function createRule(token: string, params: RuleParams) {
  return json<AdminRule>(token, 'POST', '/api/v1/admin/rules', params)
}

export function updateRule(token: string, id: string, params: RuleParams) {
  return json<AdminRule>(token, 'PATCH', `/api/v1/admin/rules/${id}`, params)
}

export function deleteRule(token: string, id: string) {
  return json<Record<string, never>>(token, 'DELETE', `/api/v1/admin/rules/${id}`)
}

/** `move_up` or `move_down`, answered with the rules in their new order. */
export function moveRule(token: string, id: string, direction: 'move_up' | 'move_down') {
  return json<AdminRule[]>(token, 'POST', `/api/v1/admin/rules/${id}/${direction}`)
}

// ── Roles ───────────────────────────────────────────────────────────────────

/** The id of `UserRole.everyone`. */
export const EVERYONE_ROLE_ID = '-99'

export interface AdminRole {
  id: string
  name: string
  /** The computed permissions, as `REST::RoleSerializer` sends them. */
  permissions: string
  color: string
  highlighted: boolean
  collection_limit: number
  position: number
  require_2fa: boolean
  /** The role's own permissions, by name. */
  permissions_as_keys: Permission[]
  everyone: boolean
  users_count: number
  can_update: boolean
  can_destroy: boolean
  created_at: string
  updated_at: string
}

export interface RoleParams {
  name?: string
  color?: string
  highlighted?: boolean
  position?: number
  require_2fa?: boolean
  collection_limit?: number
  permissions_as_keys?: Permission[]
}

/** `UserRole.assignable`, lowest first; the everyone role is fetched apart. */
export function listRoles(token: string) {
  return json<AdminRole[]>(token, 'GET', '/api/v1/admin/roles')
}

export function getRole(token: string, id: string) {
  return json<AdminRole>(token, 'GET', `/api/v1/admin/roles/${id}`)
}

export function createRole(token: string, params: RoleParams) {
  return json<AdminRole>(token, 'POST', '/api/v1/admin/roles', params)
}

export function updateRole(token: string, id: string, params: RoleParams) {
  return json<AdminRole>(token, 'PATCH', `/api/v1/admin/roles/${id}`, params)
}

export function deleteRole(token: string, id: string) {
  return json<Record<string, never>>(token, 'DELETE', `/api/v1/admin/roles/${id}`)
}

// ── Announcements ───────────────────────────────────────────────────────────

export interface AdminAnnouncement {
  id: string
  text: string
  content: string
  published: boolean
  published_at: string | null
  scheduled_at: string | null
  starts_at: string | null
  ends_at: string | null
  all_day: boolean
  notification_sent_at: string | null
  created_at: string
  updated_at: string
}

export interface AnnouncementParams {
  text: string
  scheduled_at: string
  starts_at: string
  ends_at: string
  all_day: boolean
}

export function listAnnouncements(token: string, filter?: 'published' | 'unpublished') {
  const q = filter ? `?${filter}=1` : ''
  return json<AdminAnnouncement[]>(token, 'GET', `/api/v1/admin/announcements${q}`)
}

export function createAnnouncement(token: string, params: AnnouncementParams) {
  return json<AdminAnnouncement>(token, 'POST', '/api/v1/admin/announcements', params)
}

export function updateAnnouncement(token: string, id: string, params: AnnouncementParams) {
  return json<AdminAnnouncement>(token, 'PATCH', `/api/v1/admin/announcements/${id}`, params)
}

export function deleteAnnouncement(token: string, id: string) {
  return json<Record<string, never>>(token, 'DELETE', `/api/v1/admin/announcements/${id}`)
}

export function setAnnouncementPublished(token: string, id: string, published: boolean) {
  return json<AdminAnnouncement>(
    token,
    'POST',
    `/api/v1/admin/announcements/${id}/${published ? 'publish' : 'unpublish'}`,
  )
}

export function previewAnnouncement(token: string, id: string) {
  return json<{ announcement: AdminAnnouncement; user_count: number }>(
    token,
    'GET',
    `/api/v1/admin/announcements/${id}/preview`,
  )
}

export function testAnnouncement(token: string, id: string) {
  return json<Record<string, never>>(token, 'POST', `/api/v1/admin/announcements/${id}/test`)
}

// ── Instances ───────────────────────────────────────────────────────────────

export interface AdminInstance {
  domain: string
  accounts_count: number
  domain_block: {
    id: string
    severity: 'silence' | 'suspend' | 'noop'
    reject_media: boolean
    reject_reports: boolean
    private_comment: string | null
    public_comment: string | null
    obfuscate: boolean
  } | null
  domain_allow: { id: string; created_at: string } | null
  unavailable: boolean
  unavailable_since: string | null
  failure_days: number | null
}

export interface InstanceNote {
  id: string
  content: string
  account: Account | null
  created_at: string
}

export interface AdminInstanceDetail extends AdminInstance {
  persisted: boolean
  purgeable: boolean
  availability: { date: string; failing: boolean }[]
  exhausted_deliveries_days: string[]
  moderation_notes: InstanceNote[]
  moderation?: SuggestionTarget | null
  moderation_subscription?: SubscriptionRef | null
}

export interface InstanceFilters {
  limited?: boolean
  by_domain?: string
  availability?: 'failing' | 'unavailable'
  page?: number
}

export function listInstances(token: string, filters: InstanceFilters) {
  return json<AdminInstance[]>(
    token,
    'GET',
    `/api/v1/admin/instances${query({ ...filters, limited: filters.limited ? '1' : undefined })}`,
  )
}

export function getInstance(token: string, domain: string) {
  return json<AdminInstanceDetail>(
    token,
    'GET',
    `/api/v1/admin/instances/${encodeURIComponent(domain)}`,
  )
}

export function instanceDeliveryAction(
  token: string,
  domain: string,
  action: 'clear_delivery_errors' | 'restart_delivery' | 'stop_delivery',
) {
  return json<AdminInstanceDetail>(
    token,
    'POST',
    `/api/v1/admin/instances/${encodeURIComponent(domain)}/${action}`,
  )
}

export function purgeInstance(token: string, domain: string) {
  return json<Record<string, never>>(
    token,
    'DELETE',
    `/api/v1/admin/instances/${encodeURIComponent(domain)}`,
  )
}

export function createInstanceNote(token: string, domain: string, content: string) {
  return json<AdminInstanceDetail>(
    token,
    'POST',
    `/api/v1/admin/instances/${encodeURIComponent(domain)}/moderation_notes`,
    { content },
  )
}

export function deleteInstanceNote(token: string, domain: string, id: string) {
  return json<Record<string, never>>(
    token,
    'DELETE',
    `/api/v1/admin/instances/${encodeURIComponent(domain)}/moderation_notes/${id}`,
  )
}

/** The instance measures of Mastodon's admin API, for one domain. */
export function getInstanceMeasures(
  token: string,
  domain: string,
  keys: string[],
  startAt: string,
  endAt: string,
) {
  const params: Record<string, unknown> = { keys, start_at: startAt, end_at: endAt }
  for (const key of keys) params[key] = { domain }
  return json<Measure[]>(token, 'POST', '/api/v1/admin/measures', params)
}

/** Download a CSV export as a file. */
export async function downloadExport(token: string, kind: 'domain_blocks' | 'domain_allows') {
  const res = await request(token, 'GET', `/api/v1/admin/export_${kind}/export`)
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${kind}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

export interface ImportedDomainBlock {
  domain: string
  severity: 'silence' | 'suspend' | 'noop'
  reject_media: boolean
  reject_reports: boolean
  private_comment: string
  public_comment: string | null
  obfuscate: boolean
}

export function importDomainBlocks(token: string, file: File) {
  const body = new FormData()
  body.append('data', file)
  return json<{ domain_blocks: ImportedDomainBlock[]; warning_domains: string[]; errors: string[] }>(
    token,
    'POST',
    '/api/v1/admin/export_domain_blocks/import',
    body,
  )
}

export function importDomainAllows(token: string, file: File) {
  const body = new FormData()
  body.append('data', file)
  return json<string[]>(token, 'POST', '/api/v1/admin/export_domain_allows/import', body)
}

// ── Relays ──────────────────────────────────────────────────────────────────

export interface AdminRelay {
  id: string
  /** The relay actor's id. */
  uri: string
  inbox_url: string
  account_id: string
  /** The relay actor's display name. */
  display_name: string
  direction: 'bidirectional' | 'broadcast'
  /** Only members who opt in have their posts sent to it. */
  requires_opt_in: boolean
  state: 'idle' | 'pending' | 'accepted' | 'rejected'
  enabled: boolean
  follow_activity_id: string | null
  created_at: string
  updated_at: string
}

export function listRelays(token: string) {
  return json<AdminRelay[]>(token, 'GET', '/api/v1/admin/relays')
}

export function createRelay(
  token: string,
  relay: { acct: string; direction: AdminRelay['direction']; requires_opt_in: boolean },
) {
  return json<AdminRelay>(token, 'POST', '/api/v1/admin/relays', relay)
}

export function setRelayEnabled(token: string, id: string, enabled: boolean) {
  return json<AdminRelay>(
    token,
    'POST',
    `/api/v1/admin/relays/${id}/${enabled ? 'enable' : 'disable'}`,
  )
}

export function deleteRelay(token: string, id: string) {
  return json<Record<string, never>>(token, 'DELETE', `/api/v1/admin/relays/${id}`)
}

// ── Fediverse Auxiliary Service Providers ──────────────────────────────────

/** `Fasp::Capability`. */
export interface FaspCapability {
  id: string
  version: string
  enabled: boolean
}

export interface AdminFaspProvider {
  id: string
  name: string
  base_url: string
  confirmed: boolean
  sign_in_url: string | null
  remote_identifier: string
  capabilities: FaspCapability[]
  privacy_policy: unknown
  contact_email: string | null
  fediverse_account: string | null
  provider_public_key_fingerprint: string | null
  delivery_last_failed_at: string | null
  created_at: string
  updated_at: string
}

export interface AdminFaspDebugCallback {
  id: string
  provider: { id: string; name: string; base_url: string }
  ip: string
  request_body: string
  created_at: string
}

// ── Server health ────────────────────────────────────────────────────────

export type ServerCheckCategory =
  | 'critical'
  | 'warning'
  | 'suggestion'
  | 'error'
  | 'unprocessed'
  | 'completed'
  | 'ignored'

export interface ServerCheck {
  key: string
  category: ServerCheckCategory
  ignored: boolean
  title: string
  lead: string | null
  setup_url: string | null
  checked_at: string | null
}

export function listServerChecks(token: string) {
  return json<ServerCheck[]>(token, 'GET', '/api/v1/admin/server_checks')
}

export function setServerCheckIgnored(token: string, key: string, ignored: boolean) {
  return json<object>(
    token,
    ignored ? 'POST' : 'DELETE',
    `/api/v1/admin/server_checks/${encodeURIComponent(key)}/ignore`,
  )
}

// ── Moderation subscriptions ─────────────────────────────────────────────

export type ApplyConditions = 'never' | 'safely' | 'always'
export type ListAction = 'accept' | 'reject'
export type AdvisoryAction = 'accept' | 'reject' | 'limit'
export type SuggestionAction = AdvisoryAction | 'retract'

export interface ModerationSubscription {
  id: string
  name: string | null
  url: string
  priority: number | null
  type: 'csv_list' | 'json'
  list_action: ListAction | null
  apply_conditions: ApplyConditions
  retract_automatically: boolean
  override_unattributed: boolean
  last_synced_at: string | null
  created_at: string
  /** Set in the server's configuration, so it cannot be deleted here. */
  declared: boolean
}

export interface ModerationSubscriptionForm {
  name: string
  url: string
  type: 'csv_list' | 'json'
  priority: number
  list_action: ListAction | ''
  apply_conditions: ApplyConditions
  retract_automatically: boolean
  override_unattributed: boolean
}

/** What is at a URL, before subscribing to it. */
export interface ModerationSubscriptionPreflight {
  url: string
  /** Only a guess when there is an `error`. */
  type: 'csv_list' | 'json'
  name: string | null
  entries_count: number | null
  error: 'unable_to_fetch' | 'incompatible_format' | 'incompatible_json' | 'invalid_json' | null
}

export interface SubscriptionRef {
  id: string
  name: string | null
}

export interface SuggestionTarget {
  target_type: 'domain'
  target_key: string
  current_state: AdvisoryAction
  /** Whether someone here follows an account there, or is followed by one. */
  has_follows: boolean
  suggestions: {
    id: string
    action: SuggestionAction
    state: 'new' | 'mailed' | 'applied' | 'dismissed'
    subscription: SubscriptionRef | null
  }[]
  advisories: {
    action: AdvisoryAction
    subscription: SubscriptionRef
    /** Why, in the list's own words. */
    comment: string | null
    /** What the FIRES labels it gives are called. */
    labels: string[]
  }[]
}

export type ApplyResult =
  | 'applied'
  | 'retracted'
  | 'unable_to_apply'
  | 'downgrade_confirmation_required'
  | 'reject_confirmation_required'

let listsProbe: Promise<boolean> | null = null

/** Whether the `moderation_subscriptions` feature is on: 404 while it is off. */
export function moderationSubscriptionsEnabled(token: string): Promise<boolean> {
  listsProbe ??= request(token, 'GET', '/api/v1/admin/moderation_subscriptions').then(
    () => true,
    () => false,
  )
  return listsProbe
}

const SUBSCRIPTIONS = '/api/v1/admin/moderation_subscriptions'

export function listModerationSubscriptions(token: string) {
  return json<ModerationSubscription[]>(token, 'GET', SUBSCRIPTIONS)
}

export function getModerationSubscription(token: string, id: string, page = 1) {
  return json<{
    subscription: ModerationSubscription
    advisories: {
      id: string
      target_key: string
      action: AdvisoryAction
      comment: string | null
      labels: string[]
    }[]
    advisories_count: number
    page_size: number
  }>(token, 'GET', `${SUBSCRIPTIONS}/${id}?page=${page}`)
}

export function preflightModerationSubscription(token: string, url: string) {
  return json<ModerationSubscriptionPreflight>(token, 'POST', `${SUBSCRIPTIONS}/preflight`, { url })
}

export function createModerationSubscription(token: string, form: ModerationSubscriptionForm) {
  return json<ModerationSubscription>(token, 'POST', SUBSCRIPTIONS, form)
}

export function updateModerationSubscription(
  token: string,
  id: string,
  form: ModerationSubscriptionForm,
) {
  return json<ModerationSubscription>(token, 'PATCH', `${SUBSCRIPTIONS}/${id}`, form)
}

export function deleteModerationSubscription(token: string, id: string) {
  return json<object>(token, 'DELETE', `${SUBSCRIPTIONS}/${id}`)
}

export function listModerationSubscriptionLogs(token: string, page = 1) {
  return json<ActionLog[]>(token, 'GET', `${SUBSCRIPTIONS}/logs?page=${page}`)
}

export function listModerationSuggestions(token: string) {
  return json<SuggestionTarget[]>(token, 'GET', '/api/v1/admin/moderation_suggestions')
}

export function dismissModerationSuggestion(token: string, id: string) {
  return json<object>(token, 'DELETE', `/api/v1/admin/moderation_suggestions/${id}`)
}

export function applyModerationSuggestion(
  token: string,
  id: string,
  confirmations: { confirm?: boolean; confirm_downgrade?: boolean } = {},
) {
  return json<{ result: ApplyResult; target_key: string }>(
    token,
    'POST',
    `/api/v1/admin/moderation_suggestions/${id}/apply`,
    confirmations,
  )
}

/** How many suggestions go in one request, so a long list does not time out. */
const APPLIED_AT_ONCE = 100

/** Applies these suggestions together, and says how many it did. */
export async function applyModerationSuggestions(
  token: string,
  ids: string[],
  breakFollows: boolean,
): Promise<number> {
  let applied = 0
  for (let start = 0; start < ids.length; start += APPLIED_AT_ONCE) {
    const done = await json<{ applied: number }>(
      token,
      'POST',
      '/api/v1/admin/moderation_suggestions/apply',
      { ids: ids.slice(start, start + APPLIED_AT_ONCE), break_follows: breakFollows },
    )
    applied += done.applied
  }
  return applied
}

let hostedProbe: Promise<boolean> | null = null

/**
 * Whether a hosting service (Eunha Space) runs the instance, which the
 * Server health endpoint says by answering 404 to anyone signed in. Its
 * administrators are then shown nothing about the server itself. Asked once
 * per page load.
 */
export function instanceHosted(token: string): Promise<boolean> {
  hostedProbe ??= request(token, 'GET', '/api/v1/admin/server_checks').then(
    () => false,
    (e) => e instanceof AdminApiError && e.status === 404,
  )
  return hostedProbe
}

let faspProbe: Promise<boolean> | null = null

/**
 * Whether the instance has the experimental `fasp` feature on, which the
 * FASP endpoints say by answering at all: 404 while it is off. Asked once per
 * page load, and only of a role that may manage federation.
 */
export function faspEnabled(token: string): Promise<boolean> {
  faspProbe ??= request(token, 'GET', '/api/v1/admin/fasp/providers').then(
    () => true,
    () => false,
  )
  return faspProbe
}

export function listFaspProviders(token: string) {
  return json<AdminFaspProvider[]>(token, 'GET', '/api/v1/admin/fasp/providers')
}

export function getFaspProvider(token: string, id: string) {
  return json<AdminFaspProvider>(token, 'GET', `/api/v1/admin/fasp/providers/${id}`)
}

export function updateFaspCapabilities(token: string, id: string, capabilities: FaspCapability[]) {
  return json<AdminFaspProvider>(token, 'PUT', `/api/v1/admin/fasp/providers/${id}`, {
    capabilities,
  })
}

export function deleteFaspProvider(token: string, id: string) {
  return json<Record<string, never>>(token, 'DELETE', `/api/v1/admin/fasp/providers/${id}`)
}

export function confirmFaspRegistration(token: string, id: string) {
  return json<AdminFaspProvider>(token, 'POST', `/api/v1/admin/fasp/providers/${id}/registration`)
}

export function performFaspDebugCall(token: string, id: string) {
  return json<Record<string, never>>(
    token,
    'POST',
    `/api/v1/admin/fasp/providers/${id}/debug_calls`,
  )
}

export function listFaspDebugCallbacks(token: string) {
  return json<AdminFaspDebugCallback[]>(token, 'GET', '/api/v1/admin/fasp/debug/callbacks')
}

export function deleteFaspDebugCallback(token: string, id: string) {
  return json<Record<string, never>>(token, 'DELETE', `/api/v1/admin/fasp/debug/callbacks/${id}`)
}

// ── Webhooks ────────────────────────────────────────────────────────────────

/** `Webhook::EVENTS`, with the permission each needs. */
export const WEBHOOK_EVENTS: { event: string; permission: Permission }[] = [
  { event: 'account.approved', permission: 'manage_users' },
  { event: 'account.created', permission: 'manage_users' },
  { event: 'account.updated', permission: 'manage_users' },
  { event: 'report.created', permission: 'manage_reports' },
  { event: 'report.updated', permission: 'manage_reports' },
  { event: 'status.created', permission: 'view_devops' },
  { event: 'status.updated', permission: 'view_devops' },
]

export interface AdminWebhook {
  id: string
  url: string
  events: string[]
  template: string | null
  enabled: boolean
  secret: string
  can_update: boolean
  created_at: string
  updated_at: string
}

export interface WebhookParams {
  url: string
  events: string[]
  template: string
}

export function listWebhooks(token: string) {
  return json<AdminWebhook[]>(token, 'GET', '/api/v1/admin/webhooks')
}

export function createWebhook(token: string, params: WebhookParams) {
  return json<AdminWebhook>(token, 'POST', '/api/v1/admin/webhooks', params)
}

export function updateWebhook(token: string, id: string, params: WebhookParams) {
  return json<AdminWebhook>(token, 'PATCH', `/api/v1/admin/webhooks/${id}`, params)
}

export function deleteWebhook(token: string, id: string) {
  return json<Record<string, never>>(token, 'DELETE', `/api/v1/admin/webhooks/${id}`)
}

export function webhookAction(
  token: string,
  id: string,
  action: 'enable' | 'disable' | 'secret/rotate',
) {
  return json<AdminWebhook>(token, 'POST', `/api/v1/admin/webhooks/${id}/${action}`)
}

// ── Follow recommendations ──────────────────────────────────────────────────

export interface AdminFollowRecommendation {
  account: Account
  reason: string[]
  rank: number | null
  language: string | null
  suppressed: boolean
}

export function listFollowRecommendations(
  token: string,
  params: { language?: string; status?: 'suppressed'; page?: number },
) {
  return json<AdminFollowRecommendation[]>(
    token,
    'GET',
    `/api/v1/admin/follow_recommendations${query(params)}`,
  )
}

export function setFollowRecommendationsSuppressed(
  token: string,
  accountIds: string[],
  suppressed: boolean,
) {
  return json<Record<string, never>>(
    token,
    'POST',
    `/api/v1/admin/follow_recommendations/${suppressed ? 'suppress' : 'unsuppress'}`,
    { account_ids: accountIds },
  )
}

// ── Software updates ────────────────────────────────────────────────────────

export interface SoftwareUpdate {
  version: string
  type: 'patch' | 'minor' | 'major'
  urgent: boolean
  release_notes: string
  end_of_support: string | null
}

/** A 404 when no update server is configured, as upstream's page is. */
export function listSoftwareUpdates(token: string) {
  return json<{ current_version: string; updates: SoftwareUpdate[] }>(
    token,
    'GET',
    '/api/v1/admin/software_updates',
  )
}

// ── Dashboard ───────────────────────────────────────────────────────────────

export interface AdminDashboard {
  pending_appeals_count: number
  pending_reports_count: number
  pending_tags_count: number
  /** Open reports of ads. */
  pending_ad_reports_count: number
  pending_users_count: number
  /** Server health checks that are pending and critical or a warning. */
  pending_server_checks: number
}

export function getDashboard(token: string) {
  return json<AdminDashboard>(token, 'GET', '/api/v1/admin/dashboard')
}

// ── Invites ─────────────────────────────────────────────────────────────────

export interface AdminInvite {
  id: string
  code: string
  url: string
  uses: number
  max_uses: number | null
  expires_at: string | null
  expired: boolean
  valid_for_use: boolean
  autofollow: boolean
  comment: string | null
  created_at: string
  account: Account | null
}

export function listAdminInvites(
  token: string,
  filter?: 'available' | 'expired',
  page = 1,
) {
  return json<AdminInvite[]>(
    token,
    'GET',
    `/api/v1/admin/invites${query({ [filter ?? '']: filter ? '1' : undefined, page })}`,
  )
}

export async function deactivateAllInvites(token: string) {
  const result = await json<Record<string, never>>(token, 'POST', '/api/v1/admin/invites/deactivate_all')
  window.dispatchEvent(new Event(INVITES_CHANGED))
  return result
}

/** `DELETE /api/v1/invites/:id`, which a role with `manage_invites` may call on any. */
export async function expireInvite(token: string, id: string) {
  await request(token, 'DELETE', `/api/v1/invites/${id}`)
  window.dispatchEvent(new Event(INVITES_CHANGED))
}

export function distributeAnnouncement(token: string, id: string) {
  return json<AdminAnnouncement>(
    token,
    'POST',
    `/api/v1/admin/announcements/${id}/distribution`,
  )
}
