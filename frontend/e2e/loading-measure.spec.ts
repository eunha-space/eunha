// Not a test: opens each page with slow answers and writes down what moved.
import { test, type Page } from '@playwright/test'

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

type Answer = unknown
// First match wins. The number is how slow the answer is; what a page is about
// comes before what stands beside it, unless said otherwise.
const FIRST = 700
const SECOND = 1300
const THIRD = 1900
const routes: [RegExp, number, Answer | ((url: URL) => Answer)][] = [
  [/verify_credentials$/, 300, { ...me, source: { privacy: 'public', note: 'I am Alice', fields: [], follow_requests_count: 2 }, role: { id: '3', name: 'Admin', permissions: '1' } }],
  [/\/api\/v2\/instance$/, 500, instance],
  [/\/api\/eunha\/v1\/instance$/, 500, {}],
  [/chats\/unread_count$/, THIRD, { count: 2 }],
  [/unread_count$/, THIRD, { count: 3 }],
  [/\/preferences\/time_zones$/, SECOND, [{ value: 'Asia/Seoul', label: '(GMT+09:00) Seoul' }]],
  [/\/api\/eunha\/v1\/preferences$/, FIRST, preferences],
  [/\/api\/v1\/preferences$/, FIRST, { 'posting:default:visibility': 'public', 'posting:default:sensitive': false, 'posting:default:language': 'en', 'reading:expand:media': 'default', 'reading:expand:spoilers': false }],
  [/relay_preferences$/, SECOND, []],
  [/two_factor_authentication$/, SECOND, { otp_enabled: true, webauthn_enabled: false, required: false, recovery_codes_remaining: 8, webauthn_credentials: [], available: true }],
  [/v1\/sessions$/, SECOND, [1, 2, 3].map((n) => ({ id: String(n), ip: '192.0.2.1', user_agent: '', browser: 'Chrome', platform: 'Mac', description: 'Chrome on Mac', created_at: T0, updated_at: T0, current: n === 1 }))],
  [/authorized_applications$/, THIRD, [1, 2].map((n) => ({ id: String(n), name: `App ${n}`, website: null, scopes: ['read', 'write'], superapp: false, last_used_at: T0, created_at: T0 }))],
  [/login_activities/, THIRD, [1, 2, 3].map((n) => ({ id: String(n), authentication_method: 'password', provider: null, success: true, failure_reason: null, ip: '192.0.2.1', user_agent: '', browser: 'Chrome', platform: 'Mac', created_at: T0 }))],
  [/eunha\/v1\/email$/, FIRST, { email: 'alice@example.com', unconfirmed_email: null }],
  [/email_subscriptions$/, SECOND, (u) => u.pathname.includes('admin') ? { available: true, enabled: true, email_footer_text: '', roles: [], accounts: [] } : { available: true, enabled: false, subscribers: 0 }],
  [/statuses_cleanup$/, FIRST, { enabled: true, min_status_age: 1209600, keep_direct: true, keep_pinned: true, keep_polls: false, keep_media: false, keep_self_fav: true, keep_self_bookmark: true, min_favs: null, min_reblogs: null }],
  [/v1\/exports$/, FIRST, { storage: 123456, statuses: 340, follows: 2, followers: 120, lists: 2, mutes: 1, blocks: 1, domain_blocks: 0, bookmarks: 4, custom_filters: 1, backups: [], can_request_backup: true }],
  [/v1\/imports$/, SECOND, [{ id: '1', type: 'following', state: 'finished', overwrite: false, original_filename: 'following.csv', likely_mismatched: false, missing_status: false, total_items: 10, processed_items: 10, imported_items: 9, failure_count: 1, created_at: T0, finished_at: T0 }]],
  [/eunha\/v1\/applications$/, FIRST, [1, 2].map((n) => ({ id: String(n), name: `Bot ${n}`, website: null, scopes: ['read'], redirect_uris: [], created_at: T0 }))],
  [/chat_messages$/, FIRST, chat],
  [/chats\/name$/, SECOND, { name: null }],
  [/eunha\/v1\/chats$/, FIRST, (u) => u.searchParams.has('max_id') ? [] : [
    { id: '61', unread: true, accounts: [bob], last_status: chat[0] }, { id: '60', unread: false, accounts: [carol], last_status: message(90, carol, 'See you there') }, { id: '59', unread: false, accounts: [dave], last_status: message(80, dave, 'Thanks!') }]],
  [/conversations$/, FIRST, []],
  [/eunha\/v1\/ads$/, SECOND, []],
  [/terms_of_service\/interstitial$/, THIRD, null],
  [/eunha\/v1\/invite_tree$/, FIRST, { members: ['1', '3', '5', '6'].map((id, i) => ({ id, kind: 'member', parent_id: i ? '1' : null, username: `u${id}`, acct: `u${id}`, display_name: `U ${id}`, avatar: '', avatar_static: '', joined_at: T0 })), total: 4 }],
  [/invite_grants$/, SECOND, []],
  [/v1\/invites$/, FIRST, (u) => u.pathname.includes('admin') ? [1, 2, 3].map((n) => ({ id: String(n), code: `c${n}`, url: `https://example.invalid/invite/c${n}`, uses: 0, max_uses: 1, expires_at: null, expired: false, valid_for_use: true, autofollow: false, comment: null, created_at: T0, account: me })) : [1, 2, 3].map((n) => ({ id: String(n), code: `c${n}`, expired: false, valid_for_use: true, url: `https://example.invalid/invite/c${n}`, max_uses: 1, uses: 0, expires_at: null, autofollow: false, comment: null, created_at: T0, bypass_approval: false, grant: null, joined: { accounts: [], hidden: 0, pending: 0 } }))],
  [/eunha\/v1\/drafts/, SECOND, []],
  [/promoted_/, THIRD, { id: null, promoted: false }],
  // Lists of posts.
  [/(timelines|bookmarks|favourites|trends\/statuses)/, FIRST, (u) => {
    if (u.pathname.includes('/admin/')) return timeline(600, 6).map((p) => ({ ...p, requires_review: true }))
    const below = u.searchParams.get('max_id')
    const from = below ? Number(below) - 1 : 600
    return from < 540 ? [] : timeline(from)
  }],
  [/\/statuses\/\d+\/context$/, SECOND, { ancestors: [post(490)], descendants: [post(501, { in_reply_to_id: '500' }), post(502, { in_reply_to_id: '500' }), post(503, { in_reply_to_id: '502' })] }],
  [/\/statuses\/114\/context$/, SECOND, { ancestors: [], descendants: [] }],
  [/\/statuses\/114$/, FIRST, chat[0]],
  [/\/statuses\/500$/, FIRST, post(500, { in_reply_to_id: '490', in_reply_to_account_id: '3', media_attachments: [picture('m500', 1200, 800)] })],
  [/\/statuses\/\d+\/history$/, FIRST, [0, 1].map((n) => ({ content: `<p>${TEXTS[n]}</p>`, spoiler_text: '', sensitive: false, created_at: T0, account: bob, media_attachments: [], emojis: [], poll: null }))],
  [/\/statuses\/\d+\/(reblogged_by|favourited_by)$/, FIRST, [bob, carol, dave, eve]],
  [/statuses\/\d+\/reactions$/, SECOND, [{ name: '🎉', count: 2, me: false, accounts: [bob, dave] }]],
  [/\/statuses\/\d+\/quotes$/, FIRST, [post(520)]],
  [/\/statuses\/(\d+)$/, SECOND, (u) => post(u.pathname.split('/').pop()!)],
  // One account.
  [/accounts\/lookup$/, FIRST, (u) => u.searchParams.get('acct') === 'alice' ? me : bob],
  [/accounts\/relationships/, SECOND, (u) => ['1', '3', '4', '5', '6'].filter((id) => u.search.includes(id)).map(relationship)],
  [/accounts\/familiar_followers/, THIRD, (u) => ['3'].map((id) => ({ id: u.searchParams.get('id[]') ?? id, accounts: [dave, eve] }))],
  [/accounts\/\d+\/statuses$/, SECOND, (u) => u.searchParams.get('pinned') === 'true' ? [post(400, { pinned: true, account: bob })] : u.searchParams.get('max_id') ? [] : timeline(600).map((p) => ({ ...p, account: bob }))],
  [/accounts\/\d+\/featured_tags$/, THIRD, [{ id: '1', name: 'trains', url: '', statuses_count: 12, last_status_at: '2026-12-01' }]],
  [/accounts\/\d+\/(followers|following)$/, FIRST, [bob, carol, dave, eve]],
  [/accounts\/\d+\/endorsements$/, SECOND, [dave, eve]],
  [/accounts\/\d+\/(in_)?collections$/, THIRD, { collections: [collection('1', 'Train people')], partial_accounts: [] }],
  [/v1\/(blocks|mutes|follow_requests|directory)$/, FIRST, [bob, carol, dave, eve]],
  [/\/admin\/accounts$/, FIRST, [bob, carol, dave, eve].map((a) => admin(a as typeof me))],
  [/\/admin\/accounts\/\d+$/, FIRST, admin(bob as typeof me)],
  [/\/admin\/accounts\/\d+\/details$/, SECOND, { registration_application: null, trendable: false, follow_recommendation_suppressed: false }],
  [/\/admin\/account_moderation_notes/, THIRD, [{ id: '1', content: 'Kept an eye on.', created_at: T0, account: me }]],
  [/\/admin\/reports$/, FIRST, [report, { ...report, id: '8' }]],
  [/\/admin\/reports\/7$/, FIRST, report],
  [/\/admin\/reports\/7\/history$/, THIRD, []],
  [/\/admin\/report_notes/, THIRD, [{ id: '1', content: 'Seen before.', created_at: T0, account: me }]],
  [/\/admin\/settings$/, FIRST, settings],
  [/\/admin\/dashboard$/, FIRST, { pending_appeals_count: 1, pending_reports_count: 2, pending_tags_count: 3, pending_ad_reports_count: 0, pending_users_count: 1, pending_server_checks: 1 }],
  [/\/admin\/measures$/, SECOND, ['active_users', 'new_users', 'interactions', 'opened_reports', 'resolved_reports'].map((key) => ({ key, unit: null, total: '12', previous_total: '8', data: history.map((h, i) => ({ date: new Date(Number(h.day) * 1000).toISOString(), value: String(i) })) }))],
  [/\/admin\/dimensions$/, SECOND, ['languages', 'sources', 'servers', 'software_versions', 'space_usage'].map((key) => ({ key, data: [1, 2, 3, 4].map((n) => ({ key: `${key}${n}`, human_key: `Thing ${n}`, value: String(n * 10) })) }))],
  [/\/admin\/retention$/, THIRD, []],
  [/\/admin\/server_checks$/, FIRST, { checks: [], enabled: true }],
  [/\/admin\/rules$/, FIRST, [1, 2, 3].map((n) => ({ id: String(n), text: `Rule ${n}`, hint: 'Why', priority: n, translations: [], created_at: T0, updated_at: T0 }))],
  [/\/admin\/roles$/, FIRST, [1, 2].map((n) => ({ id: String(n), name: `Role ${n}`, permissions: '1', color: '', highlighted: false, collection_limit: 10, position: n, require_2fa: false, permissions_as_keys: ['administrator'], everyone: false, users_count: 1, can_update: true, can_destroy: true, created_at: T0, updated_at: T0 }))],
  [/\/admin\/custom_emojis$/, FIRST, []],
  [/\/admin\/domain_blocks$/, FIRST, [1, 2, 3].map((n) => ({ id: String(n), domain: `bad${n}.example`, digest: '', created_at: T0, severity: 'silence', reject_media: false, reject_reports: false, private_comment: null, public_comment: 'Spam', obfuscate: false }))],
  [/\/admin\/action_logs/, FIRST, []],
  [/\/admin\/trends\/tags$/, FIRST, ['trains', 'bread', 'seoul'].map((n) => tag(n, { requires_review: true }))],
  // The rest.
  [/admin\/announcements$/, FIRST, [1, 2].map((n) => ({ id: String(n), text: 'We are moving house', content: '<p>We are moving house</p>', published: true, published_at: T0, scheduled_at: null, starts_at: null, ends_at: null, all_day: false, notification_sent_at: null, created_at: T0, updated_at: T0 }))],
  [/v1\/announcements$/, SECOND, [announcement]],
  [/recipients$/, SECOND, [{ id: '3', acct: 'bob' }]],
  [/push_key$/, SECOND, { key: null }],
  [/roles\/-99$/, SECOND, { id: '-99', name: '', permissions: '65536', color: '', highlighted: false, collection_limit: 10, position: -1, require_2fa: false, permissions_as_keys: ['invite_users'], everyone: true, users_count: 4, can_update: true, can_destroy: false, created_at: T0, updated_at: T0 }],
  [/fasp\/providers$/, SECOND, []],
  [/moderation_subscriptions$/, SECOND, []],
  [/domain_blocks$/, FIRST, ['bad.example']],
  [/v2\/suggestions$/, SECOND, [carol, dave, eve].map((account) => ({ source: 'staff', sources: ['featured'], account }))],
  [/trends\/tags$/, FIRST, ['trains', 'bread', 'seoul', 'cameras', 'rain'].map((n) => tag(n))],
  [/trends\/links$/, FIRST, [card, { ...card, url: 'https://news.example/b' }].map((c) => ({ ...c, history }))],
  [/notifications\/policy$/, THIRD, { for_not_following: 'filter', for_not_followers: 'accept', for_new_accounts: 'accept', for_private_mentions: 'filter', for_limited_accounts: 'filter', summary: { pending_requests_count: 2, pending_notifications_count: 5 } }],
  [/notifications\/requests$/, FIRST, [{ id: '1', created_at: T0, updated_at: T0, notifications_count: '2', account: carol, last_status: post(33) }]],
  [/v1\/notifications$/, FIRST, (u) => u.searchParams.has('max_id') ? [] : [NOTIFY(99, 'mention', bob, { status: post(499) }), NOTIFY(98, 'favourite', carol, { status: post(498, { account: me }) }), NOTIFY(97, 'follow', dave), NOTIFY(96, 'reblog', eve, { status: post(497, { account: me }) }), NOTIFY(95, 'mention', bob, { status: post(496) }), NOTIFY(94, 'follow', eve)]],
  [/v1\/lists\/\d+$/, FIRST, list('1', 'Friends')],
  [/v1\/lists\/\d+\/accounts$/, SECOND, [bob, dave]],
  [/v1\/lists$/, SECOND, [list('1', 'Friends'), list('2', 'Trains')]],
  [/followed_tags$/, SECOND, ['trains', 'bread'].map((n) => tag(n))],
  [/v1\/tags\//, SECOND, tag('trains')],
  [/v2\/filters$/, FIRST, [{ id: '1', title: 'Football', context: ['home'], expires_at: null, filter_action: 'warn', keywords: [{ id: '1', keyword: 'goal', whole_word: true }], statuses: [] }]],
  [/v2\/search$/, FIRST, { accounts: [bob, carol, dave], statuses: timeline(600, 6), hashtags: [tag('trains')] }],
  [/v1\/collections\/\d+$/, FIRST, { collection: collection('1', 'Train people'), accounts: [bob, dave, eve] }],
  [/scheduled_statuses$/, FIRST, [{ id: '1', scheduled_at: '2027-02-01T00:00:00.000Z', params: { text: 'Later', visibility: 'public', media_ids: null, poll: null }, media_attachments: [] }]],
  [/extended_description$/, SECOND, { updated_at: T0, content: `<h2>About</h2><p>${TEXTS[2]}</p><p>${TEXTS[2]}</p>` }],
  [/instance\/rules$/, SECOND, instance.rules],
  [/instance\/domain_blocks$/, THIRD, []],
  [/instance\/privacy_policy$/, FIRST, { updated_at: T0, content: `<h2>Privacy</h2><p>${TEXTS[2]}</p><p>${TEXTS[2]}</p>` }],
  [/instance\/terms_of_service/, FIRST, { effective_date: '2026-01-01', effective: true, content: `<p>${TEXTS[2]}</p>`, succeeded_by: null }],
  [/disputes\/strikes$/, FIRST, []],
  [/custom_emojis$/, SECOND, []],
  [/translation_languages$/, SECOND, { en: ['ko'], und: ['ko', 'en'] }],
  [/markers$/, SECOND, {}],
]

const unmatched = new Set<string>()

async function start(page: Page, signedIn: boolean) {
  if (signedIn) {
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
      localStorage.setItem('eunha:active-account', '1')
      localStorage.setItem('eunha:me-id', '1')
      localStorage.setItem('eunha:me-account', JSON.stringify({ id: '1', acct: 'alice', defaultVisibility: 'public', displayName: 'Alice', avatar: '', avatarStatic: '', emojis: [], permissions: 1, followingCount: 2, followersCount: 120 }))
    })
  }
  await page.addInitScript(() => {
    type Shift = PerformanceEntry & { value: number; hadRecentInput: boolean; sources: { node?: Node; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[] }
    const name = (node?: Node): string => {
      const el = node instanceof Element ? node : node?.parentElement
      if (!el) return '(gone)'
      const mark = el.id ? `#${el.id}` : el.getAttribute('data-slot') ?? el.getAttribute('aria-label') ?? el.className.toString().split(' ').slice(0, 3).join('.')
      return `${el.tagName.toLowerCase()}[${mark}] "${(el.textContent ?? '').trim().slice(0, 40)}"`
    }
    const w = window as unknown as { shifts: unknown[]; heights: unknown[] }
    w.shifts = []
    w.heights = []
    new PerformanceObserver((entries) => {
      for (const entry of entries.getEntries() as Shift[]) {
        w.shifts.push({
          at: Math.round(entry.startTime), value: Number(entry.value.toFixed(4)), input: entry.hadRecentInput,
          what: entry.sources.map((s) => `${name(s.node)} y ${Math.round(s.previousRect.y)}>${Math.round(s.currentRect.y)} h ${Math.round(s.previousRect.height)}>${Math.round(s.currentRect.height)} x ${Math.round(s.previousRect.x)}>${Math.round(s.currentRect.x)}`),
        })
      }
    }).observe({ type: 'layout-shift', buffered: true })
  })
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.host === 'example.invalid') {
      await new Promise((r) => setTimeout(r, 900))
      return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="steelblue"/></svg>' }).catch(() => {})
    }
    if (!/^\/(api|nodeinfo|\.well-known)/.test(url.pathname)) return route.continue()
    const found = routes.find(([path]) => path.test(url.pathname))
    if (!found) unmatched.add(`${route.request().method()} ${url.pathname}`)
    if (route.request().method() !== 'GET' && !/measures|dimensions|retention/.test(url.pathname)) return route.fulfill({ json: {} })
    await new Promise((r) => setTimeout(r, found?.[1] ?? 1000))
    const json = !found ? [] : typeof found[2] === 'function' ? (found[2] as (u: URL) => unknown)(url) : found[2]
    await route.fulfill({ json }).catch(() => {})
  })
}

