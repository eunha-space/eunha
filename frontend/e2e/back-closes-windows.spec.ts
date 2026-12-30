import { expect, test, type Page } from '@playwright/test'
import { openPage } from './every-page.ts'

// Back closes a window as it does a question (back-closes.spec.ts), and what a
// window leads to is one step from the page it was opened on.
test.use({ viewport: { width: 390, height: 844 } })

const path = (page: Page) => page.evaluate(() => location.pathname)
const open = (page: Page, path: string) =>
  page.evaluate((detail) => window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail })), path)
async function openFromHome(page: Page, to: string) {
  await openPage(page, '/', { locale: 'en', app: false })
  await open(page, to)
  await expect.poll(() => path(page)).toBe(to)
}

for (const [at, button] of [['/lists', 'New list'], ['/collections', 'New collection']] as const) {
  test(`${at} shows what there is, and Back closes the window for a new one`, async ({ page }) => {
    await openFromHome(page, at)
    await expect(page.locator('.page-frame').getByRole('textbox')).toHaveCount(0)
    await page.getByRole('button', { name: button }).click()
    const window = page.getByRole('dialog', { name: button })
    await expect(window.getByRole('textbox').first()).toBeVisible()
    await page.goBack()
    await expect(window).toHaveCount(0)
    expect(await path(page)).toBe(at)
    await page.goBack()
    await expect.poll(() => path(page)).toBe('/')
  })
}

test('a new list is one step from the lists', async ({ page }) => {
  await openFromHome(page, '/lists')
  await page.route(/\/api\/v1\/lists$/, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ json: { id: '1', title: 'Friends', replies_policy: 'list', exclusive: false } })
      : route.fallback())
  await page.getByRole('button', { name: 'New list' }).click()
  await page.getByRole('textbox', { name: 'List name' }).fill('Friends')
  await page.getByRole('button', { name: 'Create list' }).click()
  await expect.poll(() => path(page)).toBe('/lists/1')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.waitForTimeout(300)
  expect(await path(page)).toBe('/lists/1')
  await page.goBack()
  await expect.poll(() => path(page)).toBe('/lists')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.goBack()
  await expect.poll(() => path(page)).toBe('/')
})

test('a profile being edited is closed by Back, which asks first once something is changed', async ({ page }) => {
  await openFromHome(page, '/@alice')
  const window = page.getByRole('dialog')
  const question = page.getByRole('alertdialog')
  await page.getByRole('button', { name: 'Edit profile' }).click()
  await expect(window).toBeVisible()
  await page.goBack()
  await expect(window).toHaveCount(0)
  expect(await path(page)).toBe('/@alice')

  await page.getByRole('button', { name: 'Edit profile' }).click()
  await window.getByRole('textbox').first().fill('Somebody else')
  for (let time = 0; time < 2; time++) {
    await page.goBack()
    await expect(question).toBeVisible()
    await page.goBack()
    await expect(question).toHaveCount(0)
    await expect(window.getByRole('textbox').first()).toHaveValue('Somebody else')
  }
  await page.goBack()
  await question.getByRole('button', { name: 'Discard' }).click()
  await expect(window).toHaveCount(0)
  expect(await path(page)).toBe('/@alice')
  await page.goBack()
  await expect.poll(() => path(page)).toBe('/')
})

test('a post being reported is closed by Back', async ({ page }) => {
  await openFromHome(page, '/@bob')
  await page.locator('[data-post]').first().getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: /^Report/ }).click()
  const window = page.getByRole('dialog')
  await expect(window).toBeVisible()
  await page.goBack()
  await expect(window).toHaveCount(0)
  expect(await path(page)).toBe('/@bob')
})
