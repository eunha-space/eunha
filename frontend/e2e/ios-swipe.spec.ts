import { expect, test, type Page } from '@playwright/test'
import { finger } from './row-finger.ts'
import { litNames, namesGoWithTheRow } from './tab-names.ts'

import { streaming } from './streaming.ts'

// On iPhone and iPad the timelines are places in a row the browser scrolls
// (`TimelineScroller`). The other phones' swipe is in mobile-gestures.spec.ts.

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
})

const bob = { id: '2', username: 'bob', acct: 'bob', display_name: 'Bob', avatar: '', url: 'https://example.com/@bob', emojis: [], fields: [] }
const post = (id: string, text: string) => ({
  id, uri: `https://example.com/s/${id}`, url: `https://example.com/@bob/${id}`, created_at: new Date().toISOString(),
  account: bob, content: `<p>${text}</p>`, visibility: 'public', sensitive: false, spoiler_text: '',
  media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  reblog: null, poll: null, card: null, language: 'en', favourited: false, bookmarked: false,
})
const names = ['home', 'local', 'other'] as const

async function open(page: Page) {
  const loads = { home: 0, local: 0, other: 0 }
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '', avatar_static: '', source: { privacy: 'public' },
  } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    domain: 'community.example', title: 'Community', registrations: { enabled: false },
    configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
  } }))
  await page.route('**/api/v1/timelines/**', (r) => {
    const url = r.request().url()
    if (url.includes('max_id')) return r.fulfill({ json: [] })
    const name = url.includes('/home') ? 'home' : url.includes('local=true') ? 'local' : 'other'
    loads[name]++
    return r.fulfill({ json: Array.from({ length: 30 }, (_, i) => post(String(1000 - i), `${name} ${i}.`)) })
  })
  await page.goto('/')
  await expect(page.getByText('home 0.')).toBeVisible()
  return loads
}

const on = (page: Page, tab: string) =>
  expect(page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name: tab })).toHaveAttribute('aria-current', 'page')
const row = (page: Page) => page.locator('.timeline-scroller')
const place = (page: Page) => row(page).evaluate((el) => el.scrollLeft / el.clientWidth)
// As the browser's own scrolling goes there after a finger lets go.
const slide = (page: Page, to: number) =>
  row(page).evaluate((el, to) => el.scrollTo({ left: to * el.clientWidth, behavior: 'smooth' }), to)

test('the row comes to rest at another timeline, and the page goes there', async ({ page }) => {
  const loads = await open(page)
  // Nothing is on its way in.
  await expect(page.locator('.timeline-peek')).toHaveCount(0)
  expect(loads.home).toBe(1)
  expect(await place(page)).toBe(0)

  await row(page).evaluate((el) => { (el as unknown as { same: boolean }).same = true })
  await slide(page, 1)
  await expect(page).toHaveURL(/\/local$/)
  await on(page, 'localhost')
  await expect(page.getByText('local 0.')).toBeInViewport()
  expect(await place(page)).toBe(1)
  await expect(page.locator('.timeline-peek')).toHaveCount(0)
  await slide(page, 2)
  await on(page, 'Elsewhere')
  await slide(page, 1)
  await on(page, 'localhost')
  expect(loads.other).toBe(1)

  // It is one row throughout: a new one would miss a finger that comes down
  // before the browser has it ready to scroll.
  expect(await row(page).evaluate((el) => (el as unknown as { same?: boolean }).same)).toBe(true)

  // The page itself has no more to scroll sideways or, in the row, down.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  expect(await row(page).evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
})

