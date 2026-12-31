import { expect, test, type Page } from '@playwright/test'
import { openPage } from './every-page.ts'

// As a phone's keyboard goes, an iPhone shows the page below where the window
// ended until it is laid out anew, and what is fixed over the page is cut off
// there. A part of the page itself, in the window's colour, is there instead
// (`useSeen`). No browser here has a keyboard: the window is made as short as
// one would leave it, as in an app whose web view ends at it.
const size = { width: 390, height: 844 }
const short = { width: 390, height: 440 }
test.use({ viewport: size, hasTouch: true })

/** Whether the page is covered from the window's foot down to the screen's. */
const covered = (page: Page, whole: number) => page.evaluate((whole) => {
  const foot = document.querySelector('.page-foot')
  if (!foot) return 'nothing there'
  const { top, bottom } = foot.getBoundingClientRect()
  const [, alpha = '1'] = /\/ ([\d.]+)\)|^transparent$/.exec(getComputedStyle(foot).backgroundColor) ?? []
  if (Number(alpha) < 1 || getComputedStyle(foot).backgroundColor === 'rgba(0, 0, 0, 0)') return 'see-through'
  // Give or take what is rounded.
  return top <= window.innerHeight + 2 && bottom >= whole - 2 ? 'covered' : `from ${top} to ${bottom}`
}, whole)

for (const [name, path, over, open] of [
  ['the composer', '/', '.compose-panel', (page: Page) => page.getByRole('button', { name: 'New post' }).filter({ visible: true }).click()],
  ['the profile editor', '/@alice', '[role=dialog]', (page: Page) => page.getByRole('button', { name: 'Edit profile' }).click()],
  ['a sheet', '/lists', '[role=dialog]', (page: Page) => page.getByRole('button', { name: 'New list' }).click()],
] as const) {
  test(`${name} covers the page below it as a keyboard goes`, async ({ page }) => {
    await openPage(page, path, { locale: 'en', app: false })
    await open(page)
    const window = page.locator(over)
    await expect(window.getByRole('textbox').first()).toBeVisible()
    await page.setViewportSize(short)
    await expect.poll(() => covered(page, size.height)).toBe('covered')
    await page.setViewportSize(size)
    await expect(window.getByRole('textbox').first()).toBeInViewport()
    // It makes the page no longer than it was, and goes with the window.
    await page.keyboard.press('Escape')
    await expect(window).toHaveCount(0)
    await expect(page.locator('.page-foot')).toHaveCount(0)
  })
}

test('the profile editor opens before the server has answered, and keeps what is typed meanwhile', async ({ page }) => {
  await openPage(page, '/@alice', { locale: 'en', app: false })
  let answer = () => {}
  const asked = new Promise<void>((resolve) => { answer = resolve })
  await page.route('**/api/v1/accounts/verify_credentials**', async (route) => {
    await asked
    await route.fulfill({ json: {
      id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', note: '', avatar: '', emojis: [], fields: [],
      source: { privacy: 'public', note: 'Written on another phone', fields: [] },
    } })
  })
  await page.getByRole('button', { name: 'Edit profile' }).click()
  const editor = page.getByRole('dialog')
  const name = editor.getByRole('textbox', { name: 'Display name' })
  await name.fill('Somebody else')
  answer()
  await expect(editor.getByRole('textbox', { name: 'Bio' })).toHaveValue('Written on another phone')
  await expect(name).toHaveValue('Somebody else')
})

test('a question over a window dims it', async ({ page }) => {
  await openPage(page, '/@alice', { locale: 'en', app: false })
  await page.getByRole('button', { name: 'Edit profile' }).click()
  await page.getByRole('dialog').getByRole('textbox').first().fill('Somebody else')
  await page.goBack()
  await expect(page.getByRole('alertdialog')).toBeVisible()
  await expect(page.locator("[data-slot='alert-dialog-overlay']")).toBeVisible()
})

test('a sheet comes all the way up, and one closed as it opens stays closed', async ({ page }) => {
  await openPage(page, '/', { locale: 'en', app: false })
  const more = page.locator('[data-post]').first().getByRole('button', { name: 'More', exact: true })
  await more.click()
  await expect(page.getByRole('menuitem').last()).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await more.click()
  // On its way in: before that there is nothing yet to close.
  await expect(page.getByRole('menu')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
})

test.describe('on an iPhone', () => {
  test.use({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' })

  /** Opens the sheet and taps its field; says how far down the field is as it gets the focus. */
  async function tapField(page: Page) {
    await openPage(page, '/lists', { locale: 'en', app: false })
    await page.getByRole('button', { name: 'New list' }).tap()
    const sheet = page.getByRole('dialog')
    const field = sheet.getByRole('textbox')
    await expect(sheet.getByRole('button').last()).toBeInViewport({ ratio: 1 })
    const bottom = field.evaluate((el) => {
      el.blur()
      return new Promise<number>((resolve) => {
        el.addEventListener('focus', () => resolve(el.getBoundingClientRect().bottom), { once: true })
      })
    })
    await expect(field).not.toBeFocused()
    await field.tap()
    return { sheet, field, bottom: await bottom }
  }

  test('a sheet is out of the way of a keyboard before it comes, and back down after it', async ({ page }) => {
    const { sheet, field, bottom } = await tapField(page)
    expect(bottom).toBeLessThan(short.height)
    await page.setViewportSize(short)
    await expect(field).toBeFocused()
    await expect(field).toBeInViewport({ ratio: 1 })
    await page.setViewportSize(size)
    await expect(sheet).not.toHaveAttribute('data-in-page')
    await expect(sheet.getByRole('button').last()).toBeInViewport({ ratio: 1 })
  })

  test('a sheet goes back down when no keyboard comes, and can be typed in', async ({ page }) => {
    const { sheet, field } = await tapField(page)
    await expect(sheet).not.toHaveAttribute('data-in-page')
    await expect(field).toBeFocused()
    await page.keyboard.type('Friends')
    await expect(field).toHaveValue('Friends')
    await expect(sheet.getByRole('button').last()).toBeInViewport({ ratio: 1 })
  })
})
