import { expect, test } from '@playwright/test'

const acct = (id: string, a: string, n: string) => ({
  id, acct: a, username: a.split('@')[0], display_name: n, avatar: '', avatar_static: '',
  emojis: [], fields: [], url: '', note: '', locked: false,
})
const tag = (name: string, accounts = 3) => ({
  name, url: '', following: true,
  history: [{ day: '1', uses: '5', accounts: String(accounts) }, { day: '0', uses: '2', accounts: '2' }],
})

async function signedIn(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/lists', (r) => r.fulfill({ json: [{ id: '1', title: 'Friends' }] }))
  await page.route('**/api/v1/followed_tags**', (r) => r.fulfill({ json: [tag('rust')] }))
  await page.route('**/api/v1/trends/tags**', (r) => r.fulfill({ json: [tag('eunha', 9)] }))
  await page.route('**/api/v2/suggestions**', (r) =>
    r.fulfill({ json: [{ source: 'global', account: acct('5', 'sohu@seoul.earth', 'Sohu') }] }))
  await page.route('**/api/v1/accounts/relationships**', (r) =>
    r.fulfill({ json: [{ id: '5', following: false, followed_by: false, requested: false }] }))
}

// On a wide window search, trends and suggestions sit on the right. The
// feeds stay in the rail, as at every size, and so does its Search button.
test('a wide window shows the right sidebar beside the rail\'s feeds', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await signedIn(page)
  await page.goto('/')
  const sidebar = page.getByRole('complementary', { name: 'Sidebar' })
  const rail = page.locator('aside.sidebar-frame')
  await expect(rail.getByRole('link', { name: 'Friends' })).toHaveAttribute('href', '/lists/1')
  await expect(rail.getByRole('link', { name: '#rust' })).toBeVisible()
  await expect(sidebar.getByText('#eunha')).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Friends' })).toHaveCount(0)
  await expect(sidebar.getByRole('link', { name: '#rust' })).toHaveCount(0)
  await expect(sidebar.getByText('11 people in the past 2 days')).toBeVisible()
  await expect(sidebar.getByRole('button', { name: /Follow/ })).toBeVisible()
  await expect(rail.getByRole('link', { name: 'Search', exact: true })).toBeVisible()

  await sidebar.getByRole('searchbox', { name: 'Search' }).fill('hello world')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/search\?q=hello%20world$/)
})

// The empty home timeline offers people to follow too, asking for 40 where the
// sidebar asks for 3. Its request comes after the sidebar's would, so once it
// is in, a sidebar that asked would have been seen.
test('a narrower window keeps Search and asks for no sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const limits: (string | null)[] = []
  await signedIn(page)
  await page.route('**/api/v2/suggestions**', (r) => {
    limits.push(new URL(r.request().url()).searchParams.get('limit'))
    return r.fulfill({ json: [] })
  })
  await page.goto('/')
  await expect(page.locator('aside.sidebar-frame').getByRole('link', { name: 'Search', exact: true })).toBeVisible()
  await expect(page.getByRole('complementary', { name: 'Sidebar' })).toHaveCount(0)
  await expect.poll(() => limits).toContain('40')
  expect(limits.filter((limit) => limit !== '40')).toEqual([])
})

// (`remote-handles` in divergences.toml).
test('who to follow shows which server someone is on', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await signedIn(page)
  await page.goto('/')
  const suggestions = page
    .getByRole('complementary', { name: 'Sidebar' })
    .getByRole('region', { name: 'Who to follow' })
  await expect(suggestions.getByText('@sohu@seoul.earth', { exact: true })).toBeVisible()
  await expect(suggestions.getByRole('link', { name: /Sohu/ })).toHaveAttribute('href', '/@sohu@seoul.earth')
})

// The rest of the suggestions are on Explore's People tab, which the rail
// does not offer while nothing trends.
test('who to follow leads to all the suggestions', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await signedIn(page)
  await page.goto('/')
  const sidebar = page.getByRole('complementary', { name: 'Sidebar' })
  await sidebar.getByRole('region', { name: 'Who to follow' }).getByRole('link', { name: 'View all' }).click()
  await expect(page).toHaveURL(/\/explore\/suggestions$/)
})

// A sidebar ad is labelled as a timeline's is, stays as the reader goes from
// page to page, counted once, and can be hidden.
test('a sidebar ad shows in the right sidebar, is counted once, and can be hidden', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await signedIn(page)
  await page.route((url) => url.pathname === '/api/eunha/v1/ads', (r) =>
    r.fulfill({
      json: new URL(r.request().url()).searchParams.get('placement') === 'sidebar'
        ? { ads: [{
            id: '8', advertiser: 'Hanbit Coffee', domain: 'hanbitcoffee.kr', text: '20% off.',
            link: { url: 'https://hanbitcoffee.kr/beans', title: 'Browse beans', description: '' },
            image: null, daily_per_member: 1,
          }] }
        : { first_after: 5, every: 15, ads: [] },
    }))
  let counted = 0
  await page.route('**/api/eunha/v1/ads/8/impressions', (r) => {
    counted++
    return r.fulfill({ status: 204 })
  })
  let hidden = 0
  await page.route('**/api/eunha/v1/ads/8/hide', (r) => {
    hidden += r.request().method() === 'PUT' ? 1 : -1
    return r.fulfill({ status: 204 })
  })
  await page.goto('/')
  const sidebar = page.getByRole('complementary', { name: 'Sidebar' })
  const ad = sidebar.getByRole('article', { name: 'Ad: Hanbit Coffee' })
  await expect(ad).toBeVisible()
  await expect(ad.getByText('Ad', { exact: true })).toBeVisible()
  await expect(ad.getByRole('link', { name: /Browse beans/ })).toHaveAttribute('rel', /sponsored/)
  await expect.poll(() => counted).toBe(1)

  // Another page draws another sidebar, with the same ad.
  await page.locator('aside.sidebar-frame').getByRole('link', { name: 'Explore' }).click()
  await expect(page).toHaveURL(/\/explore/)
  await expect(ad).toBeVisible()

  await ad.getByRole('button', { name: 'Ad options' }).click()
  await page.getByRole('menuitem', { name: 'Hide this ad' }).click()
  await expect(ad).toHaveCount(0)
  await expect.poll(() => hidden).toBe(1)
  await sidebar.getByRole('button', { name: 'Undo' }).click()
  await expect(ad).toBeVisible()
  await expect.poll(() => hidden).toBe(0)
  expect(counted).toBe(1)
})
