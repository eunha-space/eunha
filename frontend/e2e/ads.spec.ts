import { expect, test } from '@playwright/test'

// The server's ads go between a timeline's posts where its staff set them:
// labelled first, with no buttons of a post, and a menu to hide one, which
// leaves a line to undo it.
const acct = (id: string, username: string, name: string) => ({
  id, username, acct: username, display_name: name, note: '',
  url: `https://example.invalid/@${username}`, uri: `https://example.invalid/users/${username}`,
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 3, following_count: 9, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
})
const post = (id: string, text: string) => ({
  id, account: acct('6', 'mira', 'Mira'), content: `<p>${text}</p>`, created_at: '2026-01-01T00:00:00Z',
  in_reply_to_id: null, in_reply_to_account_id: null, sensitive: false, spoiler_text: '',
  visibility: 'public', language: 'en', uri: `https://example.invalid/${id}`, url: `https://example.invalid/@mira/${id}`,
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
  media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
})

const ad = {
  id: '7',
  advertiser: 'Hanbit Coffee',
  domain: 'hanbitcoffee.kr',
  text: '20% off your first bag of beans.',
  link: { url: 'https://hanbitcoffee.kr/beans', title: 'Browse beans', description: '' },
  image: null,
  daily_per_member: 2,
}

test('an ad sits after the posts its staff set, and can be hidden and brought back', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...acct('1', 'alice', 'Alice'), source: { privacy: 'public' } } }))
  await page.route('**/api/v1/timelines/home**', (r) =>
    r.fulfill({
      json: new URL(r.request().url()).searchParams.get('max_id')
        ? []
        : Array.from({ length: 4 }, (_, i) => post(String(100 - i), `post number ${i + 1}.`)),
    }))
  await page.route((url) => url.pathname === '/api/eunha/v1/ads', (r) => r.fulfill({ json: { first_after: 2, every: 10, ads: [ad] } }))
  const impressions: string[] = []
  await page.route('**/api/eunha/v1/ads/7/impressions', (r) => {
    impressions.push(r.request().url())
    return r.fulfill({ status: 204 })
  })
  let hidden = 0
  await page.route('**/api/eunha/v1/ads/7/hide', (r) => {
    hidden += r.request().method() === 'PUT' ? 1 : -1
    return r.fulfill({ status: 204 })
  })

  await page.goto('/')
  const card = page.getByRole('article', { name: 'Ad: Hanbit Coffee' })
  await expect(card).toBeVisible()
  await expect(card.getByText('Ad', { exact: true })).toBeVisible()
  await expect(card.getByRole('link', { name: /Browse beans/ })).toHaveAttribute('rel', /sponsored/)
  // Not a post: nothing to reply to, repost or like.
  await expect(card.getByRole('button', { name: /Reply|Repost|Like/ })).toHaveCount(0)

  // After the second post, before the third.
  const order = await page.locator('[data-post], [data-ad]').evaluateAll((els) =>
    els.map((el) => (el.hasAttribute('data-ad') ? 'ad' : el.textContent?.match(/post number \d/)?.[0] ?? '')),
  )
  expect(order.slice(0, 4)).toEqual(['post number 1', 'post number 2', 'ad', 'post number 3'])
  await expect.poll(() => impressions.length).toBe(1)

  await card.getByRole('button', { name: 'Ad options' }).click()
  await page.getByRole('menuitem', { name: 'Hide this ad' }).click()
  await expect(card).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: 'Ad hidden' })).toBeVisible()
  await expect.poll(() => hidden).toBe(1)

  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByRole('article', { name: 'Ad: Hanbit Coffee' })).toBeVisible()
  await expect.poll(() => hidden).toBe(0)
})

// The advertiser and the site are each named once, whatever the link's title.
test('an ad does not repeat its advertiser or its site', async ({ page }) => {
  await page.route('**/api/v1/timelines/public**', (r) =>
    r.fulfill({ json: new URL(r.request().url()).searchParams.get('max_id') ? [] : [post('100', 'post number 1.'), post('99', 'post number 2.')] }))
  await page.route((url) => url.pathname === '/api/eunha/v1/ads', (r) =>
    r.fulfill({ json: { first_after: 1, every: 10, ads: [{ ...ad, link: { ...ad.link, title: ad.advertiser } }] } }))
  await page.route('**/api/eunha/v1/ads/7/impressions', (r) => r.fulfill({ status: 204 }))
  await page.goto('/local')
  const card = page.getByRole('article', { name: 'Ad: Hanbit Coffee' })
  await expect(card.getByText('Hanbit Coffee', { exact: true })).toHaveCount(1)
  await expect(card.getByText('hanbitcoffee.kr', { exact: true })).toHaveCount(1)
  await expect(card.getByRole('link', { name: 'hanbitcoffee.kr' })).toBeVisible()
})

