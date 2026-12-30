import { test } from '@playwright/test'
import { openPage } from './every-page.ts'
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
test('look', async ({ page }) => {
  await openPage(page, '/', { locale: 'en', app: false })
  await page.locator('[data-post]').first().getByRole('button', { name: 'More', exact: true }).click(); await page.waitForTimeout(500)
  await page.screenshot({ path: '/private/tmp/claude-503/s/559309369941/scratchpad/look/s1.png' })
  await page.keyboard.press('Escape'); await page.waitForTimeout(400)
  await page.locator('[data-post]').first().getByRole('button', { name: /boost|repost/i }).first().click(); await page.waitForTimeout(500)
  await page.screenshot({ path: '/private/tmp/claude-503/s/559309369941/scratchpad/look/s2.png' })
  await openPage(page, '/settings/preferences/notifications', { locale: 'en', app: false })
  await page.getByRole('combobox', { name: 'New accounts' }).click(); await page.waitForTimeout(500)
  await page.screenshot({ path: '/private/tmp/claude-503/s/559309369941/scratchpad/look/s3.png' })
})