const PAGES: [string, boolean?][] = [
  ['/'], ['/local'], ['/public'], ['/@bob/500'], ['/@bob'], ['/@alice'], ['/@bob/media'], ['/@bob/featured'], ['/@bob/followers'], ['/@bob/following'],
  ['/@bob/500/favourites'], ['/@bob/500/reblogs'], ['/@bob/500/history'],
  ['/notifications'], ['/notifications/requests'], ['/messages'], ['/messages/@bob'], ['/@bob/114'],
  ['/lists'], ['/lists/1'], ['/explore'], ['/explore/posts'], ['/explore/tags'], ['/explore/links'], ['/explore/suggestions'], ['/explore/directory'],
  ['/search?q=trains'], ['/search'], ['/bookmarks'], ['/favourites'], ['/tags/trains'], ['/followed_tags'], ['/follow-requests'], ['/filters'], ['/collections'], ['/collections/1'],
  ['/blocked'], ['/muted'], ['/domain_blocks'], ['/scheduled'], ['/invites'], ['/invite-tree'], ['/about'], ['/privacy-policy'], ['/terms-of-service'],
  ['/settings'], ['/settings/account'], ['/settings/privacy'], ['/settings/preferences/appearance'], ['/settings/preferences/notifications'], ['/settings/statuses_cleanup'], ['/settings/export'], ['/settings/applications'],
  ['/disputes/strikes'],
  ['/admin/dashboard'], ['/admin/reports'], ['/admin/reports/7'], ['/admin/accounts'], ['/admin/accounts/3'], ['/admin/settings/branding'], ['/admin/settings/registrations'], ['/admin/rules'], ['/admin/roles'],
  ['/admin/domain_blocks'], ['/admin/trends/tags'], ['/admin/trends/statuses'], ['/admin/invites'], ['/admin/announcements'],
  ['/', false], ['/@bob', false], ['/@bob/500', false], ['/about', false], ['/explore/posts', false],
]
const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } }

// The skeletons on the page, and once the data is in, what is in their place.
const mark = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { held: { parent: Element; at: number; h: number; row: number; rows: number }[] }
  w.held = [...document.querySelectorAll('[role=status][aria-busy=true], [data-pending]')].map((el) => {
    let list = el
    while (list.children.length === 1) list = list.children[0]
    const box = el.getBoundingClientRect()
    return { parent: el.parentElement!, at: [...el.parentElement!.children].indexOf(el), h: Math.round(box.height), row: Math.round(list.children[0]?.getBoundingClientRect().height ?? 0), rows: list.children.length }
  })
})
const compare = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { held: { parent: Element; at: number; h: number; row: number; rows: number }[] }
  return (w.held ?? []).map(({ parent, at, h, row, rows }) => {
    const kids = [...parent.children].slice(at, at + 4)
    const h1 = (el?: Element) => Math.round(el?.getBoundingClientRect().height ?? 0)
    let list = kids[0]
    while (list && list.children.length === 1) list = list.children[0]
    return `${rows}x${row}=${h} | ${kids.map((k) => `${k.tagName.toLowerCase()}:${h1(k)}`).join(' ')} | in ${[...(list?.children ?? [])].slice(0, 5).map(h1).join(' ')}${parent.isConnected ? '' : ' (gone)'}`
  })
})

