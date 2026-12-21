import { expect, test, type Page } from '@playwright/test'

// Pulling the page down from its top reloads the feed, in the installed app
// only (a browser tab has its own pull to refresh).

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const signedIn = async (page: Page, installed: boolean) => {
  await page.addInitScript((installed) => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    if (installed) Object.defineProperty(navigator, 'standalone', { value: true })
  }, installed)
  // Routes match last first, so the home feed's own comes after.
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  let fetches = 0
  await page.route('**/api/v1/timelines/home**', (r) => {
    fetches++
    return r.fulfill({ json: [] })
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '', avatar_static: '',
    source: { privacy: 'public' },
  } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    domain: 'community.example', title: 'Community', registrations: { enabled: false },
    configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
  } }))
  return () => fetches
}

// A finger down the page by `by` pixels, in steps, then lifted.
const pull = async (page: Page, by: number, release = true) => {
  await page.evaluate(({ by, release }) => {
    const touch = (y: number) => new Touch({ identifier: 1, target: document.body, clientX: 195, clientY: y })
    const send = (type: string, y: number) =>
      window.dispatchEvent(new TouchEvent(type, {
        touches: type === 'touchend' ? [] : [touch(y)],
        changedTouches: [touch(y)],
      }))
    send('touchstart', 200)
    for (let step = 1; step <= 10; step++) send('touchmove', 200 + (by * step) / 10)
    if (release) send('touchend', 200 + by)
  }, { by, release })
}

test('in the installed app, pulling far enough refreshes the feed', async ({ page }) => {
  const fetches = await signedIn(page, true)
  await page.goto('/')
  await expect.poll(fetches).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')
  const loaded = fetches()

  // Not far enough: the circle follows, and nothing reloads on release.
  await pull(page, 80, false)
  await expect(page.locator('.pull-to-refresh')).toBeVisible()
  await expect(page.locator('.pull-to-refresh')).not.toHaveAttribute('data-ready')
  await page.evaluate(() => window.dispatchEvent(new TouchEvent('touchend', { touches: [] })))
  await expect(page.locator('.pull-to-refresh')).toHaveCount(0)
  expect(fetches()).toBe(loaded)

  // Past the threshold, it spins while the feed loads again.
  await pull(page, 200)
  await expect(page.getByRole('status', { name: 'Refreshing' })).toBeVisible()
  await expect.poll(fetches).toBe(loaded + 1)
  await expect(page.locator('.pull-to-refresh')).toHaveCount(0)
})

test('in a browser tab, the browser keeps its own pull to refresh', async ({ page }) => {
  const fetches = await signedIn(page, false)
  await page.goto('/')
  await expect.poll(fetches).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')
  const loaded = fetches()
  await pull(page, 200)
  await expect(page.locator('.pull-to-refresh')).toHaveCount(0)
  expect(fetches()).toBe(loaded)
  expect(await page.evaluate(() => 'pullToRefresh' in document.documentElement.dataset)).toBe(false)
})
