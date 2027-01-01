import { expect, test, type Page } from '@playwright/test'

// A visitor's `/`: the page the server names in `landing-page`, which is
// `landing_page` or what stands in for it (`landing-page-local-by-default`).
async function arrive(page: Page, landing: string, posts: unknown[] = [], path = '/', head = '', instance = {}) {
  await page.route((url) => url.pathname === path, async (r) => {
    const response = await r.fetch()
    const body = (await response.text()).replace('</head>', `<meta name="landing-page" content="${landing}" />${head}</head>`)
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
      ...instance,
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

// Whichever way a visitor comes to a server with no posts, it says the same.
for (const path of ['/', '/local', '/about']) {
  test(`${path} of a server without posts is what About says`, async ({ page }) => {
    await arrive(page, 'local_feed', [], path, '', { usage: { users: { active_month: 4 } } })
    const main = page.locator('.page-frame')
    await expect(main.getByRole('heading', { name: 'Community' })).toBeVisible()
    await expect(main.getByText('A place for gardeners.')).toBeVisible()
    await expect(main.getByText('Open, each account reviewed')).toBeVisible()
    await expect(main.getByText('4 people in the last month')).toBeVisible()
    await expect(main.getByRole('link', { name: /Run by/ })).toBeVisible()
    await expect(main.getByRole('link', { name: 'Privacy policy' })).toBeVisible()
    await expect(page.getByText('Nothing here yet.')).toHaveCount(0)
  })
}

// The two rows would lead to the same thing.
for (const path of ['/', '/local', '/about']) {
  test(`the sidebar at ${path} of a server without posts has About alone`, async ({ page }) => {
    await arrive(page, 'local_feed', [], path, '<meta name="local-feed-has-posts" content="false" />')
    const rail = page.locator('.rail-nav')
    await expect(rail.getByRole('link', { name: 'About' })).toHaveAttribute('aria-current', 'page')
    await expect(rail.locator('a[href="/local"]')).toHaveCount(0)
  })
}

for (const path of ['/', '/local']) {
  test(`${path} of a server without posts is headed About`, async ({ page }) => {
    await arrive(page, 'local_feed', [], path, '<meta name="local-feed-has-posts" content="false" />')
    const main = page.locator('.page-frame')
    await expect(main.getByRole('heading', { name: 'About', level: 1 })).toBeVisible()
    await expect(main.getByRole('heading', { name: 'Community' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Timelines' })).toHaveCount(0)
  })
}

test('Elsewhere has no tab for the timeline of a server without posts', async ({ page }) => {
  await arrive(page, 'local_feed', [], '/public', '<meta name="local-feed-has-posts" content="false" />')
  const tabs = page.getByRole('navigation', { name: 'Timelines' })
  await expect(tabs.getByRole('link')).toHaveText(['Elsewhere'])
})

test('the sidebar of a server with posts has its timeline and About', async ({ page }) => {
  await arrive(page, 'local_feed', [post], '/', '<meta name="local-feed-has-posts" content="true" />')
  const rail = page.locator('.rail-nav')
  await expect(rail.locator('a[href="/local"]')).toHaveAttribute('aria-current', 'page')
  await expect(rail.getByRole('link', { name: 'About' })).not.toHaveAttribute('aria-current')
})

for (const path of ['/', '/local']) test(`${path} with posts says what the server is over them`, async ({ page }) => {
  await arrive(page, 'local_feed', [post], path)
  await expect(page.getByText('First tomatoes!')).toBeVisible()
  await expect(intro(page).getByText('A place for gardeners.')).toBeVisible()
  // The short of it: who runs it and who may join are on About.
  await expect(intro(page).getByText('Open, each account reviewed')).toHaveCount(0)
  await expect(
    page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name: 'localhost' }),
  ).toHaveAttribute('aria-current', 'page')
  await intro(page).getByRole('link', { name: 'More about localhost' }).click()
  await expect(page).toHaveURL(/\/about$/)
})

test('a front page has nothing over its posts without a description', async ({ page }) => {
  await arrive(page, 'local_feed', [post], '/', '', { description: '' })
  await expect(page.getByText('First tomatoes!')).toBeVisible()
  await expect(intro(page)).toHaveCount(0)
})

// The sign-up form is the server's, which these tests do not run.
test('signing up from a post comes back to it', async ({ page }) => {
  await page.route('**/api/v1/statuses/10', (r) => r.fulfill({ json: post }))
  await page.route('**/api/v1/statuses/10/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.route('**/auth/signup', (r) => r.fulfill({ contentType: 'text/html', body: '<h1>The form</h1>' }))
  await page.route('**/api/v1/accounts/verify_credentials', (r) => r.fulfill({ json: { ...account, source: { note: '' } } }))
  await page.route('**/api/v1/accounts/update_credentials', (r) => r.fulfill({ json: account }))
  await arrive(page, 'local_feed', [post], '/@alice/10')
  await page.getByRole('button', { name: 'Reply' }).first().click()
  await page.getByTestId('interaction-dialog').getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'The form' })).toBeVisible()

  await page.evaluate(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.goto('/start/profile')
  await page.getByRole('button', { name: 'Finish' }).click()
  await expect(page).toHaveURL(/\/@alice\/10$/)

  // Once: the next time through leads home.
  await page.goto('/start/profile')
  await page.getByRole('button', { name: 'Finish' }).click()
  await expect(page).toHaveURL(/\/$/)
})

test('the overview is a cover page with the ways in, and no posts', async ({ page }) => {
  await arrive(page, 'overview', [post], '/', '', {
    icon: [{ src: '/icons/android-chrome-192x192.png' }],
    thumbnail: { url: '/images/preview.png', description: 'Our garden', versions: {} },
  })
  await expect(page.getByRole('heading', { name: 'Community' })).toBeVisible()
  await expect(page.getByText('A place for gardeners.')).toBeVisible()
  await expect(page.getByRole('img', { name: 'Our garden' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Create account' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Theme' })).toBeVisible()
  await expect(page.getByText('First tomatoes!')).toHaveCount(0)
  await expect(page.locator('aside')).toHaveCount(0)
  // `/` is the cover, so the feed's tab has its own path.
  await page.getByRole('link', { name: 'Recent posts' }).click()
  await expect(page).toHaveURL(/\/local$/)
  await expect(page.getByText('First tomatoes!')).toBeVisible()
  await expect(
    page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name: 'localhost' }),
  ).toHaveAttribute('aria-current', 'page')
})

test('the overview of a private server offers neither posts nor an account', async ({ page }) => {
  await arrive(page, 'overview', [], '/', '<meta name="local-feed-for-visitors" content="false" />', {
    registrations: { enabled: false },
  })
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Create account' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'About' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Recent posts' })).toHaveCount(0)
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
  await tabs.getByRole('link', { name: 'localhost' }).click()
  await expect(page).toHaveURL(/\/local$/)
  await expect(page.getByText('First tomatoes!')).toBeVisible()
})

// The button dips 1px, and the rail it ends scrolls.
test('pressing Sign in in the sidebar does not make it scroll', async ({ page }) => {
  await arrive(page, 'local_feed', [post])
  const signIn = page.locator('.rail-nav').getByRole('button', { name: 'Sign in' })
  await signIn.hover()
  await page.mouse.down()
  await signIn.evaluate((button) => Promise.all(button.getAnimations().map((dip) => dip.finished)))
  expect(await page.locator('.rail-nav').evaluate((rail) => rail.scrollHeight - rail.clientHeight)).toBe(0)
  // Let go elsewhere, so the press is not a click.
  await page.mouse.move(0, 0)
  await page.mouse.up()
})
