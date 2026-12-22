import { expect, test, type Page } from '@playwright/test'

// A visitor's `/`: the page the server names in `landing-page`, which is
// `landing_page` or what stands in for it (`landing-page-local-by-default`).
async function arrive(page: Page, landing: string, posts: unknown[] = [], path = '/') {
  await page.route((url) => url.pathname === path, async (r) => {
    const response = await r.fetch()
    const body = (await response.text()).replace('</head>', `<meta name="landing-page" content="${landing}" /></head>`)
    await r.fulfill({ response, body })
  })
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: posts }))
  await page.route('**/api/v1/trends/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({
    json: {
      domain: 'community.example',
      title: 'Community',
      description: 'A place for gardeners.',
      icon: [],
      registrations: { enabled: true, approval_required: true },
      contact: { account },
      configuration: {
        translation: { enabled: false },
        timelines_access: { live_feeds: { local: 'public', remote: 'public' } },
      },
    },
  }))
  await page.goto(path)
}

const account = {
  id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', avatar: '', avatar_static: '',
  header: '', header_static: '', url: 'https://community.example/@alice', emojis: [], fields: [], roles: [],
}
const post = {
  id: '10', uri: 'https://community.example/10', url: 'https://community.example/@alice/10', account,
  content: '<p>First tomatoes!</p>', created_at: '2026-01-01T00:00:00.000Z', visibility: 'public',
  media_attachments: [], mentions: [], tags: [], emojis: [], spoiler_text: '', sensitive: false,
  replies_count: 0, reblogs_count: 0, favourites_count: 0, reblog: null, poll: null, card: null,
}

const intro = (page: Page) => page.getByRole('region', { name: 'Community' })

test('an empty front page introduces the server', async ({ page }) => {
  await arrive(page, 'local_feed')
  await expect(intro(page).getByText('A place for gardeners.')).toBeVisible()
  await expect(intro(page).getByText('Open, each account reviewed')).toBeVisible()
  await expect(intro(page).getByRole('link', { name: /Run by/ })).toBeVisible()
  await expect(page.getByText('Nothing here yet.')).toHaveCount(0)
  await intro(page).getByRole('link', { name: 'More about this server' }).click()
  await expect(page).toHaveURL(/\/about$/)
})

test('a front page with posts shows them alone', async ({ page }) => {
  await arrive(page, 'local_feed', [post])
  await expect(page.getByText('First tomatoes!')).toBeVisible()
  await expect(intro(page)).toHaveCount(0)
})

test('the overview introduces the server above its posts', async ({ page }) => {
  await arrive(page, 'overview', [post])
  await expect(intro(page)).toBeVisible()
  await expect(page.getByText('First tomatoes!')).toBeVisible()
  await expect(page).toHaveURL(/\/$/)
})

test('the overview introduces the server once while there are no posts', async ({ page }) => {
  await arrive(page, 'overview')
  await expect(intro(page)).toHaveCount(1)
  await expect(page.getByText('Nothing here yet.')).toHaveCount(0)
})

for (const [landing, url] of [['about', /\/about$/], ['trends', /\/explore\/posts$/]] as const) {
  test(`${landing} as the landing page leads there`, async ({ page }) => {
    await arrive(page, landing)
    await expect(page).toHaveURL(url)
  })
}

// `/` is not the local timeline then, so the tab must not lead to it.
test('with another landing page the local tab keeps its own path', async ({ page }) => {
  await arrive(page, 'about', [post], '/public')
  const tabs = page.getByRole('navigation', { name: 'Timelines' })
  await tabs.getByRole('link', { name: 'This server' }).click()
  await expect(page).toHaveURL(/\/local$/)
  await expect(page.getByText('First tomatoes!')).toBeVisible()
})
