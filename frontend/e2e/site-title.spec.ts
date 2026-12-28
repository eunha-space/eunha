import { expect, test } from '@playwright/test'

// The server writes a profile's own name first in `<title>`, and names the
// site in `application-name`. The rail must take the site's name from the
// latter while `/api/v2/instance` is still out, not show the profile's.
test('the rail names the server, not the profile, before the instance loads', async ({ page }) => {
  await page.route(/\/@alice$/, async route => {
    const response = await route.fetch()
    const html = (await response.text())
      .replace('<title>Eunha</title>', '<title>Alice (@alice@example.invalid) - Example</title>')
      .replace('</head>', '<meta name="application-name" content="Example" /></head>')
    await route.fulfill({ response, body: html })
  })
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/v2/instance', async r => {
    await held
    await r.fulfill({ json: { title: 'Example', domain: 'example.invalid', registrations: { enabled: false } } })
  })
  await page.route('**/api/v1/accounts/lookup**', r => r.fulfill({ status: 404, json: { error: 'Record not found' } }))

  await page.goto('/@alice')
  const rail = page.locator('aside')
  await expect(rail.getByText('Example', { exact: true })).toBeVisible()
  await expect(rail.getByText(/Alice/)).toHaveCount(0)
  release()
  await expect(rail.getByText('Example', { exact: true })).toBeVisible()
})

// A member joined a site with a name, not "this server" (`sites-not-servers`).
test.describe('in Korean', () => {
  test.use({ locale: 'ko-KR' })

  test('the site’s own feed goes by its name', async ({ page }) => {
    await page.route(/\/local$/, async route => {
      const response = await route.fetch()
      const html = (await response.text())
        .replace('</head>', '<meta name="application-name" content="나루 소셜" /></head>')
      await route.fulfill({ response, body: html })
    })
    await page.route('**/api/**', r => r.fulfill({ json: [] }))
    await page.route('**/api/v2/instance', r => r.fulfill({ json: {
      title: '나루 소셜', domain: 'example.invalid', registrations: { enabled: false },
      configuration: { timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
    } }))
    await page.goto('/local')
    const tabs = page.getByRole('navigation', { name: '타임라인' })
    await expect(tabs.getByRole('link')).toHaveText(['나루 소셜', '바깥 소식'])
  })
})
