import { expect, test, type Page } from '@playwright/test'

// Saved: the posts a member bookmarked and those they liked, in two tabs that
// go from one to the other as the timelines do (`HeadingTabs`,
// `TimelinePager`).

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'

const bob = {
  id: '3', username: 'bob', acct: 'bob', display_name: 'Bob', note: '', url: 'https://example.invalid/@bob',
  uri: 'https://example.invalid/users/bob', avatar: '', avatar_static: '', header: '', header_static: '',
  followers_count: 0, following_count: 0, statuses_count: 0, created_at: '2026-01-01T00:00:00.000Z',
  last_status_at: null, emojis: [], fields: [], locked: false, bot: false, group: false,
}
const post = (id: number, text: string) => ({
  id: String(id), account: bob, content: `<p>${text}</p>`, created_at: '2026-01-01T00:00:00.000Z',
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: `https://example.invalid/s/${id}`, url: `https://example.invalid/@bob/${id}`,
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
  media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
})

// Two pages of bookmarks, whose cursor (77) is in the `Link` header alone and
// is no post's id, and one of likes.
async function open(page: Page, path = '/bookmarks') {
  const asked: (string | null)[] = []
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: { domain: 'example.invalid', title: 'Example', registrations: { enabled: false } } }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    ...bob, id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', source: { privacy: 'public' },
  } }))
  await page.route('**/api/v1/bookmarks**', (r) => {
    const from = new URL(r.request().url()).searchParams.get('max_id')
    asked.push(from)
    if (from === null) {
      return r.fulfill({
        json: Array.from({ length: 30 }, (_, i) => post(1000 - i, `bookmark ${i}.`)),
        headers: { Link: '<https://example.invalid/api/v1/bookmarks?limit=20&max_id=77>; rel="next", <https://example.invalid/api/v1/bookmarks?limit=20&min_id=99>; rel="prev"' },
      })
    }
    return r.fulfill({ json: from === '77' ? [post(5000, 'the oldest bookmark')] : [] })
  })
  // Late enough for its placeholder to be drawn first.
  await page.route('**/api/v1/favourites**', async (r) => {
    await new Promise((done) => setTimeout(done, 200))
    await r.fulfill({ json: [post(990, 'a liked post')] })
  })
  await page.goto(path)
  return asked
}

const tabs = (page: Page) => page.getByRole('navigation', { name: 'Saved' })
const on = (page: Page, tab: string) =>
  expect(tabs(page).getByRole('link', { name: tab })).toHaveAttribute('aria-current', 'page')
const tabsTop = (page: Page) => tabs(page).evaluate((el) => Math.round(el.getBoundingClientRect().top))
// Where the tabs come to stay as the page scrolls.
const floor = (page: Page) => tabs(page).evaluate((el) =>
  Math.ceil(el.previousElementSibling!.getBoundingClientRect().bottom + scrollY - parseFloat(getComputedStyle(el).top)))
const y = (page: Page) => page.evaluate(() => Math.round(window.scrollY))
const down = async (page: Page, to: number) => {
  await page.evaluate(() => window.dispatchEvent(new Event('wheel')))
  await page.evaluate((to) => window.scrollTo(0, to), to)
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
}

test('one row leads to both, and each tab is taken up where it was left', async ({ page }) => {
  await open(page, '/')
  const rail = page.locator('aside.sidebar-frame')
  await expect(rail.getByRole('link', { name: 'Saved' })).toBeVisible()
  await expect(rail.getByRole('link', { name: 'Bookmarks' })).toHaveCount(0)
  await expect(rail.getByRole('link', { name: 'Likes' })).toHaveCount(0)
  await rail.getByRole('link', { name: 'Saved' }).click()
  await expect(page).toHaveURL(/\/bookmarks$/)
  await expect(page.getByRole('heading', { name: 'Saved' })).toBeVisible()
  await on(page, 'Bookmarks')
  await expect(page.getByText('bookmark 0.')).toBeVisible()
  const entries = await page.evaluate(() => history.length)
  const at = await floor(page)
  await down(page, at + 900)
  const top = await tabsTop(page)
  // By the mouse alone: `click` can scroll to what it clicks.
  const click = async (name: string) => {
    const box = (await tabs(page).getByRole('link', { name }).boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }

  await click('Likes')
  await expect(page).toHaveURL(/\/favourites$/)
  await on(page, 'Likes')
  await expect(page.getByText('a liked post')).toBeInViewport()
  // Short as it is, it holds the tabs where they are.
  expect([await y(page), await tabsTop(page)]).toEqual([at, top])
  await expect(rail.getByRole('link', { name: 'Saved' })).toHaveClass(/bg-muted /)

  await click('Bookmarks')
  await expect(page).toHaveURL(/\/bookmarks$/)
  await expect.poll(() => y(page)).toBe(at + 900)
  expect(await page.evaluate(() => history.length)).toBe(entries)
})

test('the address of the likes opens their tab', async ({ page }) => {
  await open(page, '/favourites')
  await on(page, 'Likes')
  await expect(page.getByText('a liked post')).toBeVisible()
})

test('a list goes on from where the server says the next page starts', async ({ page }) => {
  const asked = await open(page)
  await expect(page.getByText('bookmark 0.')).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect(page.getByText('the oldest bookmark')).toBeVisible()
  await expect(page.getByText('End', { exact: true })).toBeVisible()
  expect(asked.filter((from) => from !== null)).toEqual(['77'])
})

test.describe('on an iPhone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, userAgent: IPHONE })

  test('the row goes from one tab to the other, and back to where it was left', async ({ page }) => {
    const slide = (to: number) =>
      page.locator('.timeline-scroller').evaluate((el, to) => el.scrollTo({ left: to * el.clientWidth, behavior: 'smooth' }), to)
    await open(page)
    await expect(page.getByText('bookmark 0.')).toBeVisible()
    const at = await floor(page)
    await down(page, at + 900)
    const top = await tabsTop(page)

    await slide(1)
    await expect(page).toHaveURL(/\/favourites$/)
    await on(page, 'Likes')
    await expect(page.getByText('a liked post')).toBeInViewport()
    expect([await y(page), await tabsTop(page)]).toEqual([at, top])

    await slide(0)
    await expect(page).toHaveURL(/\/bookmarks$/)
    await on(page, 'Bookmarks')
    await expect.poll(() => y(page)).toBe(at + 900)
  })
})
