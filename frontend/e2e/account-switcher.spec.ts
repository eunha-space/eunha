import { expect, test, type Page, type Route } from '@playwright/test'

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

test.describe('unread notifications on another account', () => {
  const carol = { ...alice, id: '3', acct: 'carol', displayName: 'Carol' }
  const dot = '[data-other-unread]'

  // What each account has unread, or the status its request fails with.
  async function signIn(page: Page, unread: Record<string, number | { status: number }>) {
    await page.addInitScript((accounts) => {
      if (localStorage.getItem('eunha:accounts')) return
      localStorage.setItem('eunha:active-account', '1')
      localStorage.setItem('eunha:accounts', JSON.stringify(accounts))
    }, [alice, bob, carol].map((account) => ({ token: `${account.acct}-token`, account })))
    const asking = (route: Route) => /^Bearer (\w+)-token$/.exec(route.request().headers().authorization ?? '')?.[1] ?? ''
    await page.route('**/api/v1/timelines/**', (route) => route.fulfill({ json: [] }))
    await page.route('**/api/v1/accounts/verify_credentials', (route) => {
      const account = [alice, bob, carol].find(({ acct }) => acct === asking(route)) ?? alice
      return route.fulfill({ json: { ...account, username: account.acct, display_name: account.displayName, source: { privacy: 'public' } } })
    })
    await page.route('**/api/v1/notifications/unread_count**', (route) => {
      const answer = unread[asking(route)] ?? 0
      return typeof answer === 'number' ? route.fulfill({ json: { count: answer } }) : route.fulfill({ status: answer.status, json: { error: 'no' } })
    })
  }

  test('puts a dot on the account card, and the count beside the account', async ({ page }) => {
    await signIn(page, { alice: 2, bob: 3, carol: 0 })
    await page.goto('/')
    const card = page.getByRole('button', { name: 'Account menu, unread notifications on another account' })
    await expect(card.locator(dot)).toBeVisible()
    // The current account's own count stays on Notifications.
    await expect(page.locator('aside').getByLabel('2 unread')).toBeVisible()
    await card.click()
    await expect(page.getByRole('menuitem', { name: /@bob/ }).getByLabel('3 unread')).toBeVisible()
    await expect(page.getByRole('menuitem', { name: /@carol/ }).getByLabel(/unread/)).toHaveCount(0)
    await expect(page.locator('.account-menu .current-account').getByLabel(/unread/)).toHaveCount(0)

    // Switched to, that account's count is the one on Notifications, and the
    // dot is for the account just left.
    await page.getByRole('menuitem', { name: /@bob/ }).click()
    await expect(page.locator('aside').getByLabel('3 unread')).toBeVisible()
    await expect(page.locator('.account-card').locator(dot)).toBeVisible()
  })

  test('shows none for the current account alone, or for a sign-in the server refuses', async ({ page }) => {
    await signIn(page, { alice: 2, bob: { status: 401 }, carol: 0 })
    const refused = page.waitForResponse((response) => response.url().includes('/unread_count') && response.status() === 401)
    await page.goto('/')
    await refused
    await expect(page.locator('aside').getByLabel('2 unread')).toBeVisible()
    await expect(page.locator(dot)).toHaveCount(0)
    await page.getByRole('button', { name: 'Account menu', exact: true }).click()
    // The account is still there to switch to.
    await expect(page.getByRole('menuitem', { name: 'Bob @bob', exact: true })).toBeVisible()
  })

  test('comes and goes while the page stays open', async ({ page }) => {
    const unread = { bob: 0 }
    await signIn(page, unread)
    await page.clock.install()
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Account menu', exact: true })).toBeVisible()
    await expect(page.locator(dot)).toHaveCount(0)
    unread.bob = 1
    await page.clock.fastForward(61_000)
    await expect(page.locator('.account-card').locator(dot)).toBeVisible()
    unread.bob = 0
    await page.clock.fastForward(61_000)
    await expect(page.locator(dot)).toHaveCount(0)
  })

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 375, height: 812 } })

    test('puts the dot on the top bar’s avatar and the drawer’s, and the count in the drawer', async ({ page }) => {
      await signIn(page, { alice: 0, bob: 120, carol: 0 })
      await page.goto('/')
      const avatar = page.getByRole('button', { name: 'Open menu, unread notifications on another account' })
      await expect(avatar.locator(dot)).toBeVisible()
      await avatar.click()
      const profile = page.getByRole('button', { name: 'Account menu, unread notifications on another account' })
      await expect(profile.locator(dot)).toBeVisible()
      await profile.click()
      await expect(page.getByRole('button', { name: /@bob/ }).getByLabel('120 unread')).toHaveText('99+')
      await expect(page.getByRole('button', { name: /@carol/ }).getByLabel(/unread/)).toHaveCount(0)
    })
  })
})

test('a changed profile picture reaches the switcher, and leaves other tabs where they are', async ({ context }) => {
  const old = '/avatars/old.svg'
  await context.addInitScript((accounts) => {
    if (localStorage.getItem('eunha:accounts')) return
    localStorage.setItem('eunha:active-account', '1')
    localStorage.setItem('eunha:accounts', JSON.stringify(accounts))
  }, [alice, bob].map((account) => ({ token: `${account.acct}-token`, account: { ...account, avatar: old, avatarStatic: old } })))
  const pictures: Record<string, string> = { alice: old, bob: old }
  await context.route('**/avatars/*.svg', (route) =>
    route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>' }))
  await context.route('**/api/v1/timelines/**', (route) => route.fulfill({ json: [] }))
  await context.route('**/api/v1/accounts/verify_credentials', (route) => {
    const account = route.request().headers().authorization === 'Bearer bob-token' ? bob : alice
    const picture = pictures[account.acct]
    return route.fulfill({ json: {
      ...account, username: account.acct, display_name: account.displayName,
      avatar: picture, avatar_static: picture, source: { privacy: 'public' },
    } })
  })

  const other = await context.newPage()
  await other.goto('/about')
  await expect(other.locator('.account-card img')).toHaveAttribute('src', old)

  pictures.alice = '/avatars/alice.svg'
  pictures.bob = '/avatars/bob.svg'
  const page = await context.newPage()
  await page.goto('/')
  await expect(page.locator('.account-card img')).toHaveAttribute('src', '/avatars/alice.svg')
  // The other account's is asked for when the accounts are opened.
  await page.getByRole('button', { name: 'Account menu' }).click()
  await expect(page.getByRole('menuitem', { name: /@bob/ }).locator('img')).toHaveAttribute('src', '/avatars/bob.svg')

  // Switched away from, the account edited here keeps its new picture.
  const saved = () => page.evaluate(() =>
    (JSON.parse(localStorage.getItem('eunha:accounts') ?? '[]') as { account: { avatar: string } }[]).map(({ account }) => account.avatar))
  expect(await saved()).toEqual(['/avatars/alice.svg', '/avatars/bob.svg'])
  await expect(other).toHaveURL(/\/about$/)
})
