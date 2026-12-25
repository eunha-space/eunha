import { expect, test, type Page } from '@playwright/test'

// Mentions and hashtags in a bio, a profile field, an announcement and a
// post's edit history open here rather than on the server they came from
// (hooks/use-content-links.ts); posts themselves are in post-content.spec.ts.
// Every request is stubbed.
const person = (id: string, acct: string, extra: Record<string, unknown> = {}) => ({
  id, username: acct.split('@')[0], acct, display_name: '', note: '',
  url: `https://${acct.split('@')[1] ?? 'example.invalid'}/@${acct.split('@')[0]}`,
  uri: `https://${acct.split('@')[1] ?? 'example.invalid'}/users/${acct.split('@')[0]}`,
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 0,
  created_at: '2026-01-01T00:00:00Z', last_status_at: null, locked: false, bot: false, group: false,
  ...extra,
})
const carol = person('3', 'carol@other.example')

const MENTION = '<span class="h-card"><a href="https://other.example/@carol" class="u-url mention" target="_blank">@<span>carol</span></a></span>'
const NOBODY = '<span class="h-card"><a href="https://gone.example/@nobody" class="u-url mention" target="_blank">@<span>nobody</span></a></span>'
const HASHTAG = '<a href="https://troll.example/tags/Birds" class="mention hashtag" rel="tag" target="_blank">#<span>Birds</span></a>'

async function stub(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    ...person('1', 'alice'), source: { privacy: 'public' }, role: { id: '1', name: '', permissions: '0' },
  } }))
  await page.route('**/api/v1/markers', (r) => r.fulfill({ json: {} }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/*/statuses**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/tags/**', (r) => r.fulfill({ json: { name: 'Birds', url: '', history: [], following: false } }))
  // Only Carol can be found by the address her mention links to.
  await page.route('**/api/v2/search**', (r) => {
    const q = new URL(r.request().url()).searchParams.get('q')
    r.fulfill({ json: { accounts: q === carol.url ? [carol] : [], statuses: [], hashtags: [] } })
  })
}

// A mark on the page's window, which a full page load would drop.
const stayed = (page: Page) => page.evaluate(() => (window as { stayed?: boolean }).stayed === true)
const mark = (page: Page) => page.evaluate(() => { (window as { stayed?: boolean }).stayed = true })

test("a bio's mentions and a field's hashtags open here, in this tab or another", async ({ page, context }) => {
  await stub(page)
  const bob = person('2', 'bob@troll.example', {
    note: `<p>Friends with ${MENTION} and ${NOBODY}</p>`,
    fields: [{ name: 'Likes', value: HASHTAG, verified_at: null }],
  })
  await page.route('**/api/v1/accounts/lookup**', (r) => {
    const acct = new URL(r.request().url()).searchParams.get('acct')
    r.fulfill({ json: acct === carol.acct ? carol : bob })
  })
  await page.goto('/@bob@troll.example')

  // Every link is to a page here, so opening one in another tab opens the
  // same page a click does.
  const mention = page.locator('.rich-text a.mention', { hasText: 'carol' })
  await expect(mention).toHaveAttribute('href', `/resolve?uri=${encodeURIComponent(carol.url)}`)
  await expect(mention).not.toHaveAttribute('target')
  await expect(page.getByRole('link', { name: '#Birds' })).toHaveAttribute('href', '/tags/Birds')
  const [tab] = await Promise.all([
    context.waitForEvent('page'),
    mention.click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] }),
  ])
  await tab.waitForURL(/\/resolve\?uri=/)
  await tab.close()
  await expect(page).toHaveURL(/\/@bob@troll\.example$/)

  await mark(page)
  await mention.click()
  await expect(page).toHaveURL(/\/@carol@other\.example$/)
  expect(await stayed(page)).toBe(true)

  await page.goBack()
  await expect(page).toHaveURL(/\/@bob@troll\.example$/)
  await page.getByRole('link', { name: '#Birds' }).click()
  await expect(page).toHaveURL(/\/tags\/Birds$/)
  expect(await stayed(page)).toBe(true)

  // No one is found for this one, so the page offers its address instead.
  await page.goBack()
  await page.locator('.rich-text a.mention', { hasText: 'nobody' }).click()
  await expect(page.getByText('Nothing was found at that address.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'https://gone.example/@nobody' })).toHaveAttribute('href', 'https://gone.example/@nobody')
})

