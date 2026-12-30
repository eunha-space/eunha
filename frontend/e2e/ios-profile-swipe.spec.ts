import { expect, test, type Page } from '@playwright/test'
import { namesGoWithTheRow } from './tab-names.ts'

// A profile's tabs go from one to another as the timelines do: on iPhone and
// iPad in a row the browser scrolls (`TimelineScroller`), on other phones
// after the finger (`TimelinePager`).

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'

const carol = {
  id: '7', username: 'carol', acct: 'carol', display_name: 'Carol', note: `<p>${'A long bio. '.repeat(40)}</p>`,
  url: 'https://example.invalid/@carol', uri: 'https://example.invalid/users/carol', avatar: '', avatar_static: '', header: '', header_static: '',
  followers_count: 0, following_count: 0, statuses_count: 3, created_at: '2026-01-01T00:00:00.000Z', last_status_at: null,
  emojis: [], fields: [], show_media: true, show_media_replies: true, show_featured: true,
}
const post = (id: string, text: string, media: unknown[] = []) => ({
  id, uri: `https://example.invalid/s/${id}`, url: `https://example.invalid/@carol/${id}`, created_at: '2026-01-01T00:00:00.000Z',
  account: carol, content: `<p>${text}</p>`, visibility: 'public', sensitive: false, spoiler_text: '',
  media_attachments: media, mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  reblog: null, poll: null, card: null, language: 'en',
})

async function open(page: Page, path = '/@carol') {
  const loads = { posts: 0, replies: 0, media: 0, featured: 0 }
  await page.route('**/api/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: { domain: 'example.invalid', title: 'Example', registrations: { enabled: false } } }))
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: carol }))
  await page.route('**/api/v1/accounts/7/endorsements**', (r) => {
    loads.featured++
    return r.fulfill({ json: [{ ...carol, id: '8', username: 'dave', acct: 'dave', display_name: 'Dave' }] })
  })
  await page.route('**/api/v1/accounts/7/collections**', (r) => r.fulfill({ json: { collections: [] } }))
  await page.route('**/api/v1/accounts/7/statuses**', (r) => {
    const params = new URL(r.request().url()).searchParams
    if (params.has('pinned') || params.has('max_id')) return r.fulfill({ json: [] })
    if (params.get('only_media') === 'true') {
      loads.media++
      return r.fulfill({ json: Array.from({ length: 40 }, (_, i) => post(String(500 - i), 'x', [
        { id: `m${i}`, type: 'image', url: '/missing.png', preview_url: '/missing.png', description: `photo ${i}.`, blurhash: null, meta: null },
      ])) })
    }
    if (params.get('exclude_replies') === 'false') {
      loads.replies++
      return r.fulfill({ json: Array.from({ length: 30 }, (_, i) => post(String(800 - i), `reply ${i}.`)) })
    }
    loads.posts++
    return r.fulfill({ json: Array.from({ length: 30 }, (_, i) => post(String(1000 - i), `post ${i}.`)) })
  })
  await page.goto(path)
  await expect(page.locator('.profile-tabs')).toBeVisible()
  return loads
}

const tabs = (page: Page) => page.getByRole('navigation', { name: 'Profile', exact: true })
const on = (page: Page, tab: string) =>
  expect(tabs(page).getByRole('link', { name: tab })).toHaveAttribute('aria-current', 'page')
const y = (page: Page) => page.evaluate(() => Math.round(window.scrollY))
const down = async (page: Page, to: number) => {
  // As a finger or the wheel does, this ends the page's hold on where it was
  // taken up from.
  await page.evaluate(() => window.dispatchEvent(new Event('wheel')))
  await page.evaluate((to) => window.scrollTo(0, to), to)
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
}
const tabsTop = (page: Page) => page.locator('.profile-tabs').evaluate((el) => Math.round(el.getBoundingClientRect().top))
// Where the tabs come to stay under the page's header.
const floor = (page: Page) => page.locator('.profile-tabs').evaluate((el) =>
  Math.ceil(el.previousElementSibling!.getBoundingClientRect().bottom + scrollY - parseFloat(getComputedStyle(el).top)))
const row = (page: Page) => page.locator('.timeline-scroller')
const place = (page: Page) => row(page).evaluate((el) => el.scrollLeft / el.clientWidth)
const slide = (page: Page, to: number) =>
  row(page).evaluate((el, to) => el.scrollTo({ left: to * el.clientWidth, behavior: 'smooth' }), to)

