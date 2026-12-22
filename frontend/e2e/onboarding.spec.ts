import { expect, test } from '@playwright/test'

// Client-only: the account is signed in through localStorage, and
// `verify_credentials` and `update_credentials` are stubbed here.
const signedIn = async (page: import('@playwright/test').Page) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
}

const account = (discoverable: boolean | null) => ({
  id: '1',
  username: 'alice',
  acct: 'alice',
  display_name: '',
  note: '',
  avatar: '/avatars/original/missing.png',
  header: '/headers/original/missing.png',
  discoverable,
  locked: false,
  fields: [],
  emojis: [],
  source: { note: '', fields: [], privacy: 'public', sensitive: false, language: null },
})

const stub = async (page: import('@playwright/test').Page, discoverable: boolean | null) => {
  const sent: string[] = []
  await page.route('**/api/v1/accounts/verify_credentials', (route) =>
    route.fulfill({ json: account(discoverable) }),
  )
  await page.route('**/api/v1/accounts/update_credentials', async (route) => {
    sent.push(route.request().postData() ?? '')
    await route.fulfill({ json: account(true) })
  })
  return sent
}

// A new account is discoverable already, and one that is not keeps that: the
// step neither asks nor sends it.
test('the profile step saves the profile, and leaves discovery alone', async ({ page }) => {
  await signedIn(page)
  const sent = await stub(page, false)

  await page.goto('/start/profile')
  await expect(page.getByRole('heading', { name: 'Profile setup' })).toBeVisible()
  await page.getByLabel('Display name').fill('Alice')
  await expect(page.getByRole('switch')).toHaveCount(0)
  await page.getByRole('button', { name: 'Finish' }).click()

  await expect(page).toHaveURL(/\/$/)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain('Alice')
  expect(sent[0]).not.toMatch(/discoverable|indexable/)
})
