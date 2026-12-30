import { expect, test, type Page } from '@playwright/test'
import { openPage } from './every-page.ts'

// A phone's inner pages, and what a finger does in Messages.
test.skip(({ browserName }) => browserName !== 'chromium', 'touches are sent through Chromium’s DevTools')
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

const topBar = (page: Page) => page.locator('.mobile-header')
const back = (page: Page) => page.getByRole('button', { name: 'Back' })

for (const path of ['/@bob', '/@bob/500', '/@bob/followers', '/tags/trains', '/lists', '/lists/1', '/filters', '/follow-requests', '/followed_tags', '/scheduled', '/collections/1',
  '/collections', '/notifications/requests', '/settings', '/settings/account', '/settings/preferences/appearance', '/settings/applications/new',
  '/blocked', '/domain_blocks', '/disputes/strikes', '/bookmarks', '/favourites']) {
  test(`${path} has its own header alone, with the way back`, async ({ page }) => {
    await openPage(page, path, { locale: 'en', app: false })
    await expect(back(page)).toBeInViewport({ ratio: 1 })
    await expect(topBar(page)).toBeHidden()
    // Long enough to scroll, whatever is on it.
    await page.locator('.page-header-inner').evaluate((header) => { header.parentElement!.style.minHeight = '3000px' })
    await page.evaluate(() => window.scrollTo(0, 900))
    await expect(back(page)).toBeInViewport({ ratio: 1 })
  })
}

for (const path of ['/', '/notifications', '/messages', '/@alice']) {
  test(`${path}, a tab, keeps the top bar`, async ({ page }) => {
    await openPage(page, path, { locale: 'en', app: false })
    await expect(topBar(page).getByRole('button', { name: 'Open menu' })).toBeInViewport({ ratio: 1 })
  })
}

test('the tabs of Saved stay under its header', async ({ page }) => {
  await openPage(page, '/bookmarks', { locale: 'en', app: false })
  await expect(page.locator('[data-post]').first()).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, 900))
  await expect(back(page)).toBeInViewport({ ratio: 1 })
  const likes = page.getByRole('link', { name: 'Likes', exact: true })
  await expect(likes).toBeInViewport({ ratio: 1 })
  // Not covered by the header: it can be pressed.
  await likes.click()
  await expect(page).toHaveURL(/\/favourites$/)
})

test('a chat is under Messages, whoever wrote last in it', async ({ page }) => {
  await openPage(page, '/messages/@bob', { locale: 'en', app: false })
  await expect(page).toHaveURL(/\/@alice\/114$/)
  await expect(page.locator('.tab-bar [aria-current="page"]')).toHaveText(/Messages/)
})

/** A finger held at (x, y) until it is taken for a hold, and lifted. Not after
 *  a fixed time, which a page still busy may not have counted yet. */
async function hold(page: Page, x: number, y: number) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await expect(page.locator('html')).toHaveAttribute('data-held')
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}

test('a finger held on a message has what can be done to it', async ({ page }) => {
  await openPage(page, '/messages/@bob', { locale: 'en', app: false })
  // Not the last, which a reply is to anyway, nor one so far up that another
  // font's taller lines put it under the header.
  const message = page.locator('[data-bubble]').nth(-2)
  const box = (await message.boundingBox())!
  await hold(page, box.x + 40, box.y + 30)
  const menu = page.getByRole('dialog', { name: 'React' })
  await expect(menu.getByRole('button', { name: '👍' })).toBeVisible()
  await expect(menu.getByRole('button', { name: 'Copy' })).toBeVisible()
  await menu.getByRole('button', { name: 'Reply' }).click()
  await expect(menu).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'cancel' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Write a message' })).toBeFocused()
})

for (const app of [false, true]) {
  test(`a finger held on a chat brings out its Delete button${app ? ' in an app' : ''}`, async ({ page }) => {
    await openPage(page, '/messages', { locale: 'en', app })
    const row = page.locator('[data-chat]').nth(1)
    const box = (await row.boundingBox())!
    const y = box.y + box.height / 2
    await hold(page, 150, y)
    await expect(row).toHaveAttribute('data-aside')

    // A tap on it puts it back, without opening the chat.
    await page.waitForTimeout(300)
    await page.touchscreen.tap(120, y)
    await expect(row).not.toHaveAttribute('data-aside')
    await expect(page).toHaveURL(/\/messages$/)

    await hold(page, 150, y)
    await expect(row).toHaveAttribute('data-aside')
    await page.waitForTimeout(300)
    await row.getByRole('button', { name: /^Delete conversation with/ }).tap()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).tap()
    await expect(page.locator('[data-chat]')).toHaveCount(2)
  })
}
