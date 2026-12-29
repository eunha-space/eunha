import { expect, test, type Page } from '@playwright/test'

// The page of something on another server is for members. Its head names the
// page a visitor goes to instead (src/web/redirect.rs).
const carol = {
  id: '3', username: 'carol', acct: 'carol@remote.example', display_name: 'Carol', note: '',
  url: 'https://remote.example/@carol', uri: 'https://remote.example/users/carol',
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 0,
  created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
}

async function open(page: Page) {
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: carol }))
  await page.route('**/api/v1/accounts/3/statuses**', (r) => r.fulfill({ json: [] }))
  await page.route('**/redirect/accounts/3', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<h1>You are leaving</h1>' }),
  )
  await page.route('**/@carol@remote.example', async (r) => {
    const response = await r.fetch()
    const html = (await response.text()).replace('</head>', '<meta name="visitors-go-to" content="/redirect/accounts/3" /></head>')
    await r.fulfill({ response, body: html })
  })
  await page.goto('/@carol@remote.example')
}

test("a visitor leaves a remote profile for the page that links the original", async ({ page }) => {
  await page.route('**/api/eunha/v1/web_app/session', (r) => r.fulfill({ json: { signed_in: false } }))
  await open(page)
  await expect(page.getByRole('heading', { name: 'You are leaving' })).toBeVisible()
  await expect(page).toHaveURL(/\/redirect\/accounts\/3$/)
})

test('a visitor leaves even when the server cannot say who is signed in', async ({ page }) => {
  await page.route('**/api/eunha/v1/web_app/session', (r) => r.abort())
  await open(page)
  await expect(page).toHaveURL(/\/redirect\/accounts\/3$/)
})

test('a member stays on it', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '9', acct: 'me' } }]))
    localStorage.setItem('eunha:active-account', '9')
  })
  await open(page)
  await expect(page.getByRole('heading', { name: 'Carol' }).first()).toBeVisible()
  await expect(page).toHaveURL(/\/@carol@remote\.example$/)
})

test('one signed in on the account pages is signed in here, not sent away', async ({ page }) => {
  await page.route('**/api/eunha/v1/web_app/session', (r) => r.fulfill({ json: { signed_in: true } }))
  await page.route('**/api/eunha/v1/web_app', (r) =>
    r.fulfill({ json: {
      client_id: 'own',
      redirect_uri: `${new URL(r.request().url()).origin}/auth/callback`,
      scopes: 'read write follow push admin:read admin:write',
    } }),
  )
  await page.route('**/oauth/authorize**', (r) => r.fulfill({ contentType: 'text/html', body: '<h1>Authorizing</h1>' }))
  await open(page)
  await expect(page.getByRole('heading', { name: 'Authorizing' })).toBeVisible()
})
