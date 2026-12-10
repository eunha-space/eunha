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

test('clicking Home on Home reloads the timeline with a bar', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  await signIn(page)
  let calls = 0
  let hold = false
  let release: () => void = () => {}
  await page.route('**/api/v1/timelines/home**', async (r) => {
    calls++
    if (hold) await new Promise<void>((resolve) => { release = resolve })
    await r.fulfill({ json: [] })
  })
  await page.goto('/')
  await expect.poll(() => calls).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')
  const before = calls
  hold = true
  const bar = page.getByRole('progressbar', { name: 'Refreshing' })
  await expect(bar).toHaveCount(0)

  await page.locator('.sidebar-frame').getByRole('link', { name: 'Home', exact: true }).click()
  await expect.poll(() => calls).toBeGreaterThan(before)
  await expect(bar).toBeVisible()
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
