import { expect, test, type Locator } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([
      { token: 'test-token', account: { id: '1', acct: 'alice' } },
    ]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials', (route) =>
    route.fulfill({ json: {
      id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', emojis: [],
      source: { privacy: 'public', language: 'en' },
    } }),
  )
})

test('protecting posts asks first, and is the only privacy setting', async ({ page }) => {
  let on = false
  const sent: string[] = []
  const me = () => ({
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', emojis: [], locked: on,
    source: { privacy: on ? 'private' : 'public', language: 'en', quote_policy: 'public', ...(on && { protected: true }) },
  })
  await page.route('**/api/v1/accounts/verify_credentials', (route) => route.fulfill({ json: me() }))
  await page.route('**/api/v1/accounts/update_credentials', (route) => {
    sent.push(route.request().postData() ?? '')
    on = !on
    return route.fulfill({ json: me() })
  })
  // Mastodon's address for the posting defaults leads here.
  await page.goto('/settings/preferences/posting_defaults')
  await expect(page).toHaveURL(/\/settings\/privacy$/)
  const protect = page.getByRole('switch', { name: 'Protect your posts' })
  await expect(protect).not.toBeChecked()
  await expect(page.getByText('You approve who follows you')).toHaveCount(0)
  await expect(page.getByRole('switch')).toHaveCount(1)
  await expect(page.getByRole('combobox')).toHaveCount(0)

  await protect.click()
  await expect(page.getByText('Posts that are already public stay public')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(protect).not.toBeChecked()
  expect(sent).toEqual([])

  await protect.click()
  // Each difference from X is ticked before it can be turned on, or off again.
  const ticks = page.getByRole('alertdialog').getByRole('checkbox')
  const tickEach = async (go: Locator) => {
    await expect(ticks.first()).toBeVisible()
    for (const tick of await ticks.all()) {
      await expect(tick).not.toBeChecked()
      await expect(go).toBeDisabled()
      await tick.click()
    }
    await go.click()
  }
  await tickEach(page.getByRole('button', { name: 'Protect', exact: true }))
  await expect(protect).toBeChecked()
  expect(sent[0]).toContain('protected')

  await protect.click()
  await expect(page.getByText('Everyone waiting for your approval becomes your follower')).toBeVisible()
  await expect(page.getByText('while protected does not become public')).toBeVisible()
  await expect(page.getByRole('alertdialog').getByRole('link', { name: 'follow request' }))
    .toHaveAttribute('href', '/follow-requests')
  await tickEach(page.getByRole('button', { name: 'Stop protecting' }))
  await expect(protect).not.toBeChecked()
  await expect(page.getByRole('switch')).toHaveCount(1)
})

test('an account that only approves followers is told it is not protected', async ({ page }) => {
  let source: Record<string, unknown> = { privacy: 'private', language: 'en' }
  const me = () => ({
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', emojis: [], locked: true, source,
  })
  await page.route('**/api/v1/accounts/verify_credentials', (route) => route.fulfill({ json: me() }))
  await page.route('**/api/v1/accounts/update_credentials', (route) => {
    source = { ...source, protected: true }
    return route.fulfill({ json: me() })
  })
  await page.goto('/settings/privacy')
  const protect = page.getByRole('switch', { name: 'Protect your posts' })
  const note = page.getByText('its author is notified even if they don’t follow you')
  await expect(protect).not.toBeChecked()
  await expect(note).toBeVisible()

  await protect.click()
  const ticks = page.getByRole('alertdialog').getByRole('checkbox')
  await expect(ticks.first()).toBeVisible()
  for (const tick of await ticks.all()) await tick.click()
  await page.getByRole('button', { name: 'Protect', exact: true }).click()
  await expect(protect).toBeChecked()
  await expect(note).toHaveCount(0)
})

test('a keyword filter is created with the selected contexts and action', async ({ page }) => {
  let saved: Record<string, unknown> | null = null
  await page.route('**/api/v2/filters', (route) => {
    if (route.request().method() === 'POST') {
      saved = route.request().postDataJSON()
      return route.fulfill({ json: { id: '7' } })
    }
    return route.fulfill({ json: saved ? [{
      id: '7', title: 'Spoilers', context: ['home'], filter_action: 'warn',
      keywords: [{ id: '8', keyword: 'ending', whole_word: true }], statuses: [],
    }] : [] })
  })
  await page.goto('/filters')
  await page.getByRole('button', { name: 'New filter' }).click()
  await page.getByRole('textbox', { name: 'Filter name' }).fill('Spoilers')
  await page.getByRole('textbox', { name: 'Keyword 1' }).fill('ending')
  await page.getByRole('button', { name: 'Save filter' }).click()
  await expect(page.getByRole('heading', { name: 'Spoilers' })).toBeVisible()
  expect(saved).toMatchObject({
    title: 'Spoilers', context: ['home'], filter_action: 'warn',
    keywords_attributes: [{ keyword: 'ending', whole_word: true }],
  })
})

test('creating a list opens its timeline and allows editing list preferences', async ({ page }) => {
  let changes: Record<string, unknown> | null = null
  const list = { id: '7', title: 'Friends', replies_policy: 'list', exclusive: false }
  await page.route('**/api/v1/lists', (route) =>
    route.fulfill({ json: route.request().method() === 'POST' ? list : [] }),
  )
  await page.route('**/api/v1/lists/7', (route) => {
    if (route.request().method() !== 'GET') changes = route.request().postDataJSON()
    return route.fulfill({ json: { ...list, ...changes } })
  })
  await page.route('**/api/v1/lists/7/accounts?*', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/timelines/list/7?*', (route) => route.fulfill({ json: [] }))
  await page.goto('/lists')
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByRole('textbox', { name: 'List name' }).fill('Friends')
  await page.getByRole('button', { name: 'Create list' }).click()
  await expect(page).toHaveURL(/\/lists\/7$/)
  await page.getByRole('button', { name: 'Manage list' }).click()
  await page.getByRole('switch', { name: 'Hide list members from Home' }).click()
  await page.getByRole('button', { name: 'Save list' }).click()
  await expect.poll(() => changes).toMatchObject({ exclusive: true, replies_policy: 'list' })
})
