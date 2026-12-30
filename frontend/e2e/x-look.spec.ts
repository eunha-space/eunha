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
      test('composer', async ({ page }) => {
        await signedIn(page, theme)
        await page.goto('/')
        await page.getByRole('button', { name: '새 게시물', exact: true }).first().click()
        await page.locator('.compose-panel input[type=file]').setInputFiles([png('a.svg'), png('b.svg')])
        await page.locator('.compose-panel textarea').first().fill('주말에 다녀온 바다')
        await page.locator('.compose-panel button:has(svg.lucide-clock)').first().click()
        await page.getByTestId('schedule-at').fill('2031-01-01T09:00')
        await page.locator('.compose-panel h2').click()
        await shot(page, `${id}-composer`)
      })
      test('group', async ({ page }) => {
        await signedIn(page, theme)
        await page.goto('/messages')
        if (device === 'phone') await page.locator('.compose-fab').click(); else { await page.waitForTimeout(800); await page.keyboard.press('m'); await page.waitForTimeout(500); await page.keyboard.press('Escape'); await page.locator('button:has(svg)', { hasText: '새' }).first().click() }
        for (const p of people.slice(0, 2)) await page.getByRole('dialog').getByRole('option', { name: new RegExp(p.display_name) }).click()
        await shot(page, `${id}-group`)
      })
      test('profile', async ({ page }) => {
        await signedIn(page, theme)
        await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: { ...me, header: '/pic/h.svg', header_static: '/pic/h.svg' } }))
        await page.route('**/api/v1/accounts/1/statuses**', (r) => r.fulfill({ json: [] }))
        await page.goto('/@alice')
        await page.getByRole('button', { name: '프로필 편집' }).first().click()
        await shot(page, `${id}-profile`)
      })
      test('search', async ({ page }) => {
        await signedIn(page, theme)
        await page.goto('/search')
        await page.locator('.page-frame form:not([role=search]) input').fill('연친소')
        await shot(page, `${id}-search`)
        await page.keyboard.press('Escape'); await page.locator('.page-frame form:not([role=search]) input').blur()
        await page.keyboard.press('?')
        await shot(page, `${id}-shortcuts`)
      })
      test('viewer and quote', async ({ page }) => {
        await signedIn(page, theme)
        const p = post('10', people[0], '바다 사진', { media_attachments: [media('m9')], quote_approval: { automatic: ['public'], manual: [], current_user: 'automatic' } })
        await page.route('**/api/v1/statuses/10', (r) => r.fulfill({ json: p }))
        await page.route('**/api/v1/statuses/10/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
        await page.goto('/@haneul/10')
        await page.locator('[data-post] button:has(img)').first().click()
        await shot(page, `${id}-viewer`)
        await page.keyboard.press('Escape'); await page.waitForTimeout(400)
        await page.locator('[data-post] button:has(svg.lucide-repeat-2), [data-post] button[aria-label*="인용"]').first().click()
        await page.getByRole('menuitem', { name: /인용/ }).first().click()
        await shot(page, `${id}-quote`)
      })
    })
  }
}
