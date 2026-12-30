import { expect, test, type Page } from '@playwright/test'
import { namesGoWithTheRow } from './tab-names.ts'

// All and Mentions go from one to the other as the timelines do: on iPhone and
// iPad in a row the browser scrolls (`TimelineScroller`), on other phones after
// the finger (`TimelinePager`).

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'

const bob = {
  id: '3', username: 'bob', acct: 'bob', display_name: 'Bob', note: '', url: 'https://example.invalid/@bob',
  uri: 'https://example.invalid/users/bob', avatar: '', avatar_static: '', header: '', header_static: '',
  followers_count: 0, following_count: 0, statuses_count: 0, created_at: '2026-01-01T00:00:00.000Z',
  last_status_at: null, emojis: [], fields: [], locked: false, bot: false, group: false,
}
const mention = (id: number, text: string) => ({
  id: String(id), type: 'mention', created_at: '2026-01-01T00:00:00.000Z', account: bob,
  status: {
    id: String(id), account: bob, content: `<p>${text}</p>`, created_at: '2026-01-01T00:00:00.000Z',
    sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
    uri: `https://example.invalid/s/${id}`, url: `https://example.invalid/@bob/${id}`,
    replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
    media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
  },
})

async function open(page: Page, path = '/notifications') {
  const seen = { all: 0, mentions: 0, marked: 0 }
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: { domain: 'example.invalid', title: 'Example', registrations: { enabled: false } } }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    ...bob, id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', source: { privacy: 'public' },
  } }))
  await page.route('**/api/v1/markers', (r) => {
    if (r.request().method() === 'POST') seen.marked++
    return r.fulfill({ json: {} })
  })
  await page.route('**/api/v1/notifications**', (r) => {
    const params = new URL(r.request().url()).searchParams
    if (params.has('max_id')) return r.fulfill({ json: [] })
    if (params.has('types[]')) {
      seen.mentions++
      return r.fulfill({ json: [mention(990, 'said to you')] })
    }
    seen.all++
    return r.fulfill({ json: Array.from({ length: 30 }, (_, i) => mention(1000 - i, `item ${i}.`)) })
  })
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.goto(path)
  await expect(tabs(page)).toBeVisible()
  return seen
}

const tabs = (page: Page) => page.locator('.heading-tabs')
const on = (page: Page, tab: string) =>
  expect(tabs(page).getByRole('link', { name: tab })).toHaveAttribute('aria-current', 'page')
const y = (page: Page) => page.evaluate(() => Math.round(window.scrollY))
const down = async (page: Page, to: number) => {
  await page.evaluate(() => window.dispatchEvent(new Event('wheel')))
  await page.evaluate((to) => window.scrollTo(0, to), to)
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
}
const tabsTop = (page: Page) => tabs(page).evaluate((el) => Math.round(el.getBoundingClientRect().top))

test.describe('on an iPhone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, userAgent: IPHONE })

  const slide = (page: Page, to: number) =>
    page.locator('.timeline-scroller').evaluate((el, to) => el.scrollTo({ left: to * el.clientWidth, behavior: 'smooth' }), to)

  test('the names go with the row', async ({ page }) => {
    await open(page)
    await expect(page.getByText('item 0.')).toBeVisible()
    await namesGoWithTheRow(page, 'All', 'Mentions')
  })

  test('the row goes from one tab to the other, and back to where it was left', async ({ page }) => {
    const seen = await open(page)
    await expect(page.getByText('item 0.')).toBeVisible()
    const entries = await page.evaluate(() => history.length)
    await down(page, 900)
    const top = await tabsTop(page)

    await slide(page, 1)
    await expect(page).toHaveURL(/\/notifications\/mentions$/)
    await on(page, 'Mentions')
    await expect(page.getByText('said to you')).toBeInViewport()
    expect(await tabsTop(page)).toBe(top)

    await slide(page, 0)
    await expect(page).toHaveURL(/\/notifications$/)
    await on(page, 'All')
    await expect.poll(() => y(page)).toBe(900)
    expect(await page.evaluate(() => history.length)).toBe(entries)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    expect(seen.mentions).toBe(1)
  })
})

test.describe('on another phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  test.skip(({ browserName }) => browserName !== 'chromium', 'touches are sent through Chromium’s DevTools')

  const drag = async (page: Page, from: number, to: number, halfway?: () => Promise<void>) => {
    const cdp = await page.context().newCDPSession(page)
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: 500 }] })
    await send('touchStart', from)
    for (let i = 1; i <= 20; i++) await send('touchMove', from + ((to - from) * i) / 20)
    await halfway?.()
    await page.waitForTimeout(150)
    await send('touchEnd', to)
  }

  test('a finger brings in the tab beside, and one put back is not read', async ({ page }) => {
    const seen = await open(page, '/notifications/mentions')
    await expect(page.getByText('said to you')).toBeVisible()
    // Looked at on its way in, and put back.
    await drag(page, 60, 200, async () => {
      await expect(page.locator('.timeline-peek').getByText('item 0.')).toBeVisible()
    })
    await expect(page.locator('.timeline-peek')).toHaveCount(0)
    await on(page, 'Mentions')
    expect(seen.marked).toBe(0)

    await drag(page, 60, 350)
    await expect(page).toHaveURL(/\/notifications$/)
    await on(page, 'All')
    await expect(page.getByText('item 0.')).toBeVisible()
    await expect.poll(() => seen.marked).toBe(1)
    await drag(page, 350, 60)
    await expect(page).toHaveURL(/\/notifications\/mentions$/)
    await on(page, 'Mentions')
  })
})
