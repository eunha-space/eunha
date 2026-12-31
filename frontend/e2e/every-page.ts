// Every page of the web app, with answers from the server for each to have
// something on it, for the tests that hold of all of them (every-page.spec.ts).
import { expect, type Page } from '@playwright/test'

const T0 = '2026-12-01T00:00:00.000Z'
const face = (color: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="${color}"/></svg>`)}`
const person = (id: string, acct: string, name: string, extra = {}) => ({
  id, username: acct.split('@')[0], acct, display_name: name, note: `<p>I am ${name}. I write about cameras, bread and trains, and now and then about the weather in Seoul.</p><p>Say hello.</p>`,
  url: `https://example.invalid/@${acct}`, uri: `https://example.invalid/users/${acct}`,
  avatar: face('teal'), avatar_static: face('teal'), header: 'https://example.invalid/header.png', header_static: 'https://example.invalid/header.png',
  followers_count: 120, following_count: 2, statuses_count: 340, created_at: T0, last_status_at: '2026-12-20',
  emojis: [], fields: [{ name: 'Site', value: 'example.invalid', verified_at: null }, { name: 'Lives in', value: 'Seoul', verified_at: null }],
  locked: false, bot: false, group: false, discoverable: true, indexable: true, roles: [], ...extra,
})
const me = person('1', 'alice', 'Alice', { locked: true })
const bob = person('3', 'bob', 'Bob')
const carol = person('4', 'carol@far.example', 'Carol')
const dave = person('5', 'dave', 'Dave')
const eve = person('6', 'eve', 'Eve')

const TEXTS = [
  'Good morning. The bread came out well today, and the kitchen smells of it.',
  'Short one.',
  'I have been reading about the old railway along the coast. It closed in the spring, and people have been walking the line since then, taking pictures of the stations and the signal boxes. Somebody ought to write it all down before the weeds take it.',
  'Has anybody a spare ticket for Saturday?',
  'The new lens is here. First pictures tomorrow, if the rain stops, which it will not.',
]
const post = (id: number | string, extra: Record<string, unknown> = {}) => {
  const n = Number(id)
  return {
    id: String(id), created_at: new Date(Date.parse('2026-12-29T00:00:00Z') + n * 60_000).toISOString(),
    in_reply_to_id: null, in_reply_to_account_id: null, sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
    uri: `https://example.invalid/s/${id}`, url: `https://example.invalid/@bob/${id}`,
    replies_count: 2, reblogs_count: 1, favourites_count: 5, edited_at: null, content: `<p>${TEXTS[n % TEXTS.length]}</p>`,
    reblog: null, account: [bob, carol, dave, eve][n % 4], media_attachments: [], mentions: [], tags: [], emojis: [], card: null, poll: null,
    favourited: false, reblogged: false, muted: false, bookmarked: false, ...extra,
  }
}
const picture = (id: string, w: number, h: number) => ({
  id, type: 'image', url: `https://example.invalid/${id}.png`, preview_url: `https://example.invalid/${id}.png`, remote_url: null,
  description: 'A picture', blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj', meta: { original: { width: w, height: h, aspect: w / h }, small: { width: w, height: h, aspect: w / h } },
})
const card = {
  url: 'https://news.example/a', title: 'The coast line, a year on', description: 'What became of the stations.', type: 'link', author_name: '', author_url: '',
  provider_name: 'News', provider_url: '', html: '', width: 1200, height: 630, image: 'https://example.invalid/card.png', embed_url: '', blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj', language: 'en', published_at: null, authors: [],
}
const poll = { id: '9', expires_at: '2027-02-01T00:00:00.000Z', expired: false, multiple: false, votes_count: 9, voters_count: 9, voted: false, own_votes: [], options: [{ title: 'Yes', votes_count: 5 }, { title: 'No', votes_count: 4 }], emojis: [] }
const quote = (of: Record<string, unknown>) => ({ state: 'accepted', quoted_status: of })
const timeline = (from: number, n = 20) =>
  Array.from({ length: n }, (_, i) => {
    const id = from - i
    if (i === 1) return post(id, { media_attachments: [picture(`m${id}`, 1200, 800)] })
    if (i === 3) return post(id, { card })
    if (i === 5) return post(id, { poll })
    if (i === 4) return post(id, { spoiler_text: 'Spoiler' })
    if (i === 2) return post(id, { quote: quote(post(700, { quote: { state: 'accepted', quoted_status_id: '701' } })) })
    return post(id)
  })
const history = Array.from({ length: 7 }, (_, i) => ({ day: String(1766966400 - i * 86400), uses: String(12 - i), accounts: String(9 - i) }))
const tag = (name: string, extra = {}) => ({ id: name, name, url: `https://example.invalid/tags/${name}`, history, following: true, trendable: true, usable: true, requires_review: false, listable: true, ...extra })
const relationship = (id: string) => ({ id, following: false, showing_reblogs: true, notifying: false, followed_by: false, blocking: false, blocked_by: false, muting: false, muting_notifications: false, requested: false, requested_by: false, domain_blocking: false, endorsed: false, note: '' })
const message = (id: number, from: typeof me, text: string) => post(id, { visibility: 'direct', account: from, content: `<p>${text}</p>`, mentions: [{ id: from === me ? '3' : '1', username: from === me ? 'bob' : 'alice', acct: from === me ? 'bob' : 'alice', url: '' }] })
const chat = Array.from({ length: 14 }, (_, i) => message(114 - i, i % 3 ? bob as typeof me : me, TEXTS[i % TEXTS.length]))
const admin = (a: typeof me) => ({
  id: a.id, username: a.username, domain: a.acct.split('@')[1] ?? null, created_at: T0, email: `${a.username}@example.com`, ip: '192.0.2.1', ips: [{ ip: '192.0.2.1', used_at: T0 }],
  role: { id: '-99', name: '' }, confirmed: true, suspended: false, silenced: false, sensitized: false, disabled: false, approved: true, locale: 'en', invite_request: null, account: a,
})
const report = { id: '7', action_taken: false, action_taken_at: null, category: 'spam', comment: 'Selling things in replies', forwarded: false, created_at: T0, updated_at: T0, account: admin(carol), target_account: admin(bob as typeof me), assigned_account: null, action_taken_by_account: null, statuses: [post(31), post(32)], rules: [] }
const settings = {
  site_title: 'Galaxy', site_contact_username: 'alice', site_contact_email: 'a@example.com', site_short_description: 'A small place', site_extended_description: '', site_terms: '', registrations_mode: 'open',
  closed_registrations_message: '', bootstrap_timeline_accounts: '', theme: 'default', require_invite_text: false, captcha_enabled: false, min_age: null, thumbnail: null, mascot: null, app_icon: null, favicon: null, overridden: [],
}
const preferences = {
  noindex: false, show_application: true, chosen_languages: null, locale: 'en', time_zone: 'Asia/Seoul', always_send_emails: false, aggregate_reblogs: true, display_own_posts: true, display_own_boosts: true, display_media: 'default',
  expand_content_warnings: false, auto_play: false, show_stats_in_feed: true, show_remote_reactions: true, reduce_motion: false, contrast: 'auto', theme_color: null,
  notification_emails: { follow: true, reblog: false, favourite: false, mention: true, quote: true, follow_request: true, report: true, pending_account: true, trends: true, appeal: true, software_updates: 'critical' },
}
const instance = {
  domain: 'example.invalid', title: 'Example', version: '5.0.4', source_url: '', description: 'A small place for people who like trains.', usage: { users: { active_month: 12 } }, thumbnail: { url: '' }, icon: [{ src: '/eunha-symbol-light.svg', size: '36x36' }], languages: ['en'],
  configuration: { urls: {}, accounts: {}, statuses: { max_characters: 500, max_media_attachments: 4 }, media_attachments: {}, polls: { max_options: 4 }, translation: { enabled: true }, limited_federation: false, timelines_access: { live_feeds: { local: 'public', remote: 'public' }, hashtag_feeds: { local: 'public', remote: 'public' } } },
  registrations: { enabled: true, approval_required: false }, contact: { email: 'a@example.com', account: me }, rules: [{ id: '1', text: 'Be kind', hint: '' }, { id: '2', text: 'No spam', hint: '' }],
}
const announcement = { id: '1', content: '<p>We are moving house on Sunday, and the server will be away for an hour.</p>', starts_at: null, ends_at: null, all_day: false, published_at: T0, updated_at: T0, read: false, mentions: [], statuses: [], tags: [], emojis: [], reactions: [] }
const list = (id: string, title: string) => ({ id, title, replies_policy: 'list', exclusive: false })
const collection = (id: string, name: string) => ({ id, name, description: 'People worth reading', uri: '', url: '', local: true, sensitive: false, discoverable: true, item_count: 3, created_at: T0, updated_at: T0, account_id: '3', tag: null, language: 'en', items: ['3', '5', '6'].map((a) => ({ id: a, account_id: a, state: 'accepted', position: 1 })) })
const NOTIFY = (id: number, type: string, account: unknown, extra = {}) => ({ id: String(id), type, created_at: post(id).created_at, group_key: `g${id}`, account, ...extra })

const by = (a: { id: string; username: string }) => ({ id: a.id, username: a.username })
const strike = {
  id: '1', action: 'silence', text: 'Too many of the same reply', status_ids: ['31'], created_at: T0, target_account: bob, overruled_at: null, appeal_eligible: true, appeal_deadline: '2027-02-01T00:00:00.000Z', can_appeal: true, statuses: [post(31)], account: me, report_id: '7',
  appeal: { id: '1', text: 'I was asking for a ticket', state: 'pending', created_at: T0, approved_at: null, rejected_at: null, handled_by: null },
}
const entry = { id: '1', action: 'silence', action_type: 'silence_account', target_type: 'Account', target_id: '3', created_at: T0, account: me, template: '%{name} limited %{target}', target: { text: 'bob', href: '/admin/accounts/3' }, changes: null, text: 'alice limited bob', moderation_subscription: null }
const instanceAt = {
  domain: 'far.example', accounts_count: 12, domain_allow: null, unavailable: false, unavailable_since: null, failure_days: null,
  domain_block: { id: '1', severity: 'silence', reject_media: true, reject_reports: false, private_comment: 'Asked twice', public_comment: 'Spam', obfuscate: false },
}
const target = { target_type: 'domain', target_key: 'far.example', current_state: 'accept', has_follows: true, suggestions: [{ id: '1', action: 'limit', state: 'new', subscription: { id: '1', name: 'Shared list' } }], advisories: [{ action: 'limit', subscription: { id: '1', name: 'Shared list' }, comment: 'Spam', labels: ['spam'] }] }
const watched = { id: '1', name: 'Shared list', url: 'https://lists.example/blocks.csv', priority: 1, type: 'csv_list', list_action: 'reject', apply_conditions: 'safely', retract_automatically: true, override_unattributed: false, last_synced_at: T0, created_at: T0, declared: false }
const provider = {
  id: '1', name: 'Finder', base_url: 'https://finder.example/fasp', confirmed: true, sign_in_url: 'https://finder.example/sign_in', remote_identifier: 'b2ks6vm8p23w', capabilities: [{ id: 'trends', version: '0.1', enabled: true }],
  privacy_policy: [], contact_email: 'help@finder.example', fediverse_account: '@finder@finder.example', provider_public_key_fingerprint: 'c2hhMjU2LW9mLXRoZS1wcm92aWRlcnMta2V5LWluLWJhc2U2NA==', delivery_last_failed_at: null, created_at: T0, updated_at: T0,
}
const terms = { id: '1', text: TEXTS[2], changelog: 'New address', effective_date: '2026-01-01', published_at: T0, notification_sent_at: null, effective: true, text_html: `<p>${TEXTS[2]}</p>`, changelog_html: '<p>New address</p>' }
const ad = {
  id: '1', placement: 'timeline', advertiser: 'Bakery', domain: 'bakery.example', text: 'Bread, every morning', link: { url: 'https://bakery.example/', title: 'Bakery', description: 'Open from seven' }, image: null, daily_per_member: 3, hideable: true,
  in_timelines: true, timelines: ['home'], language: null, signed_out: false, starts_at: null, ends_at: null, max_impressions: null, paused: false, status: 'running', totals: { shown: 120, clicked: 4, hidden: 1, reported: 1, shown_ever: 300, open_reports: 1 }, created_at: T0, updated_at: T0,
}
const mailed = { account: bob, status: 'active', subscribers: 12, last_status_at: T0 }

type Answer = unknown
// The first match wins.
const answers: [RegExp, Answer | ((url: URL) => Answer)][] = [
  // Moderation and the server's own settings.
  [/\/admin\/accounts\/\d+\/statuses$/, [post(31), post(32)]],
  [/\/admin\/accounts\/\d+\/statuses\/\d+$/, { ...post(31), edits: [0, 1].map((n) => ({ content: `<p>${TEXTS[n]}</p>`, spoiler_text: '', sensitive: false, created_at: T0 })) }],
  [/\/admin\/accounts\/\d+\/relationships$/, [carol, dave].map(admin)],
  [/\/admin\/domain_blocks$/, [1, 2, 3].map((n) => ({ id: String(n), domain: `bad${n}.example`, digest: '', created_at: T0, severity: 'silence', reject_media: true, reject_reports: false, private_comment: 'Asked twice', public_comment: 'Spam', obfuscate: false, moderation_subscription: { id: '1', name: 'Shared list' }, created_by: by(me) }))],
  [/\/admin\/domain_allows$/, [{ id: '1', domain: 'far.example', created_at: T0 }]],
  [/\/admin\/ip_blocks$/, [{ id: '1', ip: '2001:db8:aaaa:bbbb:cccc:dddd:eeee:ffff/128', severity: 'no_access', comment: 'Spam', created_at: T0, expires_at: null }]],
  [/\/admin\/email_domain_blocks$/, [{ id: '1', domain: 'mail.example', created_at: T0, history, allow_with_approval: false }]],
  [/\/admin\/canonical_email_blocks$/, [{ id: '1', canonical_email_hash: 'b4c9a289323b21a01c3e940f150eb9b8c542587f1abfd8f0e1cc1ffc5e475514' }]],
  [/\/admin\/trends\/links\/publishers$/, [{ id: 1, domain: 'news.example', trendable: true, reviewed_at: null, requested_review_at: null, requires_review: true }]],
  [/\/admin\/trends\/links$/, [1, 2].map((id) => ({ ...card, id, history, requires_review: true }))],
  [/\/admin\/tags$/, ['trains', 'bread'].map((n) => tag(n))],
  [/\/admin\/custom_emojis$/, [{ id: '1', shortcode: 'bread', url: face('tan'), static_url: face('tan'), visible_in_picker: true, disabled: false, category: 'Food' }]],
  [/\/admin\/email_subscriptions$/, { available: true, enabled: true, email_footer_text: 'Bye', roles: [{ id: '3', name: 'Writer', color: '', accounts: 2 }], accounts: [mailed] }],
  [/\/admin\/email_subscriptions\/accounts\/\d+$/, mailed],
  [/\/admin\/email_subscriptions\/accounts\/\d+\/subscriptions$/, [{ id: '1', email: 'reader@example.com', created_at: T0, confirmed_at: T0 }]],
  [/\/admin\/terms_of_service\/history$/, [terms]],
  [/\/admin\/terms_of_service\/generate$/, { domain: 'example.invalid', min_age: '16', jurisdiction: 'Korea', choice_of_law: 'Korea', admin_email: 'a@example.com', dmca_address: 'Seoul', dmca_email: 'a@example.com', arbitration_address: 'Seoul', arbitration_website: 'https://example.invalid/' }],
  [/\/admin\/terms_of_service\/\d+\/preview$/, { terms_of_service: terms, user_count: 12 }],
  [/\/admin\/terms_of_service/, terms],
  [/\/admin\/action_logs\/filters$/, { accounts: [{ key: '1', label: 'alice' }], action_types: [{ key: 'silence_account', label: 'Limit an account' }] }],
  [/\/admin\/(action_logs|reports\/\d+\/history|moderation_subscriptions\/logs)$/, [entry]],
  [/\/admin\/disputes\/appeals$/, [{ ...strike.appeal, account: bob, strike }]],
  [/\/admin\/warning_presets$/, [{ id: '1', title: 'Spam', text: 'Please stop', action_category: 'none', created_at: T0 }]],
  [/\/admin\/username_blocks$/, [{ id: '1', username: 'support', comparison: 'contains', allow_with_approval: false, created_at: T0 }]],
  [/\/admin\/instances$/, [instanceAt, { ...instanceAt, domain: 'near.example', domain_block: null }]],
  [/\/admin\/instances\//, { ...instanceAt, persisted: true, purgeable: true, availability: [], exhausted_deliveries_days: [], moderation_notes: [{ id: '1', content: 'Wrote to them.', account: me, created_at: T0 }], moderation: target, moderation_subscription: null }],
  [/\/admin\/relays$/, [{ id: '1', uri: 'https://relay.example/actor', inbox_url: 'https://relay.example/inbox', account_id: '4', display_name: 'Relay', direction: 'bidirectional', requires_opt_in: false, state: 'accepted', enabled: true, follow_activity_id: null, created_at: T0, updated_at: T0 }]],
  [/\/admin\/fasp\/providers$/, [provider, { ...provider, id: '2', confirmed: false }]],
  [/\/admin\/fasp\/providers\/\d+$/, provider],
  [/\/admin\/fasp\/debug\/callbacks$/, [{ id: '1', provider: { id: '1', name: 'Finder', base_url: provider.base_url }, ip: '192.0.2.1', request_body: '{"hello":"world"}', created_at: T0 }]],
  [/\/admin\/webhooks$/, [{ id: '1', url: 'https://hooks.example/services/T0000000/B0000000/reports', events: ['report.created'], template: null, enabled: true, secret: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08', can_update: true, created_at: T0, updated_at: T0 }]],
  [/\/admin\/follow_recommendations$/, [{ account: bob, reason: ['most_followed'], rank: 1, language: 'en', suppressed: false }]],
  [/\/admin\/software_updates$/, { current_version: '5.0.4', updates: [{ version: '5.0.5', type: 'patch', urgent: true, release_notes: 'https://updates.example/5.0.5', end_of_support: null }] }],
  [/\/admin\/server_checks$/, [{ key: 'mail', category: 'warning', ignored: false, title: 'No mail server', lead: 'Nobody gets mail from here.', setup_url: null, checked_at: T0 }]],
  [/\/admin\/moderation_suggestions$/, [target]],
  [/\/admin\/moderation_subscriptions$/, [watched]],
  [/\/admin\/moderation_subscriptions\/\d+$/, watched],
  [/\/admin\/ads$/, { settings: { timeline_enabled: true, timeline_first_after: 5, timeline_every: 20, sidebar_enabled: false, exempt_role_ids: [] }, ads: [ad] }],
  [/\/admin\/ads\/reports$/, [{ id: '1', ad: { id: '1', advertiser: 'Bakery' }, account: { id: '3', acct: 'bob' }, category: 'misleading', comment: 'Closed at noon', created_at: T0, action_taken_at: null, action_taken_by: null }]],
  [/\/admin\/ads\/\d+$/, ad],
  [/disputes\/strikes$/, [strike]],
  [/disputes\/strikes\/\d+$/, strike],
  [/v1\/notifications\/\d+$/, NOTIFY(98, 'favourite', carol, { status: post(498, { account: me }) })],
  [/verify_credentials$/, { ...me, source: { privacy: 'public', note: 'I am Alice', fields: [], follow_requests_count: 2 }, role: { id: '3', name: 'Admin', permissions: '1' } }],
  [/\/api\/v2\/instance$/, instance],
  [/\/api\/eunha\/v1\/instance$/, {}],
  [/chats\/unread_count$/, { count: 2 }],
  [/unread_count$/, { count: 3 }],
  [/\/preferences\/time_zones$/, [{ value: 'Asia/Seoul', label: '(GMT+09:00) Seoul' }]],
  [/\/api\/eunha\/v1\/preferences$/, preferences],
  [/\/api\/v1\/preferences$/, { 'posting:default:visibility': 'public', 'posting:default:sensitive': false, 'posting:default:language': 'en', 'reading:expand:media': 'default', 'reading:expand:spoilers': false }],
  [/relay_preferences$/, []],
  [/two_factor_authentication$/, { otp_enabled: true, webauthn_enabled: false, required: false, recovery_codes_remaining: 8, webauthn_credentials: [], available: true }],
  [/v1\/sessions$/, [1, 2, 3].map((n) => ({ id: String(n), ip: '192.0.2.1', user_agent: '', browser: 'Chrome', platform: 'Mac', description: 'Chrome on Mac', created_at: T0, updated_at: T0, current: n === 1 }))],
  [/authorized_applications$/, [1, 2].map((n) => ({ id: String(n), name: `App ${n}`, website: null, scopes: ['read', 'write'], superapp: false, last_used_at: T0, created_at: T0 }))],
  [/login_activities/, [1, 2, 3].map((n) => ({ id: String(n), authentication_method: 'password', provider: null, success: true, failure_reason: null, ip: '192.0.2.1', user_agent: '', browser: 'Chrome', platform: 'Mac', created_at: T0 }))],
  [/eunha\/v1\/email$/, { email: 'alice@example.com', unconfirmed_email: null }],
  [/email_subscriptions$/, (u) => u.pathname.includes('admin') ? { available: true, enabled: true, email_footer_text: '', roles: [], accounts: [] } : { available: true, enabled: false, subscribers: 0 }],
  [/statuses_cleanup$/, { enabled: true, min_status_age: 1209600, keep_direct: true, keep_pinned: true, keep_polls: false, keep_media: false, keep_self_fav: true, keep_self_bookmark: true, min_favs: null, min_reblogs: null }],
  [/v1\/exports$/, { storage: 123456, statuses: 340, follows: 2, followers: 120, lists: 2, mutes: 1, blocks: 1, domain_blocks: 0, bookmarks: 4, custom_filters: 1, backups: [], can_request_backup: true }],
  [/v1\/imports$/, [{ id: '1', type: 'following', state: 'finished', overwrite: false, original_filename: 'following.csv', likely_mismatched: false, missing_status: false, total_items: 10, processed_items: 10, imported_items: 9, failure_count: 1, created_at: T0, finished_at: T0 }]],
  [/eunha\/v1\/applications\/\d+$/, { id: '1', name: 'Bot 1', website: null, scopes: ['read'], redirect_uris: ['urn:ietf:wg:oauth:2.0:oob'], created_at: T0, client_id: 'x'.repeat(43), client_secret: 'x'.repeat(43), access_token: 'x'.repeat(43) }],
  [/eunha\/v1\/applications$/, [1, 2].map((n) => ({ id: String(n), name: `Bot ${n}`, website: null, scopes: ['read'], redirect_uris: [], created_at: T0 }))],
  [/chats\/messages$/, chat],
  [/chats\/name$/, { name: null }],
  [/eunha\/v1\/chats$/, (u) => u.searchParams.has('max_id') ? [] : [
    { id: '61', unread: true, accounts: [bob], account_ids: [bob.id], last_status: chat[0] }, { id: '60', unread: false, accounts: [carol], account_ids: [carol.id], last_status: message(90, carol, 'See you there') }, { id: '59', unread: false, accounts: [dave], account_ids: [dave.id], last_status: message(80, dave, 'Thanks!') }]],
  [/conversations$/, []],
  [/eunha\/v1\/ads$/, []],
  [/terms_of_service\/interstitial$/, null],
  [/eunha\/v1\/invite_tree$/, { members: ['1', '3', '5', '6'].map((id, i) => ({ id, kind: 'member', parent_id: i ? '1' : null, username: `u${id}`, acct: `u${id}`, display_name: `U ${id}`, avatar: '', avatar_static: '', joined_at: T0 })), total: 4 }],
  [/invite_grants$/, []],
  [/v1\/invites$/, (u) => u.pathname.includes('admin') ? [1, 2, 3].map((n) => ({ id: String(n), code: `c${n}`, url: `https://example.invalid/invite/c${n}`, uses: 0, max_uses: 1, expires_at: null, expired: false, valid_for_use: true, autofollow: false, comment: null, created_at: T0, account: me })) : [1, 2, 3].map((n) => ({ id: String(n), code: `c${n}`, expired: false, valid_for_use: true, url: `https://example.invalid/invite/c${n}`, max_uses: 1, uses: 0, expires_at: null, autofollow: false, comment: null, created_at: T0, bypass_approval: false, grant: null, joined: { accounts: [], hidden: 0, pending: 0 } }))],
  [/eunha\/v1\/drafts/, []],
  [/promoted_/, { id: null, promoted: false }],
  // Lists of posts.
  [/(timelines|bookmarks|favourites|trends\/statuses)/, (u) => {
    if (u.pathname.includes('/admin/')) return timeline(600, 6).map((p) => ({ ...p, requires_review: true }))
    const below = u.searchParams.get('max_id')
    const from = below ? Number(below) - 1 : 600
    return from < 540 ? [] : timeline(from)
  }],
  [/\/statuses\/\d+\/context$/, { ancestors: [post(490)], descendants: [post(501, { in_reply_to_id: '500' }), post(502, { in_reply_to_id: '500' }), post(503, { in_reply_to_id: '502' })] }],
  [/\/statuses\/114\/context$/, { ancestors: [], descendants: [] }],
  [/\/statuses\/114$/, chat[0]],
  [/\/statuses\/500$/, post(500, { in_reply_to_id: '490', in_reply_to_account_id: '3', media_attachments: [picture('m500', 1200, 800)] })],
  [/\/statuses\/\d+\/history$/, [0, 1].map((n) => ({ content: `<p>${TEXTS[n]}</p>`, spoiler_text: '', sensitive: false, created_at: T0, account: bob, media_attachments: [], emojis: [], poll: null }))],
  [/\/statuses\/\d+\/(reblogged_by|favourited_by)$/, [bob, carol, dave, eve]],
  [/statuses\/\d+\/reactions$/, [{ name: '🎉', count: 2, me: false, accounts: [bob, dave] }]],
  [/\/statuses\/\d+\/quotes$/, [post(520)]],
  [/\/statuses\/(\d+)$/, (u) => post(u.pathname.split('/').pop()!)],
  // One account.
  [/accounts\/lookup$/, (u) => u.searchParams.get('acct') === 'alice' ? me : bob],
  [/accounts\/relationships/, (u) => ['1', '3', '4', '5', '6'].filter((id) => u.search.includes(id)).map(relationship)],
  [/accounts\/familiar_followers/, (u) => ['3'].map((id) => ({ id: u.searchParams.get('id[]') ?? id, accounts: [dave, eve] }))],
  [/accounts\/\d+\/statuses$/, (u) => u.searchParams.get('pinned') === 'true' ? [post(400, { pinned: true, account: bob })] : u.searchParams.get('max_id') ? [] : timeline(600).map((p) => ({ ...p, account: bob }))],
  [/accounts\/\d+\/featured_tags$/, [{ id: '1', name: 'trains', url: '', statuses_count: 12, last_status_at: '2026-12-01' }]],
  [/accounts\/\d+\/(followers|following)$/, [bob, carol, dave, eve]],
  [/accounts\/\d+\/endorsements$/, [dave, eve]],
  [/accounts\/\d+\/(in_)?collections$/, { collections: [collection('1', 'Train people')], partial_accounts: [] }],
  [/v1\/(blocks|mutes|follow_requests|directory)$/, [bob, carol, dave, eve]],
  [/\/admin\/accounts$/, [bob, carol, dave, eve].map((a) => admin(a as typeof me))],
  [/\/admin\/accounts\/\d+$/, admin(bob as typeof me)],
  [/\/admin\/accounts\/\d+\/details$/, { registration_application: null, trendable: false, follow_recommendation_suppressed: false }],
  [/\/admin\/account_moderation_notes/, [{ id: '1', content: 'Kept an eye on.', created_at: T0, account: me }]],
  [/\/admin\/reports$/, [report, { ...report, id: '8' }]],
  [/\/admin\/reports\/7$/, report],
  [/\/admin\/report_notes/, [{ id: '1', content: 'Seen before.', created_at: T0, account: me }]],
  [/\/admin\/settings$/, settings],
  [/\/admin\/dashboard$/, { pending_appeals_count: 1, pending_reports_count: 2, pending_tags_count: 3, pending_ad_reports_count: 0, pending_users_count: 1, pending_server_checks: 1 }],
  [/\/admin\/measures$/, ['active_users', 'new_users', 'interactions', 'opened_reports', 'resolved_reports'].map((key) => ({ key, unit: null, total: '12', previous_total: '8', data: history.map((h, i) => ({ date: new Date(Number(h.day) * 1000).toISOString(), value: String(i) })) }))],
  [/\/admin\/dimensions$/, ['languages', 'sources', 'servers', 'software_versions', 'space_usage'].map((key) => ({ key, data: [1, 2, 3, 4].map((n) => ({ key: `${key}${n}`, human_key: `Thing ${n}`, value: String(n * 10) })) }))],
  [/\/admin\/retention$/, []],
  [/\/admin\/rules$/, [1, 2, 3].map((n) => ({ id: String(n), text: `Rule ${n}`, hint: 'Why', priority: n, translations: [], created_at: T0, updated_at: T0 }))],
  [/\/admin\/roles$/, [1, 2].map((n) => ({ id: String(n), name: `Role ${n}`, permissions: '1', color: '', highlighted: false, collection_limit: 10, position: n, require_2fa: false, permissions_as_keys: ['administrator'], everyone: false, users_count: 1, can_update: true, can_destroy: true, created_at: T0, updated_at: T0 }))],
  [/\/admin\/trends\/tags$/, ['trains', 'bread', 'seoul'].map((n) => tag(n, { requires_review: true }))],
  // The rest.
  [/admin\/announcements$/, [1, 2].map((n) => ({ id: String(n), text: 'We are moving house', content: '<p>We are moving house</p>', published: true, published_at: T0, scheduled_at: null, starts_at: null, ends_at: null, all_day: false, notification_sent_at: null, created_at: T0, updated_at: T0 }))],
  [/v1\/announcements$/, [announcement]],
  [/recipients$/, [{ id: '3', acct: 'bob' }]],
  [/push_key$/, { key: null }],
  [/roles\/-99$/, { id: '-99', name: '', permissions: '65536', color: '', highlighted: false, collection_limit: 10, position: -1, require_2fa: false, permissions_as_keys: ['invite_users'], everyone: true, users_count: 4, can_update: true, can_destroy: false, created_at: T0, updated_at: T0 }],
  [/domain_blocks$/, ['bad.example']],
  [/v2\/suggestions$/, [carol, dave, eve].map((account) => ({ source: 'staff', sources: ['featured'], account }))],
  [/trends\/tags$/, ['trains', 'bread', 'seoul', 'cameras', 'rain'].map((n) => tag(n))],
  [/trends\/links$/, [card, { ...card, url: 'https://news.example/b' }].map((c) => ({ ...c, history }))],
  [/notifications\/policy$/, { for_not_following: 'filter', for_not_followers: 'accept', for_new_accounts: 'accept', for_private_mentions: 'filter', for_limited_accounts: 'filter', summary: { pending_requests_count: 2, pending_notifications_count: 5 } }],
  [/notifications\/requests$/, [{ id: '1', created_at: T0, updated_at: T0, notifications_count: '2', account: carol, last_status: post(33) }]],
  [/v1\/notifications$/, (u) => u.searchParams.has('max_id') ? [] : [NOTIFY(99, 'mention', bob, { status: post(499) }), NOTIFY(98, 'favourite', carol, { status: post(498, { account: me }) }), NOTIFY(97, 'follow', dave), NOTIFY(96, 'reblog', eve, { status: post(497, { account: me }) }), NOTIFY(95, 'mention', bob, { status: post(496) }), NOTIFY(94, 'follow', eve)]],
  [/v1\/lists\/\d+$/, list('1', 'Friends')],
  [/v1\/lists\/\d+\/accounts$/, [bob, dave]],
  [/v1\/lists$/, [list('1', 'Friends'), list('2', 'Trains')]],
  [/followed_tags$/, ['trains', 'bread'].map((n) => tag(n))],
  [/v1\/tags\//, tag('trains')],
  [/v2\/filters$/, [{ id: '1', title: 'Football', context: ['home'], expires_at: null, filter_action: 'warn', keywords: [{ id: '1', keyword: 'goal', whole_word: true }], statuses: [] }]],
  [/v2\/search$/, { accounts: [bob, carol, dave], statuses: timeline(600, 6), hashtags: [tag('trains')] }],
  [/v1\/collections\/\d+$/, { collection: collection('1', 'Train people'), accounts: [bob, dave, eve] }],
  [/scheduled_statuses$/, [{ id: '1', scheduled_at: '2027-02-01T00:00:00.000Z', params: { text: 'Later', visibility: 'public', media_ids: null, poll: null }, media_attachments: [] }]],
  [/extended_description$/, { updated_at: T0, content: `<h2>About</h2><p>${TEXTS[2]}</p><p>${TEXTS[2]}</p>` }],
  [/instance\/rules$/, instance.rules],
  [/instance\/domain_blocks$/, []],
  [/instance\/privacy_policy$/, { updated_at: T0, content: `<h2>Privacy</h2><p>${TEXTS[2]}</p><p>${TEXTS[2]}</p>` }],
  [/instance\/terms_of_service/, { effective_date: '2026-01-01', effective: true, content: `<p>${TEXTS[2]}</p>`, succeeded_by: null }],
  [/custom_emojis$/, []],
  [/translation_languages$/, { en: ['ko'], und: ['ko', 'en'] }],
  [/markers$/, {}],
]

/** An address for each page the app has (`routes` in src/main.tsx). */
export const PAGES = [
  '/', '/local', '/public', '/share?text=Hello', '/authorize_interaction', '/resolve?uri=https://nowhere.example/an-address-that-goes-on-for-longer-than-a-line',
  '/notifications', '/notifications/mentions', '/notifications/moderation', '/notifications/requests', '/notifications/groups/98', '/follow-requests',
  '/messages', '/messages/@bob', '/search', '/search?q=trains', '/explore', '/explore/posts', '/explore/tags', '/explore/links', '/explore/suggestions', '/explore/directory',
  '/bookmarks', '/favourites', '/scheduled', '/lists', '/lists/1', '/collections', '/collections/1', '/followed_tags', '/tags/trains', '/blocked', '/muted', '/domain_blocks', '/filters',
  '/about', '/privacy-policy', '/terms-of-service', '/terms-of-service/2026-01-01', '/invite-tree', '/invites', '/start/profile',
  '/@bob', '/@bob/with_replies', '/@bob/media', '/@bob/featured', '/@bob/tagged/trains', '/@bob/search?q=bread', '/@bob/followers', '/@bob/following', '/@bob/followers_you_know',
  '/@bob/500', '/@bob/114', '/@bob/500/favourites', '/@bob/500/reblogs', '/@bob/500/history',
  '/settings', '/settings/account', '/settings/privacy', '/settings/preferences/appearance', '/settings/preferences/notifications', '/settings/statuses_cleanup',
  '/settings/export', '/settings/imports', '/settings/applications', '/settings/applications/new', '/settings/applications/1', '/disputes/strikes', '/disputes/strikes/1',
  '/admin', '/admin/dashboard', '/admin/reports', '/admin/reports/7', '/admin/accounts', '/admin/accounts/3', '/admin/accounts/3/statuses', '/admin/accounts/3/statuses/31', '/admin/accounts/3/relationships',
  '/admin/domain_blocks', '/admin/domain_allows', '/admin/ip_blocks', '/admin/email_domain_blocks', '/admin/canonical_email_blocks', '/admin/username_blocks',
  '/admin/trends/links', '/admin/trends/links/preview_card_providers', '/admin/trends/statuses', '/admin/trends/tags', '/admin/tags', '/admin/custom_emojis', '/admin/follow_recommendations',
  '/admin/email_subscriptions', '/admin/email_subscriptions/accounts/3', '/admin/terms_of_service', '/admin/terms_of_service/draft', '/admin/terms_of_service/history', '/admin/terms_of_service/generate', '/admin/terms_of_service/1/preview',
  '/admin/action_logs', '/admin/disputes/appeals', '/admin/warning_presets', '/admin/settings', '/admin/settings/branding', '/admin/settings/visitors', '/admin/settings/appearance', '/admin/settings/about',
  '/admin/settings/registrations', '/admin/settings/discovery', '/admin/settings/federation', '/admin/settings/content_retention', '/admin/settings/crawlers',
  '/admin/rules', '/admin/roles', '/admin/announcements', '/admin/invites', '/admin/ads', '/admin/ads/new', '/admin/ads/reports', '/admin/ads/1/edit',
  '/admin/instances', '/admin/instances/far.example', '/admin/relays', '/admin/fasp/providers', '/admin/fasp/providers/1/edit', '/admin/fasp/providers/1/registration/new', '/admin/fasp/debug/callbacks',
  '/admin/webhooks', '/admin/software_updates', '/admin/server_checks', '/admin/moderation_subscriptions', '/admin/moderation_subscriptions/logs', '/admin/moderation_subscriptions/1', '/admin/moderation_suggestions',
]
/** The pages a visitor passes through, on the way to one of those. */
export const PASSED = ['/auth/callback', '/signup', '/invite/:code', '/start', '*']

const LONG = 'Anamewithnospacetobreakalineatwhichgoesonandonandonand'
const WORDS = new Set([
  'display_name', 'title', 'name', 'text', 'note', 'description', 'comment', 'public_comment', 'private_comment', 'username', 'hint', 'human_key', 'spoiler_text', 'provider_name', 'author_name', 'value',
  'keyword', 'original_filename', 'website', 'site_title', 'site_short_description', 'browser', 'platform', 'advertiser', 'target_key', 'lead', 'category', 'label', 'changelog', 'request_body', 'fediverse_account',
])
// Those that the app reads a meaning in.
const KNOWN = new Set(['spam', 'warning', 'misleading'])
/** The same answer, with everything somebody named or wrote a word longer than
 *  a phone is wide. */
function long(x: unknown, key = ''): unknown {
  if (Array.isArray(x)) return x.map((v) => long(v))
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, long(v, k)]))
  if (typeof x !== 'string' || !x || KNOWN.has(x)) return x
  if (key === 'content' || key.endsWith('_html')) return `<p>${LONG}${LONG}</p><p>${'띄어쓰기없이이어지는말'.repeat(5)}</p>`
  if (key === 'acct' && x.includes('@')) return `${LONG}@${LONG}.example`
  if (key.endsWith('email')) return `${LONG}@example.com`
  if (key === 'domain' && x !== 'example.invalid') return `${LONG}.example`
  // A number is one the page counts with.
  return WORDS.has(key) && !/^\d+$/.test(x) ? LONG : x
}

/** Watches, from the first frame on, for the bar of a page loading over the one
 *  under the current tab, or right against it: they are of one colour. Its
 *  answer is the tabs it saw that on. */
export async function watchLoadingBar(page: Page) {
  await page.addInitScript(() => {
    const over: string[] = []
    ;(window as unknown as { tabsBarred: string[] }).tabsBarred = over
    // The first answers take long enough for the bar to come.
    const ask = window.fetch.bind(window)
    const from = performance.now()
    window.fetch = async (...args) => {
      const answer = await ask(...args)
      if (performance.now() - from < 2000) await new Promise((done) => setTimeout(done, 150))
      return answer
    }
    const look = () => {
      const bars = [...document.querySelectorAll('.refresh-bar, .refresh-bar-edge')].map((el) => el.getBoundingClientRect())
      for (const tab of bars.length > 0 ? document.querySelectorAll('[data-slot="timeline-indicator"], [aria-current="page"]') : []) {
        const box = tab.getBoundingClientRect()
        const drawn = tab.matches('[data-slot="timeline-indicator"]') ? box.height : parseFloat(getComputedStyle(tab).borderBottomWidth)
        if (drawn < 2 || box.width === 0) continue
        if (bars.some((bar) => bar.bottom >= box.bottom - drawn && bar.top <= box.bottom && bar.right > box.left && bar.left < box.right)) {
          const name = tab.closest('a')?.textContent ?? ''
          if (!over.includes(name)) over.push(name)
        }
      }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  return () => page.evaluate(() => (window as unknown as { tabsBarred: string[] }).tabsBarred)
}

/** Opens the page with those answers: in `app`, one that draws the navigation
 *  itself (docs/operating/app-web-views.md). */
export async function openPage(page: Page, path: string, { locale, app }: { locale: 'en' | 'ko'; app: boolean }) {
  await page.addInitScript(({ locale, app }) => {
    localStorage.setItem('eunha:locale', locale)
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    localStorage.setItem('eunha:me-account', JSON.stringify({ id: '1', acct: 'alice', defaultVisibility: 'public', displayName: 'Alice', avatar: '', avatarStatic: '', emojis: [], permissions: 1, followingCount: 2, followersCount: 120 }))
    localStorage.setItem('eunha:me-id', '1')
    if (app) (window as unknown as { eunhaHost: unknown }).eunhaHost = { drawsNavigation: true }
  }, { locale, app })
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.host === 'example.invalid') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="steelblue"/></svg>' }).catch(() => {})
    if (!/^\/(api|nodeinfo|\.well-known)/.test(url.pathname)) return route.continue()
    if (route.request().method() !== 'GET' && !/measures|dimensions|retention/.test(url.pathname)) return route.fulfill({ json: {} })
    const answer = answers.find(([address]) => address.test(url.pathname))?.[1] ?? []
    const json = typeof answer === 'function' ? (answer as (url: URL) => Answer)(url) : answer
    // An emoji is never a long word.
    await route.fulfill({ json: /reactions$/.test(url.pathname) ? json : long(json) }).catch(() => {})
  })
  // In the app a page is opened over another, for a swipe to go back to.
  await page.goto(app ? '/about' : path)
  if (app) {
    await expect(page.locator('.page-frame').first()).toBeVisible()
    await page.evaluate((detail) => window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail })), path)
    await expect(page).toHaveURL((url) => path.startsWith(url.pathname) || path === '/admin' || path === '/admin/settings')
  }
  await page.waitForLoadState('networkidle')
}