test('a signed-out visitor can follow a mention too', async ({ page }) => {
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: carol }))
  await page.route('**/api/v1/accounts/*/statuses**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/search**', (r) => r.fulfill({ json: { accounts: [carol], statuses: [], hashtags: [] } }))
  await page.goto(`/resolve?uri=${encodeURIComponent(carol.url)}`)
  await expect(page).toHaveURL(/\/@carol@other\.example$/)
})

test("an announcement's mentions and hashtags open here", async ({ page }) => {
  await stub(page)
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: carol }))
  await page.route('**/api/v1/announcements**', (r) => r.fulfill({ json: [{
    id: '1', content: `<p>Thanks ${MENTION} for ${HASHTAG}</p>`, starts_at: null, ends_at: null,
    all_day: false, published_at: '2026-09-01T12:00:00Z', updated_at: '2026-09-01T12:00:00Z', read: true,
    mentions: [{ id: '3', username: 'carol', acct: carol.acct, url: carol.url }],
    statuses: [], tags: [{ name: 'Birds', url: 'https://troll.example/tags/birds' }], emojis: [], reactions: [],
  }] }))
  await page.goto('/')
  await page.getByRole('button', { name: 'Show announcements' }).click()
  const panel = page.getByRole('region', { name: 'Announcements' })
  await expect(panel.locator('a.hashtag')).toHaveAttribute('href', '/tags/Birds')

  await mark(page)
  await panel.locator('a.mention', { hasText: 'carol' }).click()
  await expect(page).toHaveURL(/\/@carol@other\.example$/)
  expect(await stayed(page)).toBe(true)
})

test("an earlier version's mentions open here", async ({ page }) => {
  await stub(page)
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: carol }))
  await page.route('**/api/v1/statuses/*/history', (r) => r.fulfill({ json: [{
    content: `<p>Hi ${MENTION}</p>`, spoiler_text: '', sensitive: false, created_at: '2026-01-01T00:00:00Z',
    account: person('2', 'bob@troll.example'), media_attachments: [], emojis: [],
  }] }))
  await page.goto('/@bob@troll.example/1/history')

  await mark(page)
  await page.locator('.status-content a.mention').click()
  await expect(page).toHaveURL(/\/@carol@other\.example$/)
  expect(await stayed(page)).toBe(true)
})

test("a remote account's hover card links to its profile on its own server", async ({ page }) => {
  await stub(page)
  // The profile is served from a host other than the handle's domain.
  const remote = person('2', 'bob@troll.example', { url: 'https://social.troll.example/@bob' })
  const local = person('4', 'dana')
  const post = (id: string, account: unknown) => ({
    id, account, content: '<p>Hello</p>', created_at: '2026-01-01T00:00:00Z', sensitive: false,
    spoiler_text: '', visibility: 'public', language: 'en', uri: `https://example.invalid/statuses/${id}`,
    url: null, replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
    media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
  })
  await page.unroute('**/api/v1/timelines/**')
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [post('20', remote), post('21', local)] }))
  await page.goto('/')

  await page.getByRole('link', { name: 'bob', exact: true }).hover()
  const card = page.locator('[data-slot="hover-card-content"]')
  const original = card.getByRole('link', { name: /Open original page/ })
  await expect(original).toHaveAttribute('href', 'https://social.troll.example/@bob')
  await expect(original).toHaveAttribute('target', '_blank')
  await expect(original).toContainText('social.troll.example')

  await page.mouse.move(0, 0)
  await expect(card).toHaveCount(0)
  await page.getByRole('link', { name: 'dana', exact: true }).hover()
  await expect(card).toBeVisible()
  await expect(card.getByRole('link', { name: /Open original page/ })).toHaveCount(0)
})

test("a hover card shows a long server's address in full, under the words it does not fit beside", async ({ page }) => {
  await stub(page)
  const host = 'social.community.long-domain.example'
  const remote = person('2', 'bob@troll.example', { url: `https://${host}/@bob` })
  await page.unroute('**/api/v1/timelines/**')
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [{
    id: '20', account: remote, content: '<p>Hello</p>', created_at: '2026-01-01T00:00:00Z', sensitive: false,
    spoiler_text: '', visibility: 'public', language: 'en', uri: 'https://example.invalid/statuses/20',
    url: null, replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
    media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
  }] }))
  await page.goto('/')

  await page.getByRole('link', { name: 'bob', exact: true }).hover()
  const address = page.locator('[data-slot="hover-card-content"]').getByText(host, { exact: true })
  await expect(address).toBeVisible()
  // Cut to an ellipsis, it would be wider than the room it is given.
  expect(await address.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})
