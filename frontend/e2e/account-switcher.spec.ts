import { expect, test } from '@playwright/test'

const alice = { id: '1', acct: 'alice', displayName: 'Alice', avatar: '', defaultVisibility: 'public' }
const bob = { ...alice, id: '2', acct: 'bob', displayName: 'Bob' }

test('switching resets the profile and sign-out removes only the selected account', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(({ alice, bob }) => {
    localStorage.setItem('eunha:active-account', '1')
    localStorage.setItem('eunha:me-account', JSON.stringify(alice))
    localStorage.setItem('eunha:me-id', alice.id)
    localStorage.setItem('eunha:accounts', JSON.stringify([
      { token: 'alice-token', account: alice }, { token: 'bob-token', account: bob },
    ]))
  }, { alice, bob })
  await page.route('**/api/v1/accounts/verify_credentials', (route) => {
    const account = route.request().headers().authorization === 'Bearer bob-token' ? bob : alice
    return route.fulfill({ json: { ...account, username: account.acct, display_name: account.displayName, source: { privacy: 'public' } } })
  })
  const revoked: string[] = []
  await page.route('**/oauth/revoke', (route) => {
    revoked.push(new URLSearchParams(route.request().postData() ?? '').get('token') ?? '')
    return route.fulfill({ json: {} })
  })
  const loggedOut: string[] = []
  await page.route('**/account/logout', (route) => {
    loggedOut.push(new URLSearchParams(route.request().postData() ?? '').get('account_id') ?? '')
    return route.fulfill({ body: '' })
  })
  await page.reload()
  await page.evaluate(() => localStorage.setItem('eunha:client', JSON.stringify({ client_id: 'web' })))
  await page.getByRole('button', { name: 'Account menu' }).click()
  // The account in use leads, ticked, and is not one to switch to.
  await expect(page.locator('.account-menu .current-account')).toContainText('Alice @alice')
  await expect(page.getByRole('menuitem', { name: 'Alice @alice', exact: true })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Bob @bob', exact: true }).click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('eunha:active-account'))).toBe('2')
  await expect(page.getByText('Bob', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Account menu' }).click()
  // The menu offers only the other account, and names the one it signs out.
  await expect(page.getByRole('menuitem', { name: 'Alice @alice', exact: true })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Bob @bob', exact: true })).toHaveCount(0)
  // Signing out asks first, and cancelling keeps the account.
  await page.getByRole('menuitem', { name: 'Sign out @bob', exact: true }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('Sign out @bob?')
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toHaveCount(0)
  expect(revoked).toEqual([])
  // Confirmed, it reloads the page once the server has signed the browser out.
  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('menuitem', { name: 'Sign out @bob', exact: true }).click()
  await Promise.all([
    page.waitForEvent('load'),
    confirm.getByRole('button', { name: 'Sign out', exact: true }).click(),
  ])
  await expect.poll(() => page.evaluate(() => localStorage.getItem('eunha:active-account'))).toBe('1')
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('eunha:accounts') ?? '[]').length)).toBe(1)
  // Signed out of the server too, so that signing in asks for a password again.
  expect(revoked).toEqual(['bob-token'])
  expect(loggedOut).toEqual([bob.id])
})

test('signing out of all accounts signs every saved account out, once confirmed', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(({ alice, bob }) => {
    localStorage.setItem('eunha:active-account', '1')
    localStorage.setItem('eunha:me-account', JSON.stringify(alice))
    localStorage.setItem('eunha:me-id', alice.id)
    localStorage.setItem('eunha:accounts', JSON.stringify([
      { token: 'alice-token', account: alice }, { token: 'bob-token', account: bob },
    ]))
    localStorage.setItem('eunha:client', JSON.stringify({ client_id: 'web' }))
  }, { alice, bob })
  await page.route('**/api/v1/accounts/verify_credentials', (route) =>
    route.fulfill({ json: { ...alice, username: alice.acct, display_name: alice.displayName, source: { privacy: 'public' } } }))
  const revoked: string[] = []
  await page.route('**/oauth/revoke', (route) => {
    revoked.push(new URLSearchParams(route.request().postData() ?? '').get('token') ?? '')
    return route.fulfill({ json: {} })
  })
  await page.route('**/account/logout', (route) => route.fulfill({ body: '' }))
  await page.reload()

  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('menuitem', { name: 'Sign out of all accounts' }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('All 2 accounts')
  await Promise.all([
    page.waitForEvent('load'),
    confirm.getByRole('button', { name: 'Sign out of all accounts' }).click(),
  ])
  expect(revoked.sort()).toEqual(['alice-token', 'bob-token'])
  expect(await page.evaluate(() => localStorage.getItem('eunha:accounts'))).toBeNull()
  expect(await page.evaluate(() => localStorage.getItem('eunha:active-account'))).toBeNull()
})

test('a legacy standalone token does not sign the browser in', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:token', 'legacy-token')
    localStorage.setItem('eunha:me-account', JSON.stringify({ id: '1', acct: 'alice', displayName: 'Alice' }))
  })
  await page.goto('/settings')
  await expect(page.getByRole('button', { name: 'Sign in' }).last()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Delete account' })).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('eunha:accounts'))).toBeNull()
})

test('a sign-in the server no longer takes is dropped, with a notice', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(({ alice, bob }) => {
    localStorage.setItem('eunha:active-account', '1')
    localStorage.setItem('eunha:me-account', JSON.stringify(alice))
    localStorage.setItem('eunha:me-id', alice.id)
    localStorage.setItem('eunha:accounts', JSON.stringify([
      { token: 'revoked-token', account: alice }, { token: 'bob-token', account: bob },
    ]))
  }, { alice, bob })
  // Alice's token was revoked, as a password change or a session ended
  // elsewhere does; the server answers every request made with it 401.
  await page.route('**/api/v1/**', (route) => {
    if (route.request().headers().authorization === 'Bearer revoked-token') {
      return route.fulfill({ status: 401, json: { error: 'Unauthorized' } })
    }
    return route.fallback()
  })
  await page.route('**/api/eunha/v1/web_app/session', (route) => route.fulfill({ json: { signed_in: false } }))
  await page.reload()
  await expect(page.getByText('@alice was signed out on this browser. Sign in again to go on.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in' }).last()).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('eunha:active-account'))).toBeNull()
  // Bob's sign-in stays for the switcher, but does not take over.
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('eunha:accounts') ?? '[]'))
  expect(saved.map((entry: { token: string }) => entry.token)).toEqual(['bob-token'])
  // Nothing on the page shows the client's raw error.
  await expect(page.getByText('Unauthorized')).toHaveCount(0)
})
