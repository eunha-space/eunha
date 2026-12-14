import { expect, test, type Page } from '@playwright/test'

// What the instance looks like beyond its palette: its banner (Mastodon's
// thumbnail) on the About page and in a visitor's rail, and the background
// its administrators uploaded behind every page. Every request is stubbed.
const instance = {
  domain: 'example.invalid',
  title: 'Example',
  version: '0.2.0 (compatible; Mastodon 4.7.3)',
  source_url: 'https://github.com/limeburst/eunha',
  description: 'A place.',
  usage: { users: { active_month: 4 } },
  thumbnail: {
    url: '/media/banner.svg',
    description: 'Stars over a hill',
    versions: { '@1x': '/media/banner.svg', '@2x': '/media/banner.svg' },
  },
  icon: [],
  languages: ['en'],
  configuration: {},
  registrations: { enabled: true, approval_required: false },
  contact: { email: 'admin@example.invalid', account: null },
  rules: [],
  api_versions: {},
}

// `lib/panes.ts`'s switch for the advanced layout.
const ENABLED_KEY = 'eunha:panes'

async function stub(
  page: Page,
  background: string | null,
  background_options?: Record<string, unknown>,
  answer: Record<string, unknown> = instance,
) {
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: answer }))
  await page.route('**/api/eunha/v1/instance', (r) =>
    r.fulfill({ json: { hosting_provider: null, background, background_options } }),
  )
  await page.route('**/media/*', (r) =>
    r.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="63"><rect width="120" height="63" fill="#287da8" /></svg>',
    }),
  )
}

// The banner leads the About page. The rail shows it to no one: with no
// thumbnail uploaded it is eunha's own link-preview art.
test('the banner leads the About page, and the rail leaves it there', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  await stub(page, null)
  await page.goto('/about')
  const banners = page.getByRole('img', { name: 'Stars over a hill' })
  await expect(banners).toHaveCount(1)
  await expect(banners).toHaveAttribute('src', '/media/banner.svg')
  await expect(page.locator('aside').getByRole('img', { name: 'Stars over a hill' })).toHaveCount(0)
})

// With no thumbnail uploaded the API names eunha's own picture, with no
// `versions`, and the About page leads with no banner at all.
test('the About page has no banner when none was uploaded', async ({ page }) => {
  await stub(page, null, undefined, {
    ...instance,
    thumbnail: { url: '/images/preview.png', description: 'A rabbit in a ring' },
  })
  await page.goto('/about')
  await expect(page.getByText('A place.')).toBeVisible()
  await expect(page.getByRole('img', { name: 'A rabbit in a ring' })).toHaveCount(0)
})

test('a member’s rail leaves the banner to the About page', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  await stub(page, null)
  await signIn(page)
  await page.goto('/about')
  await expect(page.getByRole('img', { name: 'Stars over a hill' })).toHaveCount(1)
})

async function signIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', avatar: '', source: { privacy: 'public' } } }),
  )
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/conversations**', (r) => r.fulfill({ json: [] }))
}

// The picture is a fixed layer of its own behind the page.
const layer = (page: Page) => page.locator('.site-background-layer')
const backgroundImage = (page: Page) =>
  page
    .evaluate(() => {
      const el = document.querySelector('.site-background-layer')
      return el ? getComputedStyle(el).backgroundImage : 'none'
    })
    // A visitor's landing redirect may still be under way.
    .catch(() => 'none')

test('the advanced layout is drawn over the instance’s background', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await stub(page, '/media/sky.svg')
  await signIn(page)
  await page.addInitScript((key) => localStorage.setItem(key, 'on'), ENABLED_KEY)
  await page.goto('/')
  await expect(page.locator('.advanced-pane').first()).toBeVisible()
  await expect.poll(() => backgroundImage(page)).toContain('/media/sky.svg')
  await expect(page.locator('.rail-nav')).not.toHaveCSS('border-top-left-radius', '0px')

  // A page outside the layout is drawn over it too, its column on a ground
  // of its own.
  await page.getByRole('link', { name: 'About' }).first().click()
  await expect(page.locator('.advanced-pane')).toHaveCount(0)
  expect(await backgroundImage(page)).toContain('/media/sky.svg')
  await expect(page.locator('.page-frame')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
})

