import { expect, test, type Page } from '@playwright/test'

// On a phone, a swipe sideways moves between the timeline tabs, and a tap on
// a post opens it, as X's app does.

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
