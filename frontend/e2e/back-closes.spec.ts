import { expect, test, type Page } from '@playwright/test'
import { openPage } from './every-page.ts'
import { isStill } from './still-page.ts'

// Back, as an Android phone has it, closes what is asked over a page and leaves
// the page; and nothing answered leaves a step in the history behind it.
test.use({ viewport: { width: 390, height: 844 } })

const path = (page: Page) => page.evaluate(() => location.pathname)
const question = (page: Page) => page.getByRole('alertdialog')

/** From home to Messages, and there asked whether to delete a chat. */
async function askInMessages(page: Page) {
  await openPage(page, '/', { locale: 'en', app: false })
  await page.locator('.tab-bar').getByRole('link', { name: /Messages/ }).click()
  await page.getByRole('button', { name: /^Delete conversation with/ }).first().click()
  await expect(question(page)).toBeVisible()
}

test('Back answers a question no, and the next one leaves the page', async ({ page }) => {
  await askInMessages(page)
  await page.goBack()
  await expect(question(page)).toHaveCount(0)
  expect(await path(page)).toBe('/messages')
  await expect(page.locator('[data-chat]')).toHaveCount(3)
  await page.goBack()
  await expect.poll(() => path(page)).toBe('/')
})

for (const answer of ['Cancel', 'Delete']) {
  test(`one Back leaves the page after ${answer}`, async ({ page }) => {
    await askInMessages(page)
    await question(page).getByRole('button', { name: answer }).click()
    await expect(question(page)).toHaveCount(0)
    await expect(page.locator('[data-chat]')).toHaveCount(answer === 'Delete' ? 2 : 3)
    await page.goBack()
    await expect.poll(() => path(page)).toBe('/')
  })
}

test('a question over the composer goes first, and Discard takes both away', async ({ page }) => {
  await openPage(page, '/', { locale: 'en', app: false })
  await page.locator('.tab-bar').getByRole('link', { name: /Notifications/ }).click()
  await expect.poll(() => path(page)).toBe('/notifications')
  await page.getByRole('button', { name: 'New post' }).click()
  const words = page.getByRole('textbox')
  await words.fill('Not yet')
  // Asked and kept at, by Back alone, as often as it is pressed.
  for (let time = 0; time < 2; time++) {
    await page.goBack()
    await expect(question(page)).toBeVisible()
    await page.goBack()
    await expect(question(page)).toHaveCount(0)
    await expect(words).toHaveValue('Not yet')
    expect(await path(page)).toBe('/notifications')
  }

  await page.keyboard.press('Escape')
  await question(page).getByRole('button', { name: 'Discard' }).click()
  await expect(words).toHaveCount(0)
  expect(await path(page)).toBe('/notifications')
  await page.goBack()
  await expect.poll(() => path(page)).toBe('/')
})

test('a page an answer leads to takes the place of the question', async ({ page }) => {
  await openPage(page, '/', { locale: 'en', app: false })
  const go = (path: string) => page.evaluate((detail) => window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail })), path)
  await go('/collections')
  await expect.poll(() => path(page)).toBe('/collections')
  await isStill(page)
  await go('/lists/1')
  await expect.poll(() => path(page)).toBe('/lists/1')
  await isStill(page)
  await page.getByRole('button', { name: 'Manage list' }).click()
  await page.getByRole('button', { name: /^Delete/ }).last().click()
  await question(page).getByRole('button', { name: 'Delete' }).click()
  await expect.poll(() => path(page)).toBe('/lists')
  await page.goBack()
  await expect.poll(() => path(page)).toBe('/lists/1')
  await expect(question(page)).toHaveCount(0)
  await page.goBack()
  await expect.poll(() => path(page)).toBe('/collections')
})