// An ad its staff made one nobody can hide: a visitor's hide from before does
// not hold, and its menu only says why it is there.
test('an ad nobody can hide has no Hide, and shows though it was hidden before', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('eunha:ads:hidden', JSON.stringify(['7'])))
  await page.route('**/api/v1/timelines/public**', (r) =>
    r.fulfill({
      json: new URL(r.request().url()).searchParams.get('max_id')
        ? []
        : Array.from({ length: 4 }, (_, i) => post(String(100 - i), `post number ${i + 1}.`)),
    }))
  await page.route((url) => url.pathname === '/api/eunha/v1/ads', (r) =>
    r.fulfill({ json: { first_after: 2, every: 10, ads: [{ ...ad, hideable: false }] } }))
  await page.route('**/api/eunha/v1/ads/7/impressions', (r) => r.fulfill({ status: 204 }))
  await page.goto('/local')
  const card = page.getByRole('article', { name: 'Ad: Hanbit Coffee' })
  await expect(card).toBeVisible()
  await card.getByRole('button', { name: 'Ad options' }).click()
  await expect(page.getByRole('menuitem', { name: 'Why am I seeing this ad?' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Hide this ad' })).toHaveCount(0)
})

// A sidebar ad stands in between posts where there is no sidebar, and leaves
// them to the sidebar when the window grows one.
test('a sidebar ad goes between posts only where there is no sidebar', async ({ page }) => {
  await page.route('**/api/v1/timelines/public**', (r) =>
    r.fulfill({
      json: new URL(r.request().url()).searchParams.get('max_id')
        ? []
        : Array.from({ length: 4 }, (_, i) => post(String(100 - i), `post number ${i + 1}.`)),
    }))
  // However often it was shown today: it has no daily limit.
  await page.addInitScript(() => {
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
    localStorage.setItem('eunha:ads:shown', JSON.stringify({ day, counts: { 7: 50 } }))
  })
  const sidebarAd = { ...ad, placement: 'sidebar', daily_per_member: null }
  await page.route((url) => url.pathname === '/api/eunha/v1/ads', (r) => {
    const query = new URL(r.request().url()).searchParams
    const given = query.get('placement') === 'sidebar' || query.get('sidebar') === 'false'
    return r.fulfill({ json: { first_after: 2, every: 10, ads: given ? [sidebarAd] : [] } })
  })
  await page.route('**/api/eunha/v1/ads/7/impressions', (r) => r.fulfill({ status: 204 }))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/local')
  const card = page.getByRole('article', { name: 'Ad: Hanbit Coffee' })
  await expect(card).toBeVisible()

  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByRole('complementary', { name: 'Sidebar' }).getByRole('article', { name: 'Ad: Hanbit Coffee' })).toBeVisible()
  await expect(card).toHaveCount(1)
})

test('no ads come between posts when the server has none', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...acct('1', 'alice', 'Alice'), source: { privacy: 'public' } } }))
  await page.route('**/api/v1/timelines/home**', (r) =>
    r.fulfill({ json: new URL(r.request().url()).searchParams.get('max_id') ? [] : [post('100', 'only post.')] }))
  await page.route((url) => url.pathname === '/api/eunha/v1/ads', (r) => r.fulfill({ json: { first_after: 5, every: 15, ads: [] } }))
  await page.goto('/')
  await expect(page.getByText('only post.')).toBeVisible()
  await expect(page.locator('[data-ad]')).toHaveCount(0)
})

// A server that does not know ads, or answers them oddly, still shows its
// posts: an ad's failure never takes the timeline down.
for (const [what, answer] of [
  ['a list', []],
  ['an object without ads', { error: 'nope' }],
  ['ads of the wrong shape', { first_after: 1, every: 5, ads: [{ id: 7 }, null] }],
] as const) {
  test(`the timeline shows its posts when the ads answer is ${what}`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
      localStorage.setItem('eunha:active-account', '1')
    })
    await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
      r.fulfill({ json: { ...acct('1', 'alice', 'Alice'), source: { privacy: 'public' } } }))
    await page.route('**/api/v1/timelines/home**', (r) =>
      r.fulfill({
        json: new URL(r.request().url()).searchParams.get('max_id')
          ? []
          : Array.from({ length: 3 }, (_, i) => post(String(100 - i), `post number ${i + 1}.`)),
      }))
    await page.route((url) => url.pathname === '/api/eunha/v1/ads', (r) => r.fulfill({ json: answer }))
    await page.goto('/')
    await expect(page.getByText('post number 3.')).toBeVisible()
    await expect(page.locator('[data-ad]')).toHaveCount(0)
  })
}