test('the bar goes with the row, moved by the scrolling', async ({ page }) => {
  await open(page)
  const bar = page.locator('[data-slot="timeline-indicator"]')
  const rest = (await bar.boundingBox())!
  await finger(page, 'touchstart', 1)
  await row(page).evaluate((el) => {
    el.style.scrollSnapType = 'none'
    el.scrollLeft = el.clientWidth / 2
  })
  await expect.poll(async () => (await bar.boundingBox())!.x).toBeGreaterThan(rest.x + 10)
  await expect(page.getByText('local 0.')).toBeInViewport()
  // Moved by the scrolling, not by a script.
  expect(await bar.evaluate((el) => [el.style.transform, el.getAnimations()[0]?.timeline?.constructor.name])).toEqual(['', 'ScrollTimeline'])
  // Back where it was, nothing has changed.
  await row(page).evaluate((el) => { el.scrollLeft = 0 })
  await finger(page, 'touchend', 1)
  await expect(page.locator('.timeline-peek')).toHaveCount(0)
  await on(page, 'Following')
  await expect.poll(async () => (await bar.boundingBox())!.x).toBeLessThan(rest.x + 10)
  await row(page).evaluate((el) => { el.style.scrollSnapType = '' })
  await slide(page, 1)
  await on(page, 'localhost')
})

test('the last of the way, once a finger lets go, is quick', async ({ page }) => {
  await open(page)
  await finger(page, 'touchstart')
  await row(page).evaluate((el) => {
    el.style.scrollSnapType = 'none'
    el.scrollLeft = el.clientWidth * 0.6
  })
  await expect(page.locator('.timeline-peek')).toHaveCount(1)
  // The finger leaves, and the browser takes the row on a little, and then no
  // further.
  const drawn = await row(page).evaluate(async (el) => {
    const touch = { identifier: 1, target: el, clientX: 200, clientY: 500 }
    el.dispatchEvent(Object.assign(new Event('touchend', { bubbles: true }), { touches: [], changedTouches: [touch] }))
    for (const part of [0.65, 0.7]) {
      el.scrollLeft = el.clientWidth * part
      await new Promise(requestAnimationFrame)
    }
    const drawn = []
    while (el.scrollLeft < el.clientWidth && drawn.length < 200) {
      drawn.push(el.scrollLeft)
      await new Promise(requestAnimationFrame)
    }
    return drawn
  })
  // Neither in one jump nor creeping. Counted in frames, as a slow machine only
  // draws fewer.
  expect(drawn.length).toBeLessThan(18)
  expect(drawn).toEqual([...drawn].sort((a, b) => a - b))
  await on(page, 'localhost')
  expect(await place(page)).toBe(1)
  // The browser has the row again.
  expect(await row(page).evaluate((el) => el.style.scrollSnapType)).toBe('')
})

test('a finger that catches the row on the last of the way finds it there', async ({ page }) => {
  await open(page)
  await finger(page, 'touchstart')
  await row(page).evaluate((el) => {
    el.style.scrollSnapType = 'none'
    el.scrollLeft = el.clientWidth * 0.6
  })
  await expect(page.locator('.timeline-peek')).toHaveCount(1)
  const at = await row(page).evaluate(async (el) => {
    const touch = { identifier: 1, target: el, clientX: 200, clientY: 500 }
    const send = (type: string, touches: object[]) =>
      el.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches, changedTouches: [touch] }))
    send('touchend', [])
    for (const part of [0.65, 0.7]) {
      el.scrollLeft = el.clientWidth * part
      await new Promise(requestAnimationFrame)
    }
    await new Promise(requestAnimationFrame)
    send('touchstart', [touch])
    return el.scrollLeft / el.clientWidth
  })
  expect(at).toBe(1)
  // Under a finger the page stays.
  await page.waitForTimeout(300)
  await on(page, 'Following')
  await finger(page, 'touchend')
  await on(page, 'localhost')
})

test('the names go with the row too, before the page does', async ({ page }) => {
  await open(page)
  await namesGoWithTheRow(page, 'Following', 'localhost')
  await slide(page, 1)
  await on(page, 'localhost')
  expect(await litNames(page)).toEqual(['localhost'])
  await slide(page, 2)
  await on(page, 'Elsewhere')
  expect(await litNames(page)).toEqual(['Elsewhere'])
})

test('without a scroll timeline a script moves the names', async ({ page }) => {
  // As in Safari before 26.
  await page.addInitScript(() => { delete (window as unknown as { ScrollTimeline?: unknown }).ScrollTimeline })
  await open(page)
  await namesGoWithTheRow(page, 'Following', 'localhost')
  await slide(page, 1)
  await on(page, 'localhost')
  expect(await litNames(page)).toEqual(['localhost'])
})

