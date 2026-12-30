import { test, type Page } from '@playwright/test'
const person = (id: string, acct: string, name: string) => ({
  id, username: acct, acct, display_name: name, note: '<p>필름 사진과 바다</p>', url: `https://example.invalid/@${acct}`,
  uri: `https://example.invalid/users/${acct}`, avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 3, following_count: 2, statuses_count: 1, created_at: '2026-01-01T00:00:00.000Z', last_status_at: null,
  locked: false, bot: false, group: false, discoverable: true, indexable: true,
})
const me = person('1', 'alice', '지혁')
const people = [person('3', 'haneul', '하늘'), person('4', 'seojun', '서준'), person('5', 'minji', '민지')]
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#8fb7d9"/><path d="M0 260 160 120l140 120 120-90 220 120v90H0z" fill="#5d8a83"/></svg>`
const media = (id: string) => ({ id, type: 'image', url: `/pic/${id}.svg`, preview_url: `/pic/${id}.svg`, remote_url: null, meta: null, description: null, blurhash: null })
const post = (id: string, who: typeof me, text: string, extra = {}) => ({
  id, created_at: '2026-01-01T00:00:00.000Z', in_reply_to_id: null, in_reply_to_account_id: null, sensitive: false, spoiler_text: '',
  visibility: 'public', language: 'ko', uri: `https://example.invalid/s/${id}`, url: `https://example.invalid/@${who.acct}/${id}`,
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null, content: `<p>${text}</p>`, reblog: null, account: who,
  media_attachments: [], mentions: [], tags: [], emojis: [], card: null, poll: null, favourited: false, reblogged: false, muted: false, bookmarked: false, ...extra,
})
async function signedIn(page: Page, theme: string) {
  await page.addInitScript((theme) => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1'); localStorage.setItem('eunha:me-id', '1'); localStorage.setItem('eunha-theme', theme)
  }, theme)
  await page.route('**/pic/**', (r) => r.fulfill({ contentType: 'image/svg+xml', body: svg }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: { ...me, source: { privacy: 'public', note: '', fields: [] } } }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/featured_tags**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/1/following**', (r) => r.fulfill({ json: people }))
  await page.route('**/api/v2/suggestions**', (r) => r.fulfill({ json: people.map((account) => ({ source: 'global', sources: [], account })) }))
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: people.map((p) => ({ id: p.id, following: false, followed_by: false, requested: false })) }))
  let n = 0
  await page.route('**/api/v2/media', (r) => r.fulfill({ json: media(`m${++n}`) }))
  await page.route('**/api/v1/media/**', (r) => r.fulfill({ json: media(r.request().url().split('/').pop()!) }))
}
const shot = async (page: Page, name: string) => { await page.waitForTimeout(500); await page.screenshot({ path: `look/${name}.jpg`, type: 'jpeg', quality: 80 }) }
const png = (name: string) => ({ name, mimeType: 'image/svg+xml', buffer: Buffer.from(svg) })
for (const [device, use] of [['phone', { viewport: { width: 393, height: 740 }, hasTouch: true, isMobile: true }], ['desktop', { viewport: { width: 1440, height: 900 } }]] as const) {
  for (const theme of ['light', 'dark']) {
    test.describe(`${device} ${theme}`, () => {
      test.use({ ...use, locale: 'ko-KR', deviceScaleFactor: 2 })
      const id = `${device}-${theme}`
      test('group', async ({ page }) => {
        await signedIn(page, theme)
        await page.goto('/messages')
        if (device === 'phone') await page.locator('.compose-fab').click()
        else await page.locator('button', { hasText: /^새/ }).last().click()
        await page.getByRole('dialog').getByRole('button', { name: '그룹 만들기' }).click()
        for (const p of people) await page.getByRole('dialog').getByRole('option', { name: new RegExp(p.display_name) }).click()
        await shot(page, `${id}-group`)
      })
      test('chat', async ({ page }) => {
        await signedIn(page, theme)
        const mention = { id: '1', username: 'alice', acct: 'alice', url: me.url }
        const a = post('20', people[0], '토요일 몇 시에 만날까?', { visibility: 'direct', mentions: [mention] })
        const b = post('21', people[0], '나는 세 시가 좋아', { visibility: 'direct', mentions: [mention], in_reply_to_id: '20', in_reply_to_account_id: '3' })
        await page.route('**/api/v1/statuses/21', (r) => r.fulfill({ json: b }))
        await page.route('**/api/v1/statuses/20', (r) => r.fulfill({ json: a }))
        await page.route('**/api/v1/statuses/21/context', (r) => r.fulfill({ json: { ancestors: [a], descendants: [] } }))
        await page.goto('/@haneul/21')
        const row = page.locator('[data-message]').first()
        await row.hover(); await page.locator('button:has(svg.lucide-reply)').first().click({ force: true })
        let n = 0
        await page.route('**/api/v2/media', (r) => ++n > 1 ? r.fulfill({ status: 422, json: { error: '안 됨' } }) : r.fulfill({ json: media('m1') }))
        await page.locator('input[type=file]').last().setInputFiles([png('a.svg'), png('b.svg')])
        await page.waitForTimeout(800)
        await shot(page, `${id}-chat`)
      })
    })
  }
}
