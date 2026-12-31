import { expect, type Page } from '@playwright/test'

/**
 * Waits until the page at the address on show is the one drawn, and nothing
 * moves in or out any more. The address changes first, on a busy machine well
 * before: what is clicked, typed or measured in between is the page before's.
 */
export const isStill = (page: Page) =>
  expect.poll(() => page.evaluate(() => {
    const { drawn, pageChange } = document.documentElement.dataset
    return pageChange === undefined && drawn === (history.state?.key ?? 'default')
  }), { message: 'the page is drawn, and still' }).toBe(true)
