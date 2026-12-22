import { expect, test } from '@playwright/test'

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

for (const [privacy, options] of [
  ['public', ['Public', 'Followers']],
  // Offered only to an account that already posts so.
  ['unlisted', ['Public', 'Quiet public', 'Followers']],
] as const) {
  test(`the default audience is chosen, from ${privacy}`, async ({ page }) => {
    let source: Record<string, unknown> = { privacy, language: 'en', quote_policy: 'public' }
    const me = () => ({ id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', emojis: [], source })
    await page.route('**/api/v1/accounts/verify_credentials', (route) => route.fulfill({ json: me() }))
    await page.route('**/api/v1/accounts/update_credentials', (route) => {
      expect(route.request().postData()).toContain('private')
      source = { ...source, privacy: 'private' }
      return route.fulfill({ json: me() })
    })
    await page.route('**/api/eunha/v1/preferences', (route) =>
      route.fulfill({ json: { noindex: false, show_application: true } }))
    // Mastodon's address for it leads to where it is.
    await page.goto('/settings/preferences/posting_defaults')
    await expect(page).toHaveURL(/\/settings\/privacy$/)
    const picker = page.getByRole('combobox', { name: 'Who can see new posts' })
    await picker.click()
    await expect(page.getByRole('option')).toHaveText([...options])
    await page.getByRole('option', { name: 'Followers' }).click()
    await expect(picker).toContainText('Followers')
    // The composer starts from it.
    await expect.poll(() => page.evaluate(() =>
      JSON.parse(localStorage.getItem('eunha:me-account') ?? '{}').defaultVisibility,
    )).toBe('private')
  })
}

test('protecting posts asks first, and holds the settings it decides', async ({ page }) => {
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
  await page.route('**/api/eunha/v1/preferences', (route) =>
    route.fulfill({ json: { noindex: false, show_application: true } }))
  await page.goto('/settings/privacy')
  const protect = page.getByRole('switch', { name: 'Protect your posts' })
  const accepts = page.getByRole('switch', { name: 'Automatically accept new followers' })
  await expect(accepts).toBeChecked()

  await protect.click()
  await expect(page.getByText('Posts that are already public stay open to anyone with their link')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(protect).not.toBeChecked()
  expect(sent).toEqual([])

  await protect.click()
  await page.getByRole('button', { name: 'Protect', exact: true }).click()
  await expect(protect).toBeChecked()
  expect(sent[0]).toContain('protected')
  // It decides the whole section, which goes.
  await expect(accepts).toHaveCount(0)
  await expect(page.getByRole('switch')).toHaveCount(1)

  await expect(page.getByRole('combobox', { name: 'Who can see new posts' })).toHaveCount(0)

  await protect.click()
  await expect(page.getByText('Everyone waiting for your approval is accepted')).toBeVisible()
  await page.getByRole('button', { name: 'Stop protecting' }).click()
  await expect(protect).not.toBeChecked()
  await expect(accepts).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Who can see new posts' })).toBeEnabled()
  await expect(page.getByRole('switch', { name: 'Display from which app you sent a post' })).toBeChecked()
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
  await page.getByRole('textbox', { name: 'List name' }).fill('Friends')
  await page.getByRole('button', { name: 'Create list' }).click()
  await expect(page).toHaveURL(/\/lists\/7$/)
  await page.getByRole('button', { name: 'Manage list' }).click()
  await page.getByRole('switch', { name: 'Hide list members from Home' }).click()
  await page.getByRole('button', { name: 'Save list' }).click()
  await expect.poll(() => changes).toMatchObject({ exclusive: true, replies_policy: 'list' })
})
