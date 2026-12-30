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
// feeds stay in the rail, as at every size.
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

  await sidebar.getByRole('searchbox', { name: 'Search' }).fill('hello world')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/search\?q=hello%20world$/)

  // The address changes just before the page does, whose sidebar is another.
  const box = sidebar.getByRole('searchbox', { name: 'Search' })
  await expect(box).toHaveValue('')
  // Its X empties it, ready to type in again, and goes with what it cleared.
  await box.fill('hello again')
  await sidebar.getByRole('button', { name: 'Clear' }).click()
  await expect(box).toHaveValue('')
  await expect(box).toBeFocused()
  await expect(sidebar.getByRole('button', { name: 'Clear' })).toHaveCount(0)
})

// The empty home timeline offers people to follow too, asking for 40 where the
// sidebar asks for 3. Its request comes after the sidebar's would, so once it
// is in, a sidebar that asked would have been seen.
test('a narrower window keeps the rail and asks for no sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const limits: (string | null)[] = []
  await signedIn(page)
  // What Explore opens on is not fetched ahead, which asks for 3 as well.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', { value: { saveData: true } })
  })
  await page.route('**/api/v2/suggestions**', (r) => {
    limits.push(new URL(r.request().url()).searchParams.get('limit'))
    return r.fulfill({ json: [] })
  })
  await page.goto('/')
  await expect(page.locator('aside.sidebar-frame').getByRole('link', { name: 'Explore', exact: true })).toBeVisible()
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

// A small server runs out of suggestions; the people of its directory whom the
// member does not follow yet take their place, as in the timeline.
test('who to follow falls back to the directory', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await signedIn(page)
  await page.route((url) => url.pathname === '/', async (r) => {
    const response = await r.fetch()
    const body = (await response.text()).replace('</head>', '<meta name="directory-has-people" content="true" /></head>')
    return r.fulfill({ response, body })
  })
  await page.route('**/api/v2/suggestions**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/directory**', (r) => r.fulfill({ json: [acct('6', 'mira', 'Mira'), acct('7', 'bora', 'Bora')] }))
  await page.route('**/api/v1/accounts/relationships**', (r) =>
    r.fulfill({ json: [{ id: '6', following: true, requested: false }, { id: '7', following: false, requested: false }] }))
  await page.goto('/')
  const suggestions = page
    .getByRole('complementary', { name: 'Sidebar' })
    .getByRole('region', { name: 'Who to follow' })
  await expect(suggestions.getByRole('link', { name: /Bora/ })).toBeVisible()
  await expect(suggestions.getByRole('button', { name: /Follow/ })).toBeVisible()
  await expect(suggestions.getByText('Mira')).toHaveCount(0)
})

