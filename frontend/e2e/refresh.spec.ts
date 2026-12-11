import { test, expect, type Page } from '@playwright/test'

// Clicking the rail's row for the page already open reloads it, with a thin
// bar while the requests are out.

async function signIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', avatar: '', source: { privacy: 'public' } } }),
  )
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/notifications**', (r) => r.fulfill({ json: [] }))
}

const bob = { id: '2', username: 'bob', acct: 'bob', display_name: 'Bob', avatar: '', url: 'https://example.com/@bob', emojis: [], fields: [] }
const post = {
  id: '10', uri: 'https://example.com/s/10', url: 'https://example.com/@bob/10', created_at: new Date().toISOString(),
  account: bob, content: '<p>still here</p>', visibility: 'public', sensitive: false, spoiler_text: '',
  media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  reblog: null, poll: null, card: null, language: 'en',
}

test('clicking Home on Home reloads the timeline in place with a bar', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  await signIn(page)
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
  let calls = 0
  let hold = false
  let release: () => void = () => {}
  await page.route('**/api/v1/timelines/home**', async (r) => {
    calls++
    if (hold) await new Promise<void>((resolve) => { release = resolve })
    await r.fulfill({ json: [post] })
  })
  await page.goto('/')
  await expect.poll(() => calls).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')
  const before = calls
  hold = true
  // The post on screen stays, the same element, while the timeline reloads:
  // nothing blanks or is drawn again.
  const shown = await page.getByText('still here').elementHandle()
  const bar = page.getByRole('progressbar', { name: 'Refreshing' })
  await expect(bar).toHaveCount(0)

  const header = page.getByRole('heading', { name: 'Following', level: 1 }).locator('..')
  const next = header.locator('xpath=following-sibling::*[1]')
  const headerBox = await header.boundingBox()
  const nextBox = await next.boundingBox()
  await page.locator('.sidebar-frame').getByRole('link', { name: 'Home', exact: true }).click()
  await expect.poll(() => calls).toBeGreaterThan(before)
  await expect(bar).toBeVisible()
  // In the gap between the heading and the timeline, so neither moves.
  await expect(header.getByRole('progressbar', { name: 'Refreshing' })).toBeVisible()
  await expect(bar).toHaveCount(1)
  expect(await header.boundingBox()).toEqual(headerBox)
  expect((await next.boundingBox())?.y).toBe(nextBox?.y)
  expect(await shown!.evaluate((el) => el.isConnected)).toBe(true)
  await expect(page.getByText('still here')).toBeVisible()
  release()
  await expect(bar).toHaveCount(0)
  await expect(page).toHaveURL(/\/$/)
})

test('a row for another page just goes there', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  await signIn(page)
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.goto('/')
  await page.locator('.sidebar-frame').getByRole('link', { name: 'Notifications', exact: true }).click()
  await expect(page).toHaveURL(/\/notifications$/)
  await expect(page.getByRole('progressbar', { name: 'Refreshing' })).toHaveCount(0)
})

// The post menu opens only once it knows its rows, so none arrives late and
// pushes the others down.
test('the post menu opens with all its rows at once', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  await signIn(page)
  const bob = { id: '2', username: 'bob', acct: 'bob', display_name: 'Bob', avatar: '', url: 'https://example.com/@bob', emojis: [], fields: [] }
  const status = {
    id: '10', uri: 'https://example.com/s/10', url: 'https://example.com/@bob/10', created_at: new Date().toISOString(),
    account: bob, content: '<p>hi</p>', visibility: 'public', sensitive: false, spoiler_text: '',
    media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
    reblog: null, poll: null, card: null, language: 'en',
  }
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: [status] }))
  let release: () => void = () => {}
  await page.route('**/api/v1/accounts/relationships**', async (r) => {
    await new Promise<void>((resolve) => { release = resolve })
    await r.fulfill({ json: [{ id: '2', following: true, showing_reblogs: true, muting: false, blocking: false, requested: false, note: '' }] })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'More', exact: true }).first().click()
  // Waiting on the relationship: no menu yet.
  await page.waitForTimeout(200)
  await expect(page.getByRole('menu')).toHaveCount(0)
  release()
  const boosts = page.getByRole('menuitem', { name: 'Mute boosts from @bob' })
  const mute = page.getByRole('menuitem', { name: 'Mute @bob' })
  await expect(boosts).toBeVisible()
  await expect(mute).toBeVisible()
  // Both rows were there as soon as the menu showed; once its open animation
  // settles, nothing moves.
  await page.waitForTimeout(400)
  const last = await page.getByRole('menuitem').last().boundingBox()
  await page.waitForTimeout(300)
  expect(await page.getByRole('menuitem').last().boundingBox()).toEqual(last)
})
