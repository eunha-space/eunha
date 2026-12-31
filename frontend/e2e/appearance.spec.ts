import { expect, test, type Page } from '@playwright/test'

// The appearance page: text size and corners, which this browser keeps, and
// the account's `web.reduce_motion` and `web.contrast`, which it saves. Every
// request is stubbed.
const me = {
  id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', note: '',
  url: 'https://example.invalid/@alice', uri: 'https://example.invalid/users/alice',
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 0,
  created_at: '2026-01-01T00:00:00.000Z', last_status_at: null, locked: false, bot: false, group: false,
}

const preferences = {
  noindex: false, show_application: true, chosen_languages: null, locale: null,
  time_zone: null, always_send_emails: false, aggregate_reblogs: true,
  display_own_posts: true, display_own_boosts: false, display_media: 'default',
  expand_content_warnings: false, auto_play: false, show_stats_in_feed: true,
  reduce_motion: false, contrast: 'auto', theme_color: null as string | null,
  notification_emails: {},
}

async function signedIn(page: Page, saved: Partial<typeof preferences> = {}) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...me, source: { privacy: 'public' }, role: { id: '1', name: '', permissions: '0' } } }),
  )
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/eunha/v1/terms_of_service/interstitial', (r) => r.fulfill({ status: 204 }))
  let current = { ...preferences, ...saved }
  const patches: Record<string, unknown>[] = []
  await page.route('**/api/eunha/v1/preferences', async (route) => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON() as Record<string, unknown>
      patches.push(body)
      current = { ...current, ...body }
    }
    await route.fulfill({ json: current })
  })
  return patches
}

const rootFontSize = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).fontSize)

test('text size and corners are drawn at once and kept for the next load', async ({ page }) => {
  await signedIn(page)
  await page.goto('/settings/preferences/appearance')

  expect(await rootFontSize(page)).toBe('16px')
  await page.getByRole('combobox', { name: 'Text size' }).click()
  await page.getByRole('option', { name: 'Larger' }).click()
  expect(await rootFontSize(page)).toBe('20px')

  await page.getByRole('combobox', { name: 'Corners' }).click()
  await page.getByRole('option', { name: 'Square' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-corners', 'square')

  // index.html sets both before the app has loaded.
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-text-size', 'larger')
  await expect(page.locator('html')).toHaveAttribute('data-corners', 'square')
  expect(await rootFontSize(page)).toBe('20px')
})

test.describe('on an iPhone', () => {
  test.use({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' })

  test("the text goes with the phone's own size as it is changed", async ({ page }) => {
    await signedIn(page)
    await page.goto('/settings/preferences/appearance')
    await expect(page.getByRole('combobox', { name: 'Text size' })).toBeVisible()
    // Only an iPhone has its text (`-apple-system-body`): elsewhere what
    // watches it has the usual size, and is given another here.
    expect(await rootFontSize(page)).toBe('16px')
    await page.locator('[data-phone-text]').evaluate((el) => { el.style.fontSize = '20px' })
    await expect.poll(async () => parseFloat(await rootFontSize(page))).toBeGreaterThan(16)
  })
})

test('reduced motion and contrast are saved to the account', async ({ page }) => {
  const patches = await signedIn(page)
  await page.goto('/settings/preferences/appearance')

  await page.getByRole('switch', { name: 'Reduce motion in animations' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-reduce-motion', '')
  await page.getByRole('switch', { name: 'Increase contrast' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-contrast', 'high')
  expect(patches).toEqual([{ reduce_motion: true }, { contrast: 'high' }])

  const transition = await page.evaluate(() => {
    const probe = document.createElement('div')
    probe.style.transition = 'opacity 1s'
    document.body.appendChild(probe)
    const duration = getComputedStyle(probe).transitionDuration
    probe.remove()
    return duration
  })
  expect(transition).toBe('0s')
})

// Held still, a spinner would say that nothing is happening.
for (const asked of ['the account', 'the system'] as const) {
  test(`a spinner turns with motion reduced by ${asked}`, async ({ page }) => {
    if (asked === 'the system') await page.emulateMedia({ reducedMotion: 'reduce' })
    await signedIn(page, { reduce_motion: asked === 'the account' })
    await page.goto('/settings/preferences/appearance')
    if (asked === 'the account') await expect(page.locator('html')).toHaveAttribute('data-reduce-motion', '')

    const [spinner, other] = await page.evaluate(() =>
      ['animate-spin', 'animate-pulse'].map((name) => {
        const probe = document.createElement('div')
        probe.className = name
        document.body.appendChild(probe)
        const { animationDuration, animationIterationCount } = getComputedStyle(probe)
        probe.remove()
        return [animationDuration, animationIterationCount]
      }),
    )
    expect(spinner).toEqual(['1s', 'infinite'])
    expect(other).toEqual(['0s', '1'])
  })
}

test("another browser takes the account's reduced motion and contrast when it loads", async ({ page }) => {
  await signedIn(page, { reduce_motion: true, contrast: 'high' })
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-reduce-motion', '')
  await expect(page.locator('html')).toHaveAttribute('data-contrast', 'high')
})

// The server puts the site's `theme_color` on <html>; the dev server does not,
// so the page is served with it added.
async function withSitePalette(page: Page, palette: string) {
  await page.route(
    (url) => url.pathname === '/' || url.pathname.startsWith('/settings'),
    async (route) => {
      if (route.request().resourceType() !== 'document') return route.fallback()
      const response = await route.fetch()
      const html = (await response.text()).replace(
        '<html lang="en">',
        `<html lang="en" data-site-palette="${palette}">`,
      )
      await route.fulfill({ response, body: html })
    },
  )
}

test("a visitor who has chosen no palette sees the site's", async ({ page }) => {
  await withSitePalette(page, 'rose')
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'rose')
})

test("the account's palette replaces the site's, and choosing one saves it", async ({ page }) => {
  await withSitePalette(page, 'rose')
  const patches = await signedIn(page, { theme_color: 'ocean' })
  await page.goto('/settings/preferences/appearance')
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'ocean')
  await expect(page.getByRole('combobox', { name: 'Color palette' })).toContainText('Ocean')

  await page.getByRole('combobox', { name: 'Color palette' }).click()
  await page.getByRole('option', { name: 'Amber' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'amber')
  await expect.poll(() => patches).toEqual([{ theme_color: 'amber' }])
})

// The notifications page, beside this one, saves to the same preferences.
for (const [locale, title, hint] of [
  ['en-US', 'Galaxy', 'Normally, e-mail notifications are not sent while you are actively using Galaxy.'],
  ['ko-KR', '나루 소셜', '기본적으로 나루 소셜을 활발히 사용하는 동안에는 이메일 알림을 보내지 않습니다.'],
]) {
  test.describe(`emails on ${title}, ${locale}`, () => {
    test.use({ locale })

    test('the hint about when they are sent names the server', async ({ page }) => {
      await signedIn(page)
      await page.route('**/api/eunha/v1/preferences/time_zones', (r) =>
        r.fulfill({ json: [{ value: 'Etc/UTC', label: '(GMT+00:00) UTC' }] }),
      )
      await page.route('**/api/v2/instance', (r) =>
        r.fulfill({ json: { domain: 'example.com', title, registrations: { enabled: false }, configuration: {} } }),
      )
      await page.goto('/settings/preferences/notifications')
      await expect(page.getByText(hint, { exact: true })).toBeVisible()
    })
  })
}