// A moderator reviews the trending hashtags where they are shown: one awaiting
// review is allowed, one that trends is stopped, and a slip is taken back.
test('a moderator reviews trending hashtags in the sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await signedIn(page)
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: {
      ...acct('1', 'alice', 'Alice'), source: { privacy: 'public' },
      // `manage_taxonomies` alone.
      role: { id: '3', name: 'Moderator', permissions: String(1 << 8) },
    } }))
  await page.route('**/api/v1/trends/tags**', (r) => r.fulfill({ json: [{ ...tag('eunha', 9), id: '10' }] }))
  const asked: string[] = []
  await page.route('**/api/v1/admin/trends/tags**', (r) =>
    r.fulfill({ json: [
      { ...tag('eunha', 9), id: '10', trendable: true, usable: true, listable: true, requires_review: false },
      { ...tag('seoul', 6), id: '11', trendable: false, usable: true, listable: true, requires_review: true },
      { ...tag('spam', 6), id: '12', trendable: false, usable: true, listable: true, requires_review: false },
    ] }))
  await page.route('**/api/v1/admin/trends/tags/*/*', (r) => {
    asked.push(new URL(r.request().url()).pathname.split('/').slice(-2).join('/'))
    return r.fulfill({ json: {} })
  })
  await page.goto('/')
  const trends = page.getByRole('complementary', { name: 'Sidebar' }).getByRole('region', { name: 'Trending now' })
  const pending = trends.getByRole('group', { name: 'Pending review' })
  await expect(pending.getByRole('link', { name: /#seoul/ })).toBeVisible()
  await expect(trends.getByText('#spam')).toHaveCount(0)
  // Each of the two decisions has its icon.
  for (const name of ['Allow #seoul to trend', 'Keep #seoul from trending'])
    await expect(pending.getByRole('button', { name }).locator('svg')).toBeVisible()

  await pending.getByRole('button', { name: 'Allow #seoul to trend' }).click()
  await expect(pending).toHaveCount(0)
  await expect.poll(() => asked).toEqual(['11/approve'])

  await trends.getByRole('button', { name: 'More actions for #eunha' }).click()
  await page.getByRole('menuitem', { name: 'Keep #eunha from trending' }).click()
  await expect(page.getByRole('link', { name: /#eunha/ })).toHaveCount(0)
  await expect.poll(() => asked).toEqual(['11/approve', '10/reject'])

  await page.getByRole('listitem').filter({ hasText: '#eunha is kept from trending' }).getByRole('button', { name: 'Allow' }).click()
  await expect(trends.getByRole('link', { name: /#eunha/ })).toBeVisible()
  expect(asked).toEqual(['11/approve', '10/reject', '10/approve'])
})

test('a member who is no moderator has no buttons on trending hashtags', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await signedIn(page)
  await page.goto('/')
  const trends = page.getByRole('complementary', { name: 'Sidebar' }).getByRole('region', { name: 'Trending now' })
  await expect(trends.getByText('#eunha')).toBeVisible()
  await expect(trends.getByRole('button')).toHaveCount(0)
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
  // After every other card.
  expect(await sidebar.locator('section, article').last().getAttribute('aria-label')).toBe('Ad: Hanbit Coffee')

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

// An ad without a daily limit is there however often it was shown today.
test('a sidebar ad without a daily limit is not used up', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await signedIn(page)
  await page.addInitScript(() => {
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
    localStorage.setItem('eunha:ads:shown', JSON.stringify({ day, counts: { 8: 50, 9: 2 } }))
  })
  const ad = (id: string, advertiser: string, daily: number | null) => ({
    id, advertiser, domain: 'example.com', text: '',
    link: { url: 'https://example.com/', title: 'Look', description: '' }, image: null, daily_per_member: daily,
  })
  await page.route((url) => url.pathname === '/api/eunha/v1/ads', (r) =>
    r.fulfill({ json: { ads: [ad('9', 'Used Up', 2), ad('8', 'Always There', null)] } }))
  await page.route('**/api/eunha/v1/ads/*/impressions', (r) => r.fulfill({ status: 204 }))
  await page.goto('/')
  const sidebar = page.getByRole('complementary', { name: 'Sidebar' })
  await expect(sidebar.getByRole('article', { name: 'Ad: Always There' })).toBeVisible()
  await expect(sidebar.getByRole('article', { name: 'Ad: Used Up' })).toHaveCount(0)
})

// A new ad moved to the sidebar has no daily limit until one is asked for.
test('the ad form gives a new sidebar ad no daily limit', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: {
      id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', note: '', url: '', avatar: '', avatar_static: '',
      header: '', header_static: '', emojis: [], fields: [], followers_count: 0, following_count: 0, statuses_count: 0,
      created_at: '2026-01-01T00:00:00Z', source: { privacy: 'public' }, role: { id: '3', name: 'Owner', permissions: '1' },
    } }))
  const sent: { placement: string; daily_per_member: unknown }[] = []
  await page.route((url) => url.pathname === '/api/eunha/v1/admin/ads', (r) => {
    if (r.request().method() !== 'POST') return r.fulfill({ status: 500, json: {} })
    sent.push(r.request().postDataJSON())
    // Refused, so that the form stays for the next try.
    return r.fulfill({ status: 422, json: { error: 'no' } })
  })
  await page.goto('/admin/ads/new')
  await page.getByLabel('Advertiser', { exact: true }).fill('Hanbit Coffee')
  await page.getByLabel('Link', { exact: true }).fill('https://hanbitcoffee.kr/beans')
  await page.getByLabel('Link title').fill('Browse beans')
  const save = page.getByRole('button', { name: 'Create ad' })
  const noLimit = page.getByRole('checkbox', { name: 'No daily limit' })
  await expect(noLimit).toHaveCount(0)
  await save.click()
  await expect.poll(() => sent.at(-1)).toMatchObject({ placement: 'timeline', daily_per_member: 2 })

  await page.getByRole('radio', { name: 'Sidebar' }).click()
  await expect(noLimit).toBeChecked()
  await save.click()
  await expect.poll(() => sent.at(-1)).toMatchObject({ placement: 'sidebar', daily_per_member: '' })

  await noLimit.click()
  await page.getByLabel('Times one person sees it a day').fill('6')
  await save.click()
  await expect.poll(() => sent.at(-1)).toMatchObject({ placement: 'sidebar', daily_per_member: 6 })
})

// Saving an ad keeps its page open, and a picture is sent once however often
// the ad is saved after it.
test('saving an ad stays on its page', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: {
      ...acct('1', 'alice', 'Alice'), source: { privacy: 'public' }, role: { id: '3', name: 'Owner', permissions: '1' },
    } }))
  let ad = {
    id: '8', placement: 'sidebar', advertiser: 'Hanbit Coffee', domain: 'hanbitcoffee.kr', text: '20% off.',
    link: { url: 'https://hanbitcoffee.kr/beans', title: 'Browse beans', description: '' }, image: null as unknown,
    daily_per_member: null, hideable: true, in_timelines: true, timelines: [], language: null, signed_out: false,
    starts_at: null, ends_at: null, max_impressions: null, paused: false, status: 'running',
    totals: { shown: 0, clicked: 0, hidden: 0, reported: 0, shown_ever: 0 },
  }
  const asked: string[] = []
  await page.route('**/api/eunha/v1/admin/ads/8', (r) => {
    if (r.request().method() === 'PUT') {
      asked.push('ad')
      ad = { ...ad, text: r.request().postDataJSON().text }
    }
    return r.fulfill({ json: ad })
  })
  await page.route('**/api/eunha/v1/admin/ads/8/image', (r) => {
    asked.push('image')
    ad = { ...ad, image: { url: '/favicon.ico', blurhash: null, description: '' } }
    return r.fulfill({ json: ad })
  })
  await page.goto('/admin/ads/8/edit')
  const text = page.getByLabel('Text', { exact: true })
  await text.fill('30% off.')
  await page.locator('input[type=file]').setInputFiles({ name: 'beans.png', mimeType: 'image/png', buffer: Buffer.from('beans') })
  const save = page.getByRole('button', { name: 'Save changes' })
  await save.click()
  await expect(page.getByText('Ad saved.').first()).toBeVisible()
  await expect.poll(() => asked).toEqual(['ad', 'image'])
  await expect(page).toHaveURL(/\/admin\/ads\/8\/edit$/)
  await expect(text).toHaveValue('30% off.')
  await expect(page.locator('input[type=file]')).toHaveValue('')

  await expect(save).toBeEnabled()
  await save.click()
  await expect.poll(() => asked).toEqual(['ad', 'image', 'ad'])
  await expect(save).toBeEnabled()
  expect(asked).toEqual(['ad', 'image', 'ad'])
})

// Explore's box is the only one in a window too narrow for the sidebar, and
// would be a second one beside it.
test('explore has a search box where the sidebar is not shown', async ({ page }) => {
  await signedIn(page)
  await page.setViewportSize({ width: 1100, height: 900 })
  await page.goto('/explore/posts')
  await expect(page.locator('.right-sidebar')).toBeHidden()
  await expect(page.locator('.explore-search')).toBeVisible()
  await page.setViewportSize({ width: 1600, height: 900 })
  await expect(page.locator('.right-sidebar').getByRole('searchbox', { name: 'Search' })).toBeVisible()
  await expect(page.locator('.explore-search')).toBeHidden()
  await page.evaluate(() => { document.documentElement.dataset.layout = 'advanced' })
  await expect(page.locator('.explore-search')).toBeVisible()
})
