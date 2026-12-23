import { expect, test, type Page } from '@playwright/test'

// Install app: the browser's own window where it offers one
// (`beforeinstallprompt`), the Share menu's steps on iPhone and iPad, and
// nothing elsewhere.

const signedIn = async (page: Page) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/lists', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/followed_tags**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '', avatar_static: '',
    source: { privacy: 'public' },
  } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    domain: 'community.example', title: 'Community', registrations: { enabled: false },
    configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
  } }))
}

// What Chrome sends when it may install the page, with `prompt()` recorded.
const offerInstall = (page: Page) =>
  page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & Record<string, unknown>
    event.prompt = async () => {
      ;(window as unknown as { prompted: number }).prompted =
        ((window as unknown as { prompted?: number }).prompted ?? 0) + 1
    }
    event.userChoice = Promise.resolve({ outcome: 'accepted' })
    window.dispatchEvent(event)
  })

// The drawer, with its accounts open: Install app is among them, under
// Settings, as in the rail's account menu.
const openDrawer = async (page: Page) => {
  await page.locator('header.mobile-header').getByRole('button', { name: 'Open menu' }).click()
  const drawer = page.locator('[data-mobile="true"][data-slot="sidebar"]')
  await drawer.getByRole('button', { name: 'Account menu' }).click()
  await expect(drawer.getByRole('group', { name: 'Account menu' })).toBeVisible()
  return drawer
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('Install app is offered only once the browser offers to install', async ({ page }) => {
    await signedIn(page)
    await page.goto('/')
    let drawer = await openDrawer(page)
    await expect(drawer.getByRole('link', { name: 'Settings' })).toBeVisible()
    await expect(drawer.getByRole('button', { name: 'Install app' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(drawer).toHaveCount(0)

    await offerInstall(page)
    drawer = await openDrawer(page)
    // Under Settings.
    const rows = await drawer.getByRole('group', { name: 'Account menu' }).locator('[data-slot="sidebar-menu-button"]').allInnerTexts()
    expect(rows.slice(rows.indexOf('Settings'), rows.indexOf('Settings') + 2)).toEqual(['Settings', 'Install app'])
    await drawer.getByRole('button', { name: 'Install app' }).click()
    // The drawer closes, and the browser's own window opens.
    await expect(drawer).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => (window as unknown as { prompted?: number }).prompted)).toBe(1)
    // A prompt asks once; the row waits for the browser to offer again.
    drawer = await openDrawer(page)
    await expect(drawer.getByRole('button', { name: 'Install app' })).toHaveCount(0)
  })
})

test.describe('on an iPhone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  })

  test('Install app explains Add to Home Screen', async ({ page }) => {
    await signedIn(page)
    await page.goto('/')
    const drawer = await openDrawer(page)
    await drawer.getByRole('button', { name: 'Install app' }).click()
    await expect(drawer).toHaveCount(0)
    const steps = page.getByRole('dialog', { name: 'Add to Home Screen' })
    await expect(steps).toContainText("Open your browser's Share menu.")
    await expect(steps).toContainText('Choose Add to Home Screen.')
    await expect(steps).toContainText('Confirm with Add.')
    await steps.getByRole('button', { name: 'Close' }).click()
    await expect(steps).toHaveCount(0)
  })
})

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('the account menu offers Install app once the browser does', async ({ page }) => {
    await signedIn(page)
    await page.goto('/')
    const card = page.locator('.account-card')
    await card.click()
    await expect(page.getByRole('menuitem', { name: 'Settings' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Install app' })).toHaveCount(0)
    await page.keyboard.press('Escape')

    await offerInstall(page)
    await card.click()
    await page.getByRole('menuitem', { name: 'Install app' }).click()
    await expect.poll(() => page.evaluate(() => (window as unknown as { prompted?: number }).prompted)).toBe(1)
  })
})
