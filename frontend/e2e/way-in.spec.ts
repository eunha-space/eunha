import { expect, test, type Page } from '@playwright/test'

// On a phone a visitor's Create account sits beside the server's name, and is
// its icon alone where its words would crowd the name.
async function arrive(page: Page, title: string, width: number) {
  await page.setViewportSize({ width, height: 800 })
  await page.route('**/api/v1/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({
    json: {
      domain: 'community.example',
      title,
      icon: [],
      registrations: { enabled: true, approval_required: false },
      configuration: { timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
    },
  }))
  await page.goto('/')
}

const button = (page: Page) => page.locator('.mobile-header').getByRole('button', { name: 'Create account' })
const name = (page: Page, title: string) => page.locator('.mobile-header').getByText(title, { exact: true })

async function expectCentred(page: Page, title: string, width: number) {
  const box = (await name(page, title).boundingBox())!
  expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThan(2)
}

test('a short name leaves Create account its words', async ({ page }) => {
  await arrive(page, 'Moss', 390)
  await expect(name(page, 'Moss')).toBeVisible()
  await expect(button(page)).not.toHaveAttribute('data-compact')
  await expectCentred(page, 'Moss', 390)
})

test('a longer name leaves it its icon, until the screen is wide enough', async ({ page }) => {
  const title = 'Gardeners of Seoul'
  await arrive(page, title, 390)
  await expect(name(page, title)).toBeVisible()
  await expect(button(page)).toHaveAttribute('data-compact')
  expect((await button(page).boundingBox())!.width).toBe(32)
  await expectCentred(page, title, 390)
  expect(await name(page, title).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)

  await page.setViewportSize({ width: 700, height: 800 })
  await expect(button(page)).not.toHaveAttribute('data-compact')
  await page.setViewportSize({ width: 390, height: 800 })
  await expect(button(page)).toHaveAttribute('data-compact')
})

test('a name too long for the bar is cut short, and nothing spills', async ({ page }) => {
  await arrive(page, 'The Extraordinarily Long Name of a Small Community', 320)
  await expect(button(page)).toHaveAttribute('data-compact')
  await expect(button(page)).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})