test.describe('on an iPhone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, userAgent: IPHONE })

  test('the names go with the row', async ({ page }) => {
    await open(page)
    await expect(page.getByText('post 0.')).toBeVisible()
    await namesGoWithTheRow(page, 'Posts', 'Replies')
  })

  test('the row goes from one tab to another, and what is over the tabs stays', async ({ page }) => {
    const loads = await open(page)
    await expect(page.getByText('post 0.')).toBeVisible()
    expect(loads).toEqual({ posts: 1, replies: 0, media: 0, featured: 0 })
    const entries = await page.evaluate(() => history.length)
    await row(page).evaluate((el) => { (el as unknown as { same: boolean }).same = true })
    await down(page, 100)
    const top = await tabsTop(page)

    await slide(page, 1)
    await expect(page).toHaveURL(/\/@carol\/with_replies$/)
    await on(page, 'Replies')
    await expect(page.getByText('reply 0.')).toBeInViewport()
    expect([await y(page), await tabsTop(page)]).toEqual([100, top])
    await slide(page, 2)
    await expect(page).toHaveURL(/\/@carol\/media$/)
    await on(page, 'Media')
    await expect(page.getByRole('img', { name: 'photo 0.' })).toBeInViewport()
    expect([await y(page), await tabsTop(page)]).toEqual([100, top])
    await slide(page, 3)
    await expect(page).toHaveURL(/\/@carol\/featured$/)
    await on(page, 'Featured')
    await expect(page.getByRole('link', { name: /Dave/ })).toBeInViewport()
    expect([await y(page), await tabsTop(page)]).toEqual([100, top])
    expect(await place(page)).toBe(3)
    await slide(page, 2)
    await on(page, 'Media')

    // One row, one history entry, and nothing asked for twice on the way in.
    expect(await row(page).evaluate((el) => (el as unknown as { same?: boolean }).same)).toBe(true)
    expect(await page.evaluate(() => history.length)).toBe(entries)
    expect(loads.featured).toBe(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    expect(await row(page).evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
  })

  test('each tab is taken up where it was left, under tabs that stay put', async ({ page }) => {
    const loads = await open(page)
    await expect(page.getByText('post 0.')).toBeVisible()
    const at = await floor(page)
    await down(page, at + 900)
    const top = await tabsTop(page)

    await slide(page, 1)
    await on(page, 'Replies')
    expect([await y(page), await tabsTop(page)]).toEqual([at, top])
    await slide(page, 2)
    await on(page, 'Media')
    expect([await y(page), await tabsTop(page)]).toEqual([at, top])
    await expect(page.getByRole('img', { name: 'photo 0.' })).toBeInViewport()
    await down(page, at + 300)
    // Featured is short, and still holds the tabs where they are.
    await slide(page, 3)
    await on(page, 'Featured')
    expect([await y(page), await tabsTop(page)]).toEqual([at, top])
    await slide(page, 2)
    await on(page, 'Media')
    await expect.poll(() => y(page)).toBe(at + 300)
    await slide(page, 1)
    await on(page, 'Replies')
    await slide(page, 0)
    await on(page, 'Posts')
    await expect.poll(() => y(page)).toBe(at + 900)
    expect(await tabsTop(page)).toBe(top)
    expect(loads.posts).toBe(1)
  })
})

// Touches are sent through Chromium's DevTools.
test.describe('on another phone', { tag: '@chromium' }, () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  const drag = async (page: Page, from: [number, number], to: [number, number], halfway?: () => Promise<void>) => {
    const cdp = await page.context().newCDPSession(page)
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', part: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{
        x: from[0] + (to[0] - from[0]) * part, y: from[1] + (to[1] - from[1]) * part }] })
    await send('touchStart', 0)
    for (let i = 1; i <= 20; i++) await send('touchMove', i / 20)
    await halfway?.()
    await page.waitForTimeout(150)
    await send('touchEnd', 1)
  }

  test('a finger across the posts brings in the tab beside, but not one over the tabs', async ({ page }) => {
    await open(page)
    await expect(page.getByText('post 0.')).toBeVisible()
    await drag(page, [350, 200], [60, 203])
    await page.waitForTimeout(400)
    await on(page, 'Posts')

    const at = await floor(page)
    await down(page, at + 900)
    const top = await tabsTop(page)
    await drag(page, [350, 500], [60, 503], async () => {
      await expect(page.locator('.timeline-peek').getByText('reply 0.')).toBeInViewport()
      expect(await tabsTop(page)).toBe(top)
    })
    await expect(page).toHaveURL(/\/with_replies$/)
    await on(page, 'Replies')
    expect([await y(page), await tabsTop(page)]).toEqual([at, top])
    await drag(page, [60, 500], [350, 503])
    await on(page, 'Posts')
    await expect.poll(() => y(page)).toBe(at + 900)
  })
})

test('focusing a tab that stays under the header does not scroll the page', async ({ page }) => {
  await open(page)
  await expect(page.getByText('post 0.')).toBeVisible()
  const at = await floor(page)
  await down(page, at + 900)
  await tabs(page).getByRole('link', { name: 'Media' }).focus()
  expect(await y(page)).toBe(at + 900)
})

test('a click on a tab takes it up where it was left', async ({ page }) => {
  await open(page)
  await expect(page.getByText('post 0.')).toBeVisible()
  const entries = await page.evaluate(() => history.length)
  const at = await floor(page)
  await down(page, at + 900)
  // By the mouse alone: `click` first scrolls to what it clicks, which in
  // WebKit takes no account of the tabs' own scroll margin.
  const click = async (name: string) => {
    const box = (await tabs(page).getByRole('link', { name }).boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }
  await click('Media')
  await on(page, 'Media')
  await expect(page.getByRole('img', { name: 'photo 0.' })).toBeInViewport()
  expect(await y(page)).toBe(at)
  await click('Posts')
  await on(page, 'Posts')
  await expect.poll(() => y(page)).toBe(at + 900)
  expect(await page.evaluate(() => history.length)).toBe(entries)
})