test('a visitor’s single column is drawn over the instance’s background', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await stub(page, '/media/sky.svg')
  await page.goto('/about')
  await expect.poll(() => backgroundImage(page)).toContain('/media/sky.svg')
  await expect(page.locator('.page-frame')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(page.locator('.rail-nav')).not.toHaveCSS('border-top-left-radius', '0px')
  await expect(page.locator('.rail-account')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')

  // The rail is two cards with the picture between them, not one panel the
  // window's height: the links' card ends well above the account's.
  await expect(page.locator('.sidebar-frame')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  const links = await page.locator('.rail-nav').boundingBox()
  const foot = await page.locator('.rail-account').boundingBox()
  expect(foot!.y - (links!.y + links!.height)).toBeGreaterThan(100)
})

test('no background, no picture', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await stub(page, null)
  await signIn(page)
  await page.addInitScript((key) => localStorage.setItem(key, 'on'), ENABLED_KEY)
  await page.goto('/')
  await expect(page.locator('.advanced-pane').first()).toBeVisible()
  expect(await backgroundImage(page)).toBe('none')
})

// The Appearance settings' `background_*`, as `/api/eunha/v1/instance` gives
// them: a tile anchored at the focal point, faded and blurred, and a picture
// of its own in the dark theme.
test('the background is drawn as the settings say', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await stub(page, '/media/sky.svg', {
    fit: 'tile', focal_point: [20, 80], tile_width: 120, fill: '#14224a',
    fade: 30, dark_fade: 50, blur: 4, dark: '/media/night.svg', portrait: null, phones: 'drawer',
  })
  await page.goto('/about')
  await expect.poll(() => backgroundImage(page)).toContain('/media/sky.svg')
  await expect(layer(page)).toHaveCSS('background-size', /auto, 120px/)
  await expect(layer(page)).toHaveCSS('background-position', /20% 80%/)
  await expect(layer(page)).toHaveCSS('background-repeat', /repeat, repeat/)
  await expect(layer(page)).toHaveCSS('background-color', 'rgb(20, 34, 74)')
  await expect(layer(page)).toHaveCSS('filter', 'blur(4px)')
  expect(await backgroundImage(page)).toMatch(/color-mix|oklab|gradient/)

  await page.evaluate(() => document.documentElement.classList.replace('light', 'dark'))
  await expect.poll(() => backgroundImage(page)).toContain('/media/night.svg')
})

test('a tall window draws the portrait picture, and a phone shows it in the drawer', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 800 })
  await stub(page, '/media/sky.svg', { portrait: '/media/tall.svg', phones: 'drawer' })
  await page.goto('/about')
  await expect.poll(() => backgroundImage(page)).toContain('/media/tall.svg')
  await page.getByRole('button', { name: /menu|navigation|sidebar/i }).first().click()
  const drawer = page.locator('[data-slot="sidebar"][data-mobile="true"]')
  await expect(drawer).toBeVisible()
  await expect.poll(() => drawer.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain('/media/tall.svg')
})

test('a phone keeps a plain drawer when the settings say so', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 800 })
  await stub(page, '/media/sky.svg', { phones: 'none' })
  await page.goto('/about')
  await expect.poll(() => backgroundImage(page)).toContain('/media/sky.svg')
  await page.getByRole('button', { name: /menu|navigation|sidebar/i }).first().click()
  const drawer = page.locator('[data-slot="sidebar"][data-mobile="true"]')
  await expect(drawer).toBeVisible()
  expect(await drawer.evaluate((el) => getComputedStyle(el).backgroundImage)).toBe('none')
})
