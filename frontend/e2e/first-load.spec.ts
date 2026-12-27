import { test, expect, type Page } from '@playwright/test'

// What the first page brings, and what comes after it (pages/occasional.ts).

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
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: [] }))
}

const goTo = (page: Page, path: string) =>
  page.evaluate((to) => {
    history.pushState({}, '', to)
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }))
  }, path)

test('the timeline does not wait for the pages seldom opened', async ({ page }) => {
  await signIn(page)
  // Never answered.
  await page.route(/\/occasional[.-]/, () => {})
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'New post' }).first()).toBeVisible()
})

test('a page seldom opened is here before it is asked for', async ({ page }) => {
  await signIn(page)
  const fetched = page.waitForResponse(/\/occasional[.-]/)
  await page.goto('/')
  await (await fetched).finished()
  await page.route(/\/assets\//, (r) => r.abort())
  await goTo(page, '/settings')
  await expect(page.getByRole('heading', { name: 'Settings' }).first()).toBeVisible()
})

test('a page seldom opened can be the first one', async ({ page }) => {
  await signIn(page)
  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: 'Settings' }).first()).toBeVisible()
})

test.describe('in Korean', () => {
  test.use({ locale: 'ko-KR' })
  test.skip(!!process.env.E2E_DEV, 'the build puts it in the page')

  test('the messages are asked for along with the app', async ({ page }) => {
    await signIn(page)
    // With the app's own code held back, only the page can have asked.
    await page.route(/\/assets\/main-.*\.js/, () => {})
    const messages = page.waitForRequest(/\/assets\/ko-.*\.js/)
    await page.goto('/', { waitUntil: 'commit' })
    await messages
  })
})
