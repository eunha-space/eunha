import { expect, type Page } from '@playwright/test'

import { finger } from './row-finger.ts'

/** The names on the page's row of tabs drawn more as the current one's than
 *  not, whatever tab the page is at. */
export const litNames = (page: Page) =>
  page.locator('[data-slot="timeline-label"]').evaluateAll((tabs) =>
    tabs.filter((tab) => {
      const [on, off] = ['tab-on', 'tab-off'].map((slot) =>
        Number(getComputedStyle(tab.querySelector(`[data-slot="${slot}"]`)!).opacity))
      return on > off
    }).map((tab) => tab.textContent))

/** Takes the row on iPhone and iPad most of the way from its first tab to the
 *  next, holds it there, and looks that the names have gone along before the
 *  page has; then puts it back. */
export async function namesGoWithTheRow(page: Page, first: string, next: string) {
  const row = page.locator('.timeline-scroller')
  const to = (part: number) =>
    row.evaluate((el, part) => {
      el.style.scrollSnapType = 'none'
      el.scrollLeft = el.clientWidth * part
    }, part)
  const address = page.url()
  await expect.poll(() => litNames(page)).toEqual([first])
  await finger(page, 'touchstart')
  await to(0.2)
  await expect(page.locator('.timeline-peek')).toHaveCount(1)
  expect(await litNames(page)).toEqual([first])
  await to(0.8)
  await expect.poll(() => litNames(page)).toEqual([next])
  expect(page.url()).toBe(address)
  await to(0)
  await finger(page, 'touchend')
  await expect(page.locator('.timeline-peek')).toHaveCount(0)
  await expect.poll(() => litNames(page)).toEqual([first])
  await row.evaluate((el) => { el.style.scrollSnapType = '' })
}