test('a finger that has the row again before the page is drawn keeps it', async ({ page }) => {
  await open(page)
  // The address changes as the page starts to be drawn.
  await row(page).evaluate((el) => {
    const look = () => {
      if (location.pathname === '/local') el.scrollTo({ left: 2 * el.clientWidth, behavior: 'smooth' })
      else setTimeout(look)
    }
    look()
    el.scrollTo({ left: el.clientWidth, behavior: 'smooth' })
  })
  await on(page, 'Elsewhere')
  await expect(page).toHaveURL(/\/public$/)
  expect(await place(page)).toBe(2)
  await expect(page.getByText('other 0.')).toBeInViewport()
})

test('the row is never left between two timelines, nor on one the page is not', async ({ page }) => {
  await open(page)
  // Caught on its way and let go of there.
  await finger(page, 'touchstart', 1)
  await row(page).evaluate((el) => {
    el.style.scrollSnapType = 'none'
    el.scrollLeft = 0.7 * el.clientWidth
  })
  await page.waitForTimeout(400)
  expect(await place(page)).toBeCloseTo(0.7, 1)
  await finger(page, 'touchend', 1)
  await on(page, 'localhost')
  await expect.poll(() => place(page)).toBe(1)

  // Another finger is down somewhere else, and stays there.
  await finger(page, 'touchstart', 2)
  await finger(page, 'touchstart', 3, '[data-slot="timeline-tabs"]')
  await slide(page, 2)
  await finger(page, 'touchend', 2)
  await on(page, 'Elsewhere')
})

test('each timeline is a layer of its own before a finger comes', async ({ page }) => {
  // Safari takes the row back from a finger on a button or a picture if a layer
  // is made in it as the finger sets off, which only a real one shows.
  await open(page)
  const places = page.locator('.timeline-place')
  await expect(places).toHaveCount(3)
  expect(await places.evaluateAll((all) => all.map((it) => getComputedStyle(it).willChange))).toEqual(['transform', 'transform', 'transform'])
})

test('each timeline is taken up where it was left, never without posts', async ({ page }) => {
  await open(page)
  const y = () => page.evaluate(() => Math.round(window.scrollY))
  const down = async (to: number) => {
    await page.evaluate((to) => window.scrollTo(0, to), to)
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  }
  await down(900)
  await slide(page, 1)
  await on(page, 'localhost')
  expect(await y()).toBe(0)
  await expect(page.getByText('local 0.')).toBeInViewport()
  await down(500)
  await page.evaluate(() => {
    const w = window as unknown as { missing: number }
    w.missing = 0
    const look = () => {
      // Or the placeholder of one still on its way in, on a slow machine.
      const seen = [...document.querySelectorAll('[data-post], [data-beside] [data-slot="skeleton"]')].some((el) => {
        const box = el.getBoundingClientRect()
        return box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight
      })
      if (!seen) w.missing++
      requestAnimationFrame(look)
    }
    look()
  })
  await slide(page, 0)
  await on(page, 'Following')
  await expect.poll(async () => Math.abs((await y()) - 900)).toBeLessThan(3)
  await slide(page, 1)
  await on(page, 'localhost')
  await expect.poll(async () => Math.abs((await y()) - 500)).toBeLessThan(3)
  expect(await page.evaluate(() => (window as unknown as { missing: number }).missing)).toBe(0)
})

test('turning the phone keeps the timeline and its place', async ({ page }) => {
  const loads = await open(page)
  await slide(page, 1)
  await on(page, 'localhost')
  // Its posts are there to keep before the phone turns.
  await expect(page.getByText('local 0.')).toBeInViewport()
  await expect(page.locator('.timeline-peek')).toHaveCount(0)
  const before = loads.local
  await page.setViewportSize({ width: 844, height: 390 })
  await expect.poll(() => place(page)).toBe(1)
  await expect(page.getByText('local 0.')).toBeInViewport()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('.timeline-place')).toHaveCount(3)
  await expect.poll(() => place(page)).toBe(1)
  await expect(page.getByText('local 0.')).toBeInViewport()
  await on(page, 'localhost')
  // Turning it asked for nothing again.
  expect(loads.local).toBe(before)
})

