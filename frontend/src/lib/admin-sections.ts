import { can, type Permission } from '../admin-api.ts'
import {
  Archive, AtSign, Ban, BadgeDollarSign, Bot, Compass, DoorOpen, Download, FileClock, Flag, Gavel, Globe, Hash, HeartPulse, History,
  Info, LayoutDashboard, Lightbulb, Link2, ListChecks, Mail, Megaphone, MessageSquareWarning, Newspaper,
  Paintbrush, Palette, Plug, RadioTower, Rss, ScrollText, Server, ShieldCheck, SlidersHorizontal, Smile, Ticket, TrendingUp,
  UserCog, UserPlus, UserX, Users, Webhook, type LucideIcon,
} from 'lucide-react'
import { t } from '@/i18n.tsx'

/** The groups the administration's pages fall into, in the side's order. */
export type AdminGroup = 'overview' | 'moderation' | 'blocks' | 'members' | 'community' | 'discovery' | 'federation' | 'advanced'

export const ADMIN_GROUPS: { id: AdminGroup; readonly label: string | null; /** Folded until someone opens it. */ folded?: true }[] = [
  // Where everything starts, with no heading: the dashboard, then what the
  // server is to everyone who visits, its name, what
  // they may see, its look and its About page.
  { id: 'overview', label: null },
  { id: 'moderation', get label() { return t({ id: 'navigation_bar.moderation', defaultMessage: 'Moderation' }) } },
  { id: 'blocks', get label() { return t({ id: 'mastodon.doorkeeper.grouped_scopes.title.blocks', defaultMessage: 'Blocks' }) } },
  // Who gets in and what they may do; then what is shared with them.
  { id: 'members', get label() { return t({ id: 'eunha.admin_sections.members', defaultMessage: 'Members' }) } },
  { id: 'community', get label() { return t({ id: 'eunha.admin_sections.community', defaultMessage: 'Community' }) } },
  // What people find: suggestions, trends and hashtags.
  { id: 'discovery', get label() { return t({ id: 'eunha.admin_sections.discovery', defaultMessage: 'Discovery' }) } },
  { id: 'federation', get label() { return t({ id: 'mastodon.admin.instances.title', defaultMessage: 'Federation' }) } },
  // The technical pages, which most administrators never need to open.
  { id: 'advanced', folded: true, get label() { return t({ id: 'eunha.admin_sections.advanced', defaultMessage: 'Advanced' }) } },
]

export interface AdminSection {
  to: string
  icon: LucideIcon
  label: string
  /** The heading it is listed under in the side. */
  group: AdminGroup
  permission: Permission
  /** The experimental feature the section needs on, as Mastodon's navigation hides FASP. */
  feature?: 'fasp' | 'moderation_subscriptions'
  /** Left out on an instance a hosting service runs, whose server is not the administrators' to tend. */
  server?: true
  /** Dimmed in limited federation mode, where what it sets up does nothing. */
  skippedWhenLimited?: true
}

/**
 * Every administration page the side lists, one row each, grouped by the job
 * at hand rather than by Mastodon's menu, with the permission its admin API
 * checks: the policy each endpoint authorizes against, not a guess. A page
 * under one of these (a report, an account) belongs to the row whose path is
 * the longest above it.
 */
