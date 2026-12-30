import { expect, test } from '@playwright/test'
import { openPage } from './every-page.ts'

// The installed app's status bar takes the page's `theme-color`
// (lib/system-bars.ts): one tag, on the colour the page is drawn on, which
// follows the theme the reader picked rather than the system's.
const themeColor = (page: import('@playwright/test').Page) =>
  page.locator('meta[name="theme-color"]')

test('the theme colour is the page’s ground, in either theme', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('eunha-theme', 'dark'))
  await page.goto('/about')
  await expect(themeColor(page)).toHaveCount(1)
  // `--brand-navy`.
  await expect(themeColor(page)).toHaveAttribute('content', '#00102a')
  await expect(themeColor(page)).not.toHaveAttribute('media', /.*/)

  // Switched in the app, while the system stays as it was.
  await page.evaluate(() => {
    document.documentElement.classList.remove('dark')
    document.documentElement.classList.add('light')
  })
  // `--brand-cream`.
  await expect(themeColor(page)).toHaveAttribute('content', '#f8f4eb')
})

test('the theme colour follows a ground the site chose', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('eunha-theme', 'light'))
  await page.goto('/about')
  await expect(themeColor(page)).toHaveAttribute('content', '#f8f4eb')
  await page.evaluate(() => {
    const style = document.createElement('style')
    style.textContent = ':root:not(.dark){--background:#123456}'
    document.head.append(style)
  })
  await expect(themeColor(page)).toHaveAttribute('content', '#123456')
})

test('the theme colour dims with the page under a menu, and comes back', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openPage(page, '/', { locale: 'en', app: false })
  const bar = () => themeColor(page).getAttribute('content')
  const ground = await bar()
  await page.locator('[data-post]').first().getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByRole('menu')).toBeVisible()
  await expect.poll(bar).not.toBe(ground)
  await page.keyboard.press('Escape')
  await expect.poll(bar).toBe(ground)
})
