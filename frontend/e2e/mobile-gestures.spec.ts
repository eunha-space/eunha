import { expect, test, type Page } from '@playwright/test'

// On a phone, a swipe sideways moves between the timeline tabs, and a tap on a
// post opens it, as X's app does.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const bob = { id: '2', username: 'bob', acct: 'bob', display_name: 'Bob', avatar: '', url: 'https://example.com/@bob', emojis: [], fields: [] }
const post = (id: string, text: string) => ({
  id, uri: `https://example.com/s/${id}`, url: `https://example.com/@bob/${id}`, created_at: new Date().toISOString(),
  account: bob, content: `<p>${text} <a href="https://example.com/x">a link</a></p>`, visibility: 'public', sensitive: false, spoiler_text: '',
  media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  reblog: null, poll: null, card: null, language: 'en', favourited: false, bookmarked: false,
})

async function signIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '', avatar_static: '',
    source: { privacy: 'public' },
  } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    domain: 'community.example', title: 'Community', registrations: { enabled: false },
    configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
  } }))
  await page.route('**/api/v1/notifications**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: [post('11', 'home post')] }))
}

// The tab the page is on, once the page for it has drawn its tabs.
const on = (page: Page, tab: string) =>
  expect(page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name: tab })).toHaveAttribute('aria-current', 'page')

// A finger across the page from `from` to `to`, in steps, then lifted.
const swipe = (page: Page, from: [number, number], to: [number, number]) =>
  page.evaluate(({ from, to }) => {
    const target = document.elementFromPoint(from[0], from[1]) ?? document.body
    const touch = (x: number, y: number) => new Touch({ identifier: 1, target, clientX: x, clientY: y })
    const send = (type: string, x: number, y: number) =>
      target.dispatchEvent(new TouchEvent(type, {
        bubbles: true,
        touches: type === 'touchend' ? [] : [touch(x, y)],
        changedTouches: [touch(x, y)],
      }))
    send('touchstart', from[0], from[1])
    for (let step = 1; step <= 10; step++)
      send('touchmove', from[0] + ((to[0] - from[0]) * step) / 10, from[1] + ((to[1] - from[1]) * step) / 10)
    send('touchend', to[0], to[1])
  }, { from, to })

test('a swipe sideways goes to the timeline beside this one', async ({ page }) => {
  await signIn(page)
  await page.goto('/')
  await expect(page.getByText('home post')).toBeVisible()

  await swipe(page, [300, 500], [100, 510])
  await expect(page).toHaveURL(/\/local$/)
  await on(page, 'This server')
  await swipe(page, [300, 500], [100, 510])
  await expect(page).toHaveURL(/\/public$/)
  await on(page, 'Other servers')
  // There is no tab past the last one.
  await swipe(page, [300, 500], [100, 510])
  await expect(page).toHaveURL(/\/public$/)
  await on(page, 'Other servers')
  await swipe(page, [100, 500], [300, 510])
  await expect(page).toHaveURL(/\/local$/)
  await on(page, 'This server')

  // Mostly up and down is the page's scroll.
  await swipe(page, [200, 600], [120, 300])
  await expect(page).toHaveURL(/\/local$/)
  await on(page, 'This server')
  // From the screen's side is the system's back gesture.
  await swipe(page, [5, 500], [250, 500])
  await expect(page).toHaveURL(/\/local$/)
  await on(page, 'This server')
})

test('going back leaves the timelines, not one swipe at a time', async ({ page }) => {
  await signIn(page)
  await page.goto('/notifications')
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await expect(page.getByText('home post')).toBeVisible()
  const entries = await page.evaluate(() => history.length)
  await swipe(page, [300, 500], [100, 510])
  await on(page, 'This server')
  await swipe(page, [300, 500], [100, 510])
  await on(page, 'Other servers')
  expect(await page.evaluate(() => history.length)).toBe(entries)
  await page.goBack()
  await expect(page).toHaveURL(/\/notifications$/)
})

