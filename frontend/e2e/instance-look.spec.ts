import { devices, expect, test, type Page } from '@playwright/test'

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
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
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

  // The account's card grows to hold its menu: one surface.
  const panel = page.locator('.rail-account')
  await page.locator('.account-card').click()
  const surface = (el: Element) => getComputedStyle(el).backgroundColor
  const menu = page.locator('.account-menu')
  await expect.poll(async () => (await panel.evaluate(surface)) === (await menu.evaluate(surface))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  // A page outside the layout is drawn over it too, its column on a ground
  // of its own.
  await page.locator('aside.sidebar-frame').getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('menuitem', { name: 'About' }).click()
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
  // window's height.
  await expect(page.locator('.sidebar-frame')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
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

// What the server writes into the page from the Appearance page's own colours,
// font and links (`site_look`): here written into the dev server's page by
// hand, as the server would.
test.describe('the administrator’s own look', () => {
  const look = async (page: Page) => {
    await stub(page, null)
    await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
    await page.route(/\/(local)?$/, async (r) => {
      if (r.request().resourceType() !== 'document') return r.fallback()
      const response = await r.fetch()
      const html = (await response.text())
        .replace('<html lang="en">', '<html lang="en" data-site-palette="custom">')
        .replace(
          '</head>',
          '<style id="site-look">:root[data-palette="custom"]{--palette-light:oklch(from #ff6600 min(l, 0.52) c h);--palette-dark:oklch(from #ff6600 max(l, 0.78) c h);--palette-complement-light:oklch(from #ff6600 min(l, 0.52) c calc(h + 150));--palette-complement-dark:oklch(from #ff6600 max(l, 0.78) c calc(h + 150))}:root:not(.dark){--background:#fdf6e3}:root{--font-sans:ui-serif, Georgia, serif}html{font-family:ui-serif, Georgia, serif}</style>' +
            '<meta name="sidebar-links" content="[{&quot;label&quot;:&quot;Blog&quot;,&quot;url&quot;:&quot;https://blog.example/&quot;}]" /></head>',
        )
      await r.fulfill({ response, body: html })
    })
  }

  test('draws the accent, the page colour and the font', async ({ page }) => {
    await look(page)
    await page.goto('/local')
    const root = page.locator('html')
    await expect(root).toHaveAttribute('data-palette', 'custom')
    // The accent, darkened as far as cream text on it needs: no longer the
    // palette's mint.
    const primary = await page.evaluate(() => {
      const probe = document.createElement('div')
      probe.style.color = 'var(--primary)'
      document.body.append(probe)
      return getComputedStyle(probe).color
    })
    expect(primary).not.toBe('')
    expect(primary).not.toContain('0.521 0.09 176.7')
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(253, 246, 227)')
    await expect(page.locator('body')).toHaveCSS('font-family', /ui-serif/)
  })

  test('a browser palette of custom is dropped once the site has none', async ({ page }) => {
    await stub(page, null)
    await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
    await page.addInitScript(() => localStorage.setItem('eunha-theme-palette', 'custom'))
    await page.goto('/local')
    await expect(page.locator('html')).toHaveAttribute('data-palette', 'mint')
  })

  test('the sidebar and the phone menu carry the links', async ({ page }) => {
    await look(page)
    await page.goto('/local')
    const link = page.locator('aside.sidebar-frame').getByRole('link', { name: 'Blog' })
    await expect(link).toHaveAttribute('href', 'https://blog.example/')
    await expect(link).toHaveAttribute('target', '_blank')

    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await page.locator('header.mobile-header').getByRole('button', { name: 'Open menu' }).click()
    const drawer = page.locator('[data-mobile="true"][data-slot="sidebar"]')
    await expect(drawer.getByRole('link', { name: 'Blog' })).toHaveAttribute('href', 'https://blog.example/')
  })

  // The links once came before a visitor's buttons and after a member's.
  for (const [who, name] of [['a visitor', 'Sign in'], ['a member', 'New post']] as const) {
    test(`the sidebar's links come after ${name} for ${who}`, async ({ page }) => {
      if (who === 'a member') {
        await page.addInitScript(() => {
          localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
          localStorage.setItem('eunha:active-account', '1')
        })
      }
      await look(page)
      await page.goto('/local')
      const rail = page.locator('aside.sidebar-frame')
      const button = rail.getByRole('button', { name, exact: true })
      await expect(button).toBeVisible()
      const link = await rail.getByRole('link', { name: 'Blog' }).elementHandle()
      expect(await button.evaluate(
        (el, other) => !!(el.compareDocumentPosition(other!) & Node.DOCUMENT_POSITION_FOLLOWING),
        link,
      )).toBe(true)
    })
  }

  // A new tab of the app installed on an iPhone is a sheet over the app.
  test('installed on an iPhone, the links open in Safari', async ({ browser }) => {
    const context = await browser.newContext({ ...devices['iPhone 15'], locale: 'en-US' })
    const page = await context.newPage()
    await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))
    await look(page)
    await page.goto('/local')
    await page.locator('header.mobile-header').getByRole('button', { name: 'Open menu' }).click()
    const link = page.locator('[data-mobile="true"][data-slot="sidebar"]').getByRole('link', { name: 'Blog' })
    await expect(link).toHaveAttribute('href', 'x-safari-https://blog.example/')
    await expect(link).not.toHaveAttribute('target')
    // The drawer closes behind it, but only once the app has left the
    // screen: closing goes back, which would call the jump off.
    await link.evaluate((el) => el.addEventListener('click', (event) => event.preventDefault()))
    await link.click()
    await page.waitForTimeout(300)
    await expect(link).toBeVisible()
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(link).toHaveCount(0)
    await context.close()
  })
})

// The pages the server draws itself (src/templates/_layout.html) take the same
// settings through public/auth.css: a page as the server would write it, over
// the real stylesheet.
test('the server-rendered pages’ stylesheet draws the administrator’s look', async ({ page }) => {
  await page.route('**/account/login', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: `<!DOCTYPE html>
<html lang="en" class="light" data-site-palette="custom" data-palette="custom" data-site-background data-site-background-phones="drawer">
<head><link rel="stylesheet" href="/auth.css">
<style>:root[data-palette="custom"]{--palette-light:rgb(1, 2, 3)}:root:not(.dark){--background:#fdf6e3}:root{--font-sans:ui-serif}html{font-family:ui-serif}</style>
<style>:root{--sb-image:url("/sky.png")}</style>
<style>.card{border-top-color:rgb(4, 5, 6)}</style></head>
<body><div class="site-background-layer"></div>
<div class="shell shell--card"><main class="site-main"><div class="card"><button>Sign in</button></div></main></div></body></html>`,
    }),
  )
  await page.route('**/sky.png', (r) => r.fulfill({ status: 404 }))
  await page.goto('/account/login')
  const button = page.getByRole('button', { name: 'Sign in' })
  await expect(button).toHaveCSS('background-color', 'rgb(1, 2, 3)')
  await expect(button).toHaveCSS('font-family', /ui-serif/)
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(253, 246, 227)')
  await expect(page.locator('.card')).toHaveCSS('border-top-color', 'rgb(4, 5, 6)')
  await expect(page.locator('.site-background-layer')).toHaveCSS('background-image', /sky\.png/)
})