type Shift = { at: number; value: number; input: boolean; what: string[] }
async function write(page: Page, name: string, size: string) {
  const { shifts, height } = await page.evaluate(() => ({
    shifts: (window as unknown as { shifts: Shift[] }).shifts, height: document.documentElement.scrollHeight,
  })) as { shifts: Shift[]; height: number }
  const total = shifts.reduce((sum, s) => sum + s.value, 0)
  console.log(`MEASURE ${JSON.stringify({ name, size, total, height, shifts: shifts.filter((s) => s.value > 0.0004), unmatched: [...unmatched] })}`)
}
const slug = (path: string, signedIn: boolean) => `${signedIn ? '' : 'visitor'}${path.replace(/[^a-z0-9@]+/gi, '_')}` + (path === '/' ? 'home' : '')

for (const [size, viewport] of Object.entries(SIZES)) {
  test.describe(size, () => {
    test.use({ viewport, isMobile: size === 'phone', hasTouch: size === 'phone' })
    for (const [path, signedIn = true] of PAGES) {
      test(`${path} ${signedIn}`, async ({ page }) => {
        const name = slug(path, signedIn)
        await start(page, signedIn)
        await page.goto(path, { waitUntil: 'commit' })
        await page.waitForTimeout(620)
        await mark(page).catch(() => {})
        await page.waitForTimeout(4200)
        console.log(`ROWS ${name} ${size} :: ${(await compare(page).catch(() => ['?'])).join(' ;; ')}`)
        await write(page, name, size)
      })
    }

    for (const path of ['/', '/notifications', '/bookmarks']) {
      test(`more of ${path}`, async ({ page }) => {
        const name = `more${slug(path, true)}`
        await start(page, true)
        await page.goto(path)
        await page.waitForTimeout(4000)
        await page.evaluate(() => { (window as unknown as { shifts: unknown[] }).shifts = [] })
        // To the end before the next page is in, and what is there when it is.
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
        await page.waitForTimeout(500)
        await page.waitForTimeout(2500)
        await write(page, name, size)
      })
    }

    test('there and back', async ({ page }) => {
      await start(page, true)
      await page.goto('/')
      await page.waitForTimeout(4500)
      for (const path of ['/@bob', '/@bob/500', '/notifications', '/messages', '/explore', '/settings/account', '/lists/1', '/']) {
        await page.evaluate((to) => {
          (window as unknown as { shifts: unknown[] }).shifts = []
          history.pushState({}, '', to)
          window.dispatchEvent(new PopStateEvent('popstate', { state: {} }))
        }, path)
        await page.waitForTimeout(4500)
        await write(page, `then${slug(path, true)}`, size)
      }
      for (const path of ['lists/1', 'settings/account', 'explore', 'messages']) {
        await page.evaluate(() => { (window as unknown as { shifts: unknown[] }).shifts = [] })
        await page.goBack()
        await page.waitForTimeout(3500)
        await write(page, `back_${path.replace('/', '_')}`, size)
      }
    })
  })
}

