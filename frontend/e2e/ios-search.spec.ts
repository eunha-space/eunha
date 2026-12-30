import { devices, expect, test, type Page } from '@playwright/test'

// A field with the focus is what keeps a phone's keyboard up, over half of
// what was searched for, so Enter in a search box takes the focus from it.

const { viewport, userAgent, hasTouch, isMobile, deviceScaleFactor } = devices['iPhone 13']
test.use({ viewport, userAgent, hasTouch, isMobile, deviceScaleFactor })

const alice = {
  id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', note: '', url: '', uri: '', avatar: '',
  avatar_static: '', header: '', header_static: '', emojis: [], fields: [], followers_count: 0, following_count: 0,
  statuses_count: 1, created_at: '2026-01-01T00:00:00Z', last_status_at: null, locked: false, bot: false, group: false,
  discoverable: true, indexable: true,
}

async function signIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    // An administrator.
    r.fulfill({ json: { ...alice, source: { privacy: 'public' }, role: { id: '3', name: 'Admin', permissions: '1' } } }))
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: alice }))
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/trends/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/suggestions**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/custom_emojis', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/admin/accounts**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/search**', (r) => r.fulfill({ json: { accounts: [], hashtags: [], statuses: [] } }))
}

const noKeyboard = (page: Page) => expect(page.locator('input:focus, textarea:focus')).toHaveCount(0)

test('Enter puts the keyboard away on the way from Explore to what was found', async ({ page }) => {
  await signIn(page)
  await page.goto('/explore/posts')
  const explore = page.getByRole('searchbox', { name: 'Search' })
  await explore.fill('안녕')
  await explore.press('Enter')

  // Nor does the page of results raise it again.
  await expect(page.getByText('No results for “안녕”.')).toBeVisible()
  const box = page.getByPlaceholder('Search posts, people, and hashtags')
  await expect(box).toHaveValue('안녕')
  await noKeyboard(page)

  // It is there for the next search, and away again after it.
  await box.tap()
  await expect(box).toBeFocused()
  await box.fill('tea')
  await box.press('Enter')
  await expect(page.getByText('No results for “tea”.')).toBeVisible()
  await noKeyboard(page)
})

test('Search opened with nothing searched for is ready to type in', async ({ page }) => {
  await signIn(page)
  await page.goto('/search')
  await expect(page.getByPlaceholder('Search posts, people, and hashtags')).toBeFocused()
})

test('Enter puts the keyboard away in a search of a profile', async ({ page }) => {
  await signIn(page)
  await page.goto('/@alice/search')
  const box = page.getByRole('searchbox')
  await expect(box).toBeFocused()
  await box.fill('tea')
  await box.press('Enter')
  await expect(page).toHaveURL(/\/@alice\/search\?q=tea$/)
  await noKeyboard(page)
})

test('Enter puts the keyboard away in the emoji picker, which stays open', async ({ page }) => {
  await signIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).tap()
  const post = page.getByPlaceholder('What would you like to say?')
  await post.fill('Cheers ')
  await page.getByRole('button', { name: 'Insert emoji' }).tap()
  const box = page.getByRole('searchbox', { name: 'Search emoji' })
  await box.fill('tada')
  await box.press('Enter')
  await noKeyboard(page)
  await page.getByRole('region', { name: 'Search results' }).getByRole('button', { name: /^🎉 / }).tap()
  await expect(post).toHaveValue('Cheers 🎉 ')
})

test('Enter puts the keyboard away in a search of the accounts', async ({ page }) => {
  await signIn(page)
  await page.goto('/admin/accounts')
  const box = page.getByRole('search').getByRole('textbox').first()
  await box.fill('bob')
  await box.press('Enter')
  await expect(page).toHaveURL(/\/admin\/accounts\?.*=bob/)
  await noKeyboard(page)
})
