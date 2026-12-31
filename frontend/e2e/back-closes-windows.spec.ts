import { expect, test, type Page } from '@playwright/test'
import { openPage } from './every-page.ts'
import { isStill } from './still-page.ts'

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
  await isStill(page)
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

test('the parts of the profile editor go back to it, with what was written in them', async ({ page }) => {
  await openFromHome(page, '/@alice')
  await page.getByRole('button', { name: 'Edit profile' }).click()
  const editor = page.getByRole('dialog')
  const name = editor.getByRole('textbox', { name: 'Display name' })
  await expect(name).toBeVisible()
  await editor.getByRole('button', { name: /^Links and details/ }).click()
  await expect(name).toHaveCount(0)
  await editor.getByRole('button', { name: 'Add field' }).click()
  await editor.getByPlaceholder('Label').fill('Home')
  await page.goBack()
  await expect(name).toBeVisible()
  await editor.getByRole('button', { name: /^Links and details/ }).click()
  await expect(editor.getByPlaceholder('Label')).toHaveValue('Home')
  await editor.getByRole('button', { name: 'Back', exact: true }).click()
  await editor.getByRole('button', { name: /^Featured hashtags/ }).click()
  await expect(editor.getByPlaceholder('Add a hashtag')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(name).toBeVisible()
  // The link is a change, so leaving asks.
  await page.waitForTimeout(300)
  await page.goBack()
  await expect(page.getByRole('alertdialog')).toBeVisible()
  expect(await path(page)).toBe('/@alice')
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

test('an app’s tab or button to write does not throw away a profile being changed', async ({ page }) => {
  await page.addInitScript(() => {
    const told: unknown[] = []
    // openPage sets the host after this, whole.
    let host = {}
    Object.defineProperty(window, 'eunhaHost', {
      get: () => host,
      set: (given: object) => { host = { ...given, onState: (state: unknown) => told.push(state) } },
    })
    Object.assign(window, { told })
  })
  await openPage(page, '/', { locale: 'en', app: true })
  await open(page, '/@alice')
  await expect.poll(() => path(page)).toBe('/@alice')
  await page.getByRole('button', { name: 'Edit profile' }).click()
  const window = page.getByRole('dialog')
  const question = page.getByRole('alertdialog')
  await expect(window).toBeVisible()
  // It has the screen to itself, so the app's bar goes.
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as { told: unknown[] }).told.at(-1))).toMatchObject({ overlay: true, goesBack: true })
  await window.getByRole('textbox').first().fill('Somebody else')
  for (const press of [
    () => open(page, '/notifications'),
    () => page.evaluate(() => window.dispatchEvent(new CustomEvent('eunha:compose', { cancelable: true }))),
  ]) {
    await press()
    await expect(question).toBeVisible()
    await page.waitForTimeout(200)
    expect(await path(page)).toBe('/@alice')
    await expect(page.locator('.compose-panel')).toHaveCount(0)
    await question.getByRole('button', { name: 'Keep editing' }).click()
    await expect(question).toHaveCount(0)
    await expect(window.getByRole('textbox').first()).toHaveValue('Somebody else')
  }
  // An app marks the tab pressed at once: it is told which one the page is in.
  const paths = await page.evaluate(() => (globalThis as unknown as { told: { path: string }[] }).told.map((state) => state.path))
  expect(paths.slice(paths.indexOf('/@alice') + 1)).toContain('/')
  expect(paths.at(-1)).toBe('/@alice')
  // Kept, the tab pressed is forgotten, and let go it is gone to.
  await page.waitForTimeout(300)
  expect(await path(page)).toBe('/@alice')
  await open(page, '/notifications')
  await question.getByRole('button', { name: 'Discard' }).click()
  await expect.poll(() => path(page)).toBe('/notifications')
  await expect(window).toHaveCount(0)
})

test('Back closes a menu, and what it opened, before it leaves the page', async ({ page }) => {
  await openFromHome(page, '/@bob')
  const menu = page.getByRole('menu')
  const more = page.locator('[data-post]').first().getByRole('button', { name: 'More', exact: true })
  await more.click()
  await expect(menu).toBeVisible()
  await page.goBack()
  await expect(menu).toHaveCount(0)
  expect(await path(page)).toBe('/@bob')

  // One closed any other way leaves nothing to go back over.
  await more.click()
  await expect(menu.getByRole('menuitem').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await more.click()
  await page.getByRole('menuitem', { name: 'Report post' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.waitForTimeout(300)
  await page.goBack()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.waitForTimeout(300)
  expect(await path(page)).toBe('/@bob')
  await page.goBack()
  await expect.poll(() => path(page)).toBe('/')
})

test('Back closes a select', async ({ page }) => {
  await openFromHome(page, '/settings/preferences/notifications')
  await page.getByRole('combobox', { name: 'New accounts' }).click()
  await expect(page.getByRole('listbox')).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('listbox')).toHaveCount(0)
  expect(await path(page)).toBe('/settings/preferences/notifications')
  await page.goBack()
  await expect.poll(() => path(page)).toBe('/')
})

test.describe('on an iPhone', () => {
  test.use({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' })

  test('the page under a window is where it was as that closes', async ({ page }) => {
    await openPage(page, '/@alice', { locale: 'en', app: false })
    await page.getByRole('button', { name: 'Edit profile' }).click()
    const window = page.getByRole('dialog')
    await expect(window.getByRole('textbox').first()).toBeVisible()
    const was = await page.evaluate(() => scrollY)
    // As the keyboard has it.
    await page.evaluate((to) => scrollTo(0, to), was + 40)
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(was)
    await page.keyboard.press('Escape')
    await expect(window).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(was)
  })
})