// Pictures of a page while it loads and after, in the log: `PIC name part data`.
test.describe('pictures', () => {
  const pages: [string, boolean, string, 'light' | 'dark'][] = [
    ['/', true, 'phone', 'light'], ['/@bob', true, 'phone', 'light'], ['/@bob/500', true, 'phone', 'light'], ['/@bob/500/favourites', true, 'phone', 'light'],
    ['/notifications', true, 'phone', 'dark'], ['/settings/export', true, 'phone', 'light'], ['/settings/privacy', true, 'phone', 'dark'], ['/settings/account', true, 'phone', 'light'],
    ['/settings/preferences/notifications', true, 'phone', 'light'], ['/notifications/requests', true, 'phone', 'light'], ['/', false, 'phone', 'light'], ['/explore/suggestions', true, 'phone', 'light'],
    ['/admin/dashboard', true, 'phone', 'light'], ['/', true, 'desktop', 'light'], ['/@bob', true, 'desktop', 'dark'], ['/admin/dashboard', true, 'desktop', 'light'], ['/admin/invites', true, 'desktop', 'light'],
  ]
  for (const [path, signedIn, size, scheme] of pages) {
    test(`${path} ${signedIn} ${size}`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: SIZES[size as 'phone'], colorScheme: scheme, isMobile: size === 'phone', hasTouch: size === 'phone' })
      const page = await context.newPage()
      await start(page, signedIn)
      await page.goto(new URL(path, process.env.BASE_URL ?? test.info().project.use.baseURL).href, { waitUntil: 'commit' })
      const take = async (when: string) => {
        const data = (await page.screenshot({ type: 'jpeg', quality: 45, animations: 'allow' })).toString('base64')
        for (let i = 0; i * 3000 < data.length; i++) console.log(`PIC ${slug(path, signedIn)}-${size}-${when} ${i} ${data.slice(i * 3000, (i + 1) * 3000)}`)
      }
      await page.locator('#root > *').first().waitFor()
      await page.waitForTimeout(350)
      await take('loading')
      await page.waitForTimeout(4500)
      await take('loaded')
      await context.close()
    })
  }
})