test('new posts are offered over the row, where they stay in sight', async ({ page }) => {
  const streams = await streaming(page)
  await open(page)
  await page.evaluate(() => window.scrollTo(0, 1200))
  await streams.ready('user')
  streams.send('user', 'update', post('2000', 'fresh'))
  const button = page.getByRole('button', { name: /Show 1 new post/ })
  await expect(button).toBeInViewport()
  await button.click()
  await expect(page.getByText('fresh')).toBeInViewport()
})

// Touches are sent through Chromium's DevTools.
test('a finger scrolls the row, and up and down is the page’s', { tag: '@chromium' }, async ({ page }) => {
  await open(page)
  const cdp = await page.context().newCDPSession(page)
  const drag = async (from: [number, number], to: [number, number]) => {
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', part: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{
        x: from[0] + (to[0] - from[0]) * part, y: from[1] + (to[1] - from[1]) * part }] })
    await send('touchStart', 0)
    for (let i = 1; i <= 20; i++) { await send('touchMove', i / 20); await page.waitForTimeout(8) }
    await page.waitForTimeout(150)
    await send('touchEnd', 1)
  }
  await drag([200, 700], [205, 300])
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200)
  expect(await place(page)).toBe(0)
  // Short of the middle it goes back; past it, on.
  await drag([300, 500], [200, 503])
  await expect.poll(() => place(page)).toBe(0)
  await on(page, 'Following')
  await drag([350, 500], [60, 503])
  await on(page, 'localhost')
  await drag([350, 500], [60, 503])
  await on(page, 'Elsewhere')
  await drag([350, 500], [60, 503])
  await page.waitForTimeout(300)
  await on(page, 'Elsewhere')
})

const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
for (const [name, width, height] of [['upright', 834, 1194], ['on its side', 1194, 834], ['large, on its side', 1376, 1032]] as const) {
  test.describe(`on an iPad ${name}`, () => {
    test.use({ viewport: { width, height }, userAgent: IPAD })
    test.beforeEach(({ page }) => page.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' })
      Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 })
    }))

    test('the timelines are a row in the column', async ({ page }) => {
      await open(page)
      await expect(page.locator('.timeline-place')).toHaveCount(3)
      const column = (await page.locator('.page-frame').boundingBox())!
      const [box, before] = [(await row(page).boundingBox())!, await page.getByText('home 0.').boundingBox()]
      // Within the column's own borders.
      expect(Math.abs(box.width - column.width)).toBeLessThanOrEqual(2)
      await slide(page, 1)
      await on(page, 'localhost')
      await expect(page.locator('.timeline-peek')).toHaveCount(0)
      await expect(page.getByText('local 0.')).toBeInViewport()
      expect((await page.getByText('local 0.').boundingBox())!.y).toBe(before!.y)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
      expect(await row(page).evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
      // The tabs stay atop the page as it scrolls, over the row.
      await page.evaluate(() => window.scrollTo(0, 900))
      await expect(page.getByRole('navigation', { name: 'Timelines' })).toBeInViewport()
      await slide(page, 0)
      await on(page, 'Following')
    })
  })
}

test('the browser may show the page before under its own swipe, but scrolls none come back to', async ({ page }) => {
  await open(page)
  const restoration = () => page.evaluate(() => history.scrollRestoration)
  // Safari leaves the page under its swipe empty where this is `manual`.
  await expect.poll(restoration).toBe('auto')
  await page.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { seen })
    // As Safari looks at it, once `popstate` has been heard.
    window.addEventListener('popstate', () => seen.push(history.scrollRestoration))
    window.scrollTo(0, 700)
  })
  await page.route('**/api/v1/statuses/*', (r) => r.fulfill({ json: post('994', 'the post itself') }))
  await page.route('**/api/v1/statuses/*/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.getByText('home 8.').click()
  await expect(page.getByText('the post itself')).toBeVisible()
  await page.goBack()
  await expect(page.getByText('home 8.')).toBeInViewport()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(700)
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(['manual'])
  await expect.poll(restoration).toBe('auto')
})
