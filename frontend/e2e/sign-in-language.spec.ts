import { expect, test, type Page, type Route } from '@playwright/test'

// The first page after signing in paints in the account's language, which the
// sign-in asks for and keeps (`completeLogin`), and a sign-in goes on without
// an answer. The browser's language is English. Every request is stubbed.
const account = {
  id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', note: '',
  url: 'https://example.com/@alice', uri: 'https://example.com/users/alice',
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  source: { privacy: 'public', fields: [] },
  followers_count: 0, following_count: 0, statuses_count: 0,
  created_at: '2026-01-01T00:00:00Z', last_status_at: null, locked: false, bot: false, group: false,
}

/** Comes back from the authorization page, `preferences` answering the sign-in
 *  itself. The page after gets no answer, so what it shows was kept. */
async function comeBack(page: Page, preferences: (route: Route) => unknown) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:client', JSON.stringify({ client_id: 'web' }))
  })
  await page.route('**/api/v1/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/markers**', (r) => r.fulfill({ json: {} }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/accounts/verify_credentials', (r) => r.fulfill({ json: account }))
  await page.route('**/oauth/token', (r) => r.fulfill({ json: { access_token: 'test-token' } }))
  await page.route('**/api/eunha/v1/preferences', (r) =>
    new URL(page.url()).pathname === '/auth/callback' ? preferences(r) : undefined)
  await page.goto('/auth/callback?code=code')
  await page.waitForURL((url) => url.pathname === '/')
}

test('the first page after signing in is in the language of the account', async ({ page }) => {
  await comeBack(page, (r) => r.fulfill({ json: { locale: 'ko' } }))
  await expect(page.getByRole('link', { name: '알림' }).first()).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko')
})

for (const [what, answer] of [
  ['none', () => undefined],
  ['an error', (r: Route) => r.fulfill({ status: 500, json: {} })],
  ['no language set', (r: Route) => r.fulfill({ json: { locale: null } })],
] as const) {
  test(`signing in goes on when the answer is ${what}`, async ({ page }) => {
    await comeBack(page, answer)
    await expect(page.getByRole('link', { name: 'Notifications' }).first()).toBeVisible()
  })
}