test('the bar is as wide as the timeline’s name, and switching glides', async ({ page }) => {
  await signIn(page)
  await page.addInitScript(() => {
    // What was animated from script, and from which transform.
    const played: string[] = []
    Object.assign(window, { played })
    const animate = Element.prototype.animate
    Element.prototype.animate = function (frames, options) {
      const from = (frames as Keyframe[])[0].transform
      if (this.closest('.page-frame') && from) played.push(`${(this as HTMLElement).dataset.slot ?? 'feed'} ${from}`)
      return animate.call(this, frames, options)
    }
  })
  const played = () => page.evaluate(() => (window as unknown as { played: string[] }).played.splice(0))
  await page.goto('/')
  await expect(page.getByText('home post')).toBeVisible()
  // Nothing moves when a page is first drawn.
  expect(await played()).toEqual([])

  const tabs = page.getByRole('navigation', { name: 'Timelines' })
  const bar = tabs.locator('[data-slot="timeline-indicator"]')
  for (const name of ['Following', 'This server', 'Other servers']) {
    await tabs.getByRole('link', { name }).click()
    await on(page, name)
    await expect.poll(() => bar.evaluate((el) => el.getAnimations().length)).toBe(0)
    const label = (await tabs.getByText(name, { exact: true }).boundingBox())!
    const box = (await bar.boundingBox())!
    expect(box.width).toBeCloseTo(label.width + 16, 0)
    expect(box.x).toBeCloseTo(label.x - 8, 0)
  }
  const forward = await played()
  expect(forward.filter((entry) => entry === 'feed translateX(35%)')).toHaveLength(2)
  expect(forward.filter((entry) => entry.startsWith('timeline-indicator translateX(-'))).toHaveLength(2)
  await swipe(page, [100, 500], [300, 510])
  await on(page, 'This server')
  expect(await played()).toContain('feed translateX(-35%)')
  await expect.poll(() => page.evaluate(() => document.querySelector<HTMLElement>('.page-frame')!.style.overflowX)).toBe('')

  // Back from another page is not a switch.
  await page.getByRole('navigation').getByRole('link', { name: 'Notifications' }).click()
  await expect(page).toHaveURL(/notifications/)
  await page.waitForTimeout(100)
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await expect(page.getByText('home post')).toBeVisible()
  expect(await played()).toEqual([])
})

test('a swipe right leaves the drawer shut, as it is the system’s way back', async ({ page }) => {
  await signIn(page)
  const drawer = page.locator('[data-mobile="true"][data-slot="sidebar"]')
  for (const path of ['/', '/notifications']) {
    await page.goto(path)
    await expect(page.getByRole('button', { name: 'Open menu' })).toBeVisible()
    await page.waitForLoadState('networkidle')
    await swipe(page, [100, 700], [300, 710])
    await page.waitForTimeout(300)
    await expect(drawer, path).toHaveCount(0)
  }
  await page.getByRole('button', { name: 'Open menu' }).click()
  await expect(drawer).toBeVisible()
  await page.goBack()
  await expect(drawer).toHaveCount(0)
  await expect(page).toHaveURL(/\/notifications$/)
})

test('a tap on a post opens it, but not one on its controls', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/statuses/11**', (r) => r.fulfill({ json: post('11', 'home post') }))
  await page.route('**/api/v1/statuses/11/context**', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.goto('/')
  const card = page.locator('[data-post]').filter({ hasText: 'home post' })
  await expect(card).toBeVisible()

  await card.getByRole('button', { name: 'Bookmark' }).click()
  await expect(page).toHaveURL(/\/$/)

  await card.getByText('home post').click()
  await expect(page).toHaveURL(/\/@bob\/11$/)
})

test('on a wide screen a click on a post does not open it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await signIn(page)
  await page.goto('/')
  await page.locator('[data-post]').getByText('home post').click()
  await expect(page).toHaveURL(/\/$/)
})
