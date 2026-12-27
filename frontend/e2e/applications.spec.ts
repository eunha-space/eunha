import { expect, test } from '@playwright/test'

// Client-only: Settings → Development, with its API stubbed here.
test('an application is made, its token regenerated, and deleted', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    localStorage.setItem(
      'eunha:me-account',
      JSON.stringify({ id: '1', acct: 'alice', defaultVisibility: 'public' }),
    )
  })
  let app: Record<string, unknown> | null = null
  await page.route('**/api/eunha/v1/applications', async (route) => {
    if (route.request().method() === 'POST') {
      app = {
        id: '7',
        ...route.request().postDataJSON(),
        created_at: '2026-12-27T00:00:00.000Z',
        client_id: 'client-key',
        client_secret: 'client-secret',
        access_token: 'first-token',
      }
      await route.fulfill({ json: app })
    } else {
      await route.fulfill({ json: app ? [app] : [] })
    }
  })
  await page.route('**/api/eunha/v1/applications/7', async (route) => {
    if (route.request().method() === 'DELETE') {
      app = null
      await route.fulfill({ json: {} })
    } else {
      await route.fulfill({ json: app })
    }
  })
  await page.route('**/api/eunha/v1/applications/7/regenerate', async (route) => {
    app = { ...app, access_token: 'second-token' }
    await route.fulfill({ json: app })
  })

  await page.goto('/settings')
  await page.getByRole('link', { name: /^Development/ }).click()
  await expect(page.getByText('You have no applications.')).toBeVisible()

  await page.getByRole('link', { name: 'New application' }).click()
  await page.getByLabel('Application name').fill('Dice bot')
  await page.getByRole('checkbox', { name: /^write:statuses/ }).click()
  await page.getByRole('button', { name: 'Submit' }).click()

  const token = page.getByLabel('Your access token', { exact: true })
  await expect(token).toHaveValue('first-token')
  await expect(token).toHaveAttribute('type', 'password')
  expect(app).toMatchObject({
    name: 'Dice bot',
    redirect_uris: ['urn:ietf:wg:oauth:2.0:oob'],
    scopes: ['profile', 'write:statuses'],
  })
  await page.getByRole('button', { name: 'Show: Your access token' }).click()
  await expect(token).toHaveAttribute('type', 'text')

  await page.getByRole('button', { name: 'Regenerate access token' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Regenerate' }).click()
  await expect(token).toHaveValue('second-token')

  await page.getByRole('button', { name: 'Delete application' }).click()
  await page.getByRole('alertdialog', { name: 'Delete Dice bot?' }).getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('You have no applications.')).toBeVisible()
})