export const ADMIN_SECTIONS: AdminSection[] = [
  { to: '/admin/dashboard', icon: LayoutDashboard, group: 'overview', get label() { return t({ id: 'mastodon.admin.dashboard.title', defaultMessage: 'Dashboard' }) }, permission: 'view_dashboard' },
  { to: '/admin/settings/branding', icon: Paintbrush, group: 'overview', get label() { return t({ id: 'mastodon.admin.settings.branding.title', defaultMessage: 'Branding' }) }, permission: 'manage_settings' },
  { to: '/admin/settings/visitors', icon: DoorOpen, group: 'overview', get label() { return t({ id: 'eunha.admin.settings.visitors', defaultMessage: 'Visitors' }) }, permission: 'manage_settings' },
  { to: '/admin/settings/appearance', icon: Palette, group: 'overview', get label() { return t({ id: 'mastodon.admin.settings.appearance.title', defaultMessage: 'Appearance' }) }, permission: 'manage_settings' },
  { to: '/admin/settings/about', icon: Info, group: 'overview', get label() { return t({ id: 'column.about', defaultMessage: 'About' }) }, permission: 'manage_settings' },

  { to: '/admin/reports', icon: Flag, group: 'moderation', get label() { return t({ id: 'mastodon.admin.reports.title', defaultMessage: 'Reports' }) }, permission: 'manage_reports' },
  { to: '/admin/accounts', icon: Users, group: 'moderation', get label() { return t({ id: 'mastodon.admin.accounts.title', defaultMessage: 'Accounts' }) }, permission: 'manage_users' },
  { to: '/admin/disputes/appeals', icon: Gavel, group: 'moderation', get label() { return t({ id: 'mastodon.admin.disputes.appeals.title', defaultMessage: 'Appeals' }) }, permission: 'manage_appeals' },
  { to: '/admin/warning_presets', icon: MessageSquareWarning, group: 'moderation', get label() { return t({ id: 'eunha.admin_sections.warning_presets', defaultMessage: 'Warning presets' }) }, permission: 'manage_settings' },
  { to: '/admin/action_logs', icon: FileClock, group: 'moderation', get label() { return t({ id: 'mastodon.admin.action_logs.title', defaultMessage: 'Audit log' }) }, permission: 'view_audit_log' },

  { to: '/admin/ip_blocks', icon: Ban, group: 'blocks', get label() { return t({ id: 'mastodon.admin.ip_blocks.title', defaultMessage: 'IP rules' }) }, permission: 'manage_blocks' },
  { to: '/admin/email_domain_blocks', icon: AtSign, group: 'blocks', get label() { return t({ id: 'eunha.admin.ip_blocks.email_domains', defaultMessage: 'Email domains' }) }, permission: 'manage_blocks' },
  { to: '/admin/canonical_email_blocks', icon: Mail, group: 'blocks', get label() { return t({ id: 'eunha.admin.ip_blocks.email_addresses', defaultMessage: 'Email addresses' }) }, permission: 'manage_blocks' },
  { to: '/admin/username_blocks', icon: UserX, group: 'blocks', get label() { return t({ id: 'eunha.admin.ip_blocks.usernames', defaultMessage: 'Usernames' }) }, permission: 'manage_blocks' },

  { to: '/admin/settings/registrations', icon: UserPlus, group: 'members', get label() { return t({ id: 'mastodon.admin.settings.registrations.title', defaultMessage: 'Registrations' }) }, permission: 'manage_settings' },
  { to: '/admin/invites', icon: Ticket, group: 'members', get label() { return t({ id: 'mastodon.admin.invites.title', defaultMessage: 'Invites' }) }, permission: 'manage_invites' },
  { to: '/admin/roles', icon: UserCog, group: 'members', get label() { return t({ id: 'mastodon.admin.roles.title', defaultMessage: 'Roles' }) }, permission: 'manage_roles' },

  { to: '/admin/rules', icon: ListChecks, group: 'community', get label() { return t({ id: 'about.rules', defaultMessage: 'Server rules' }) }, permission: 'manage_rules' },
  { to: '/admin/terms_of_service', icon: ScrollText, group: 'community', get label() { return t({ id: 'footer.terms_of_service', defaultMessage: 'Terms of service' }) }, permission: 'manage_settings' },
  { to: '/admin/announcements', icon: Megaphone, group: 'community', get label() { return t({ id: 'mastodon.admin.announcements.title', defaultMessage: 'Announcements' }) }, permission: 'manage_announcements' },
  { to: '/admin/ads', icon: BadgeDollarSign, group: 'community', get label() { return t({ id: 'eunha.admin.ads.title', defaultMessage: 'Ads' }) }, permission: 'manage_settings' },
  { to: '/admin/email_subscriptions', icon: Mail, group: 'community', get label() { return t({ id: 'mastodon.admin.email_subscriptions.index.title', defaultMessage: 'Email newsletters' }) }, permission: 'manage_settings' },
  { to: '/admin/custom_emojis', icon: Smile, group: 'community', get label() { return t({ id: 'eunha.admin_sections.custom_emoji', defaultMessage: 'Custom emoji' }) }, permission: 'manage_custom_emojis' },

  { to: '/admin/settings/discovery', icon: Compass, group: 'discovery', get label() { return t({ id: 'mastodon.admin.settings.discovery.title', defaultMessage: 'Discovery' }) }, permission: 'manage_settings' },
  { to: '/admin/follow_recommendations', icon: UserPlus, group: 'discovery', get label() { return t({ id: 'mastodon.admin.follow_recommendations.title', defaultMessage: 'Follow recommendations' }) }, permission: 'manage_taxonomies' },
  { to: '/admin/trends/links', icon: Link2, group: 'discovery', get label() { return t({ id: 'eunha.admin_sections.trending_links', defaultMessage: 'Trending links' }) }, permission: 'manage_taxonomies' },
  { to: '/admin/trends/statuses', icon: TrendingUp, group: 'discovery', get label() { return t({ id: 'eunha.admin_sections.trending_posts', defaultMessage: 'Trending posts' }) }, permission: 'manage_taxonomies' },
  { to: '/admin/trends/tags', icon: Hash, group: 'discovery', get label() { return t({ id: 'eunha.admin_sections.trending_hashtags', defaultMessage: 'Trending hashtags' }) }, permission: 'manage_taxonomies' },
  { to: '/admin/trends/links/preview_card_providers', icon: Newspaper, group: 'discovery', get label() { return t({ id: 'mastodon.admin.trends.preview_card_providers.title', defaultMessage: 'Publishers' }) }, permission: 'manage_taxonomies' },
  { to: '/admin/tags', icon: Hash, group: 'discovery', get label() { return t({ id: 'eunha.admin_sections.all_hashtags', defaultMessage: 'All hashtags' }) }, permission: 'manage_taxonomies' },

  { to: '/admin/settings/federation', icon: SlidersHorizontal, group: 'federation', get label() { return t({ id: 'eunha.admin_sections.federation_settings', defaultMessage: 'Federation settings' }) }, permission: 'manage_settings' },
  { to: '/admin/instances', icon: Server, group: 'federation', get label() { return t({ id: 'eunha.admin_sections.instances', defaultMessage: 'Instances' }) }, permission: 'manage_federation' },
  { to: '/admin/domain_blocks', icon: Globe, group: 'federation', get label() { return t({ id: 'mastodon.exports.domain_blocks', defaultMessage: 'Domain blocks' }) }, permission: 'manage_federation' },
  { to: '/admin/domain_allows', icon: ShieldCheck, group: 'federation', get label() { return t({ id: 'eunha.admin.domain_blocks.domain_allows', defaultMessage: 'Domain allows' }) }, permission: 'manage_federation' },
  { to: '/admin/moderation_subscriptions', icon: Rss, group: 'federation', get label() { return t({ id: 'eunha.admin_sections.moderation_subscriptions', defaultMessage: 'Moderation subscriptions' }) }, permission: 'manage_federation', feature: 'moderation_subscriptions' },
  { to: '/admin/moderation_suggestions', icon: Lightbulb, group: 'federation', get label() { return t({ id: 'eunha.admin_sections.moderation_suggestions', defaultMessage: 'Moderation suggestions' }) }, permission: 'manage_federation', feature: 'moderation_subscriptions' },
  { to: '/admin/moderation_subscriptions/logs', icon: History, group: 'federation', get label() { return t({ id: 'eunha.admin_sections.moderation_subscription_logs', defaultMessage: 'Subscription logs' }) }, permission: 'manage_federation', feature: 'moderation_subscriptions' },

  { to: '/admin/settings/content_retention', icon: Archive, group: 'advanced', get label() { return t({ id: 'mastodon.admin.settings.content_retention.title', defaultMessage: 'Content retention' }) }, permission: 'manage_settings' },
  { to: '/admin/software_updates', icon: Download, group: 'advanced', get label() { return t({ id: 'eunha.admin_sections.software_updates', defaultMessage: 'Software updates' }) }, permission: 'view_devops', server: true },
  { to: '/admin/server_checks', icon: HeartPulse, group: 'advanced', get label() { return t({ id: 'eunha.admin_sections.server_health', defaultMessage: 'Server health' }) }, permission: 'view_dashboard', server: true },
  { to: '/admin/settings/crawlers', icon: Bot, group: 'advanced', get label() { return t({ id: 'mastodon.admin.settings.crawlers.title', defaultMessage: 'Crawler controls' }) }, permission: 'manage_settings' },
  { to: '/admin/relays', icon: RadioTower, group: 'advanced', get label() { return t({ id: 'mastodon.admin.relays.title', defaultMessage: 'Relays' }) }, permission: 'manage_federation', skippedWhenLimited: true },
  { to: '/admin/webhooks', icon: Webhook, group: 'advanced', get label() { return t({ id: 'mastodon.admin.webhooks.title', defaultMessage: 'Webhooks' }) }, permission: 'manage_webhooks' },
  { to: '/admin/fasp/providers', icon: Plug, group: 'advanced', label: 'FASP', permission: 'manage_federation', feature: 'fasp' },
  { to: '/admin/fasp/debug/callbacks', icon: Plug, group: 'advanced', get label() { return t({ id: 'eunha.admin_sections.fasp_callbacks', defaultMessage: 'FASP callbacks' }) }, permission: 'manage_federation', feature: 'fasp' },
]

/** The first section this role may open: whether the rail offers `/admin` at all. */
export function firstAdminSection(permissions: number): AdminSection | null {
  return ADMIN_SECTIONS.find((s) => !s.feature && can(permissions, s.permission)) ?? null
}
