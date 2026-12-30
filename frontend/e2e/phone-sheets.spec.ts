import { expect, test, type Locator, type Page } from '@playwright/test'
import { openPage } from './every-page.ts'

// On a phone a menu comes up from the foot of the screen as a sheet, and a
// finger pulls it down again.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

/** A finger down on `on` and moved by `dy`, in steps a finger would take. */
async function pull(page: Page, on: Locator, dy: number) {
  const box = (await on.boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + Math.min(10, box.height / 2)]
  const cdp = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at === undefined ? [] : [{ x, y: at }] })
  await send('touchStart', y)
  for (let step = 1; step <= 10; step++) {
    await send('touchMove', y + (dy * step) / 10)
    await page.waitForTimeout(20)
  }
  // Resting, it lets go at no speed.
  await page.waitForTimeout(150)
  await send('touchEnd')
}

const more = (page: Page) => page.locator('[data-post]').first().getByRole('button', { name: 'More', exact: true })

test('a post’s menu is pulled down to close, and a short pull leaves it', async ({ page }) => {
  await openPage(page, '/', { locale: 'en', app: false })
  const menu = page.getByRole('menu')
  await more(page).click()
  await expect(menu.getByRole('menuitem').first()).toBeInViewport({ ratio: 1 })
  await expect(menu.getByRole('menuitem').last()).toBeInViewport({ ratio: 1 })
  await page.waitForTimeout(300)
  await pull(page, menu, 40)
  await page.waitForTimeout(300)
  await expect(menu).toBeVisible()
  await pull(page, menu, 300)
  await expect(menu).toHaveCount(0)
  // Nothing under the finger was pressed.
  expect(await page.evaluate(() => location.pathname)).toBe('/')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a tap beside a menu closes it, and opens nothing under it', async ({ page }) => {
  await openPage(page, '/', { locale: 'en', app: false })
  await more(page).click()
  await expect(page.getByRole('menu')).toBeVisible()
  await page.waitForTimeout(300)
  await page.touchscreen.tap(180, 180)
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => location.pathname)).toBe('/')
})

test('a choice is made from a sheet', async ({ page }) => {
  await openPage(page, '/settings/preferences/notifications', { locale: 'en', app: false })
  const box = page.getByRole('combobox', { name: 'New accounts' })
  await box.click()
  const options = page.getByRole('option')
  await expect(options.last()).toBeInViewport({ ratio: 1 })
  const saved = page.waitForRequest((request) => request.url().includes('/notifications/policy') && request.method() !== 'GET')
  await options.last().click()
  await saved
  await expect(page.getByRole('listbox')).toHaveCount(0)
  // Nothing of it is left over the page.
  await expect(page.locator('.phone-sheet-shade').filter({ visible: true })).toHaveCount(0)
})

// So does a window, or a question.
test('a small window is a sheet, and a pull down closes it', async ({ page }) => {
  await openPage(page, '/lists', { locale: 'en', app: false })
  await page.getByRole('button', { name: 'New list' }).click()
  const window = page.getByRole('dialog', { name: 'New list' })
  await expect(window.getByRole('button', { name: 'Create list' })).toBeInViewport({ ratio: 1 })
  await expect(window.getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 })
  // Written in it, its text is the finger's; its title still pulls.
  await window.getByRole('textbox').fill('Friends')
  await page.waitForTimeout(300)
  await pull(page, window.getByRole('heading'), 200)
  await expect(window).toHaveCount(0)
  expect(await page.evaluate(() => location.pathname)).toBe('/lists')
})

test('a long window scrolls before a finger pulls it down', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 520 })
  await openPage(page, '/@bob', { locale: 'en', app: false })
  await more(page).click()
  await page.getByRole('menuitem', { name: 'Report post' }).click()
  const window = page.getByRole('dialog')
  const cancel = window.getByRole('button', { name: 'Cancel' })
  await expect(window).toBeVisible()
  await cancel.scrollIntoViewIfNeeded()
  await page.waitForTimeout(400)
  await pull(page, cancel, -200)
  await pull(page, cancel, 60)
  await expect(window).toBeVisible()
})

test('a question pulled down is answered no', async ({ page }) => {
  await openPage(page, '/@bob', { locale: 'en', app: false })
  await more(page).click()
  await page.getByRole('menuitem', { name: /^Block/ }).first().click()
  const question = page.getByRole('alertdialog')
  await expect(question.getByRole('button', { name: 'Cancel' })).toBeInViewport({ ratio: 1 })
  await page.waitForTimeout(400)
  await pull(page, question, 250)
  await expect(question).toHaveCount(0)
})
