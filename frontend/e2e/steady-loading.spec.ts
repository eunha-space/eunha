// What is on a page stays where it is as the rest of it comes in: what is still
// on its way has its room, or goes in where nothing on screen is under it.
import { expect, test, type Locator, type Page } from '@playwright/test'

const account = (id: string, acct: string, name: string) => ({
  id, username: acct, acct, display_name: name, note: `<p>I am ${name}</p>`,
  url: `https://example.invalid/@${acct}`, uri: `https://example.invalid/users/${acct}`,
  avatar: '', avatar_static: '', header: '', header_static: '',
  followers_count: 3, following_count: 3, statuses_count: 3,
  created_at: '2026-01-01T00:00:00.000Z', last_status_at: null, emojis: [], fields: [],
  locked: false, bot: false, group: false, discoverable: true, indexable: true,
})
const me = account('1', 'alice', 'Alice')
const bob = account('3', 'bob', 'Bob')

const post = (id: string, content: string) => ({
  id, created_at: '2026-01-01T00:00:00.000Z', in_reply_to_id: null, in_reply_to_account_id: null,
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: `https://example.invalid/users/bob/statuses/${id}`, url: `https://example.invalid/@bob/${id}`,
  replies_count: 0, reblogs_count: 0, favourites_count: 1, edited_at: null,
  content: `<p>${content}</p>`, reblog: null, account: bob, media_attachments: [], mentions: [],
  tags: [], emojis: [], card: null, poll: null,
  favourited: false, reblogged: false, muted: false, bookmarked: false,
})

const instance = {
  domain: 'example.invalid', title: 'Example', description: 'A small place',
  icon: [{ src: '/eunha-symbol-light.svg', size: '36x36' }],
  configuration: { timelines_access: { live_feeds: { local: 'public', remote: 'authenticated' } } },
  registrations: { enabled: true, approval_required: false },
}

async function signIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...me, source: { privacy: 'public', note: '', fields: [] } } }),
  )
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
}

/** Answers `path` with `json` only once the function it gives back is called. */
async function hold(page: Page, path: string, json: unknown) {
  let answer = () => {}
  const told = new Promise<void>((resolve) => { answer = resolve })
  await page.route(path, async (r) => {
    await told
    await r.fulfill({ json })
  })
  return answer
}

const top = async (what: Locator) => (await what.boundingBox())!.y

// Whether something stays where it is while `happen` does, give or take a line
// that rounds differently.
async function stays(what: Locator, happen: () => Promise<void>) {
  const before = await top(what)
  await happen()
  expect(Math.abs((await top(what)) - before)).toBeLessThan(2)
}

test('a settings section is there before its values are, and holds still as they come', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: instance }))
  const answer = await hold(page, '**/api/eunha/v1/exports', {
    storage: 2048, statuses: 12, follows: 3, followers: 4, lists: 1, mutes: 0, blocks: 0,
    domain_blocks: 0, bookmarks: 5, custom_filters: 0, backups: [], can_request_backup: true,
  })
  await page.route('**/api/eunha/v1/imports**', (r) => r.fulfill({ json: [] }))
  await page.goto('/settings/export')
  const request = page.getByRole('button', { name: 'Request your archive' })
  const unknown = page.locator('[data-pending]')
  const upload = page.getByRole('button', { name: 'Upload' })
  await expect(page.getByRole('heading', { name: 'Data export' })).toBeAttached()
  await expect(upload).toBeVisible()
  // Drawn with counts that are not the reader's, which are not to be seen.
  await expect(unknown).toHaveCount(1)
  await expect(unknown).toHaveAttribute('inert')
  await stays(upload, async () => {
    answer()
    await expect(unknown).toHaveCount(0)
    await expect(page.getByRole('cell', { name: '12', exact: true })).toBeVisible()
  })
  await expect(request).toBeEnabled()
})

test('a profile’s posts stay put as its header image loads', async ({ page }) => {
  const pictured = { ...bob, header: 'https://example.invalid/header.svg', header_static: 'https://example.invalid/header.svg' }
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: instance }))
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: pictured }))
  await page.route('**/api/v1/accounts/3/statuses**', (r) =>
    r.fulfill({ json: r.request().url().includes('pinned') ? [] : [post('5', 'a public post')] }),
  )
  await page.route('**/api/v1/accounts/3/featured_tags', (r) => r.fulfill({ json: [] }))
  let answer = () => {}
  const told = new Promise<void>((resolve) => { answer = resolve })
  await page.route('https://example.invalid/header.svg', async (r) => {
    await told
    await r.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1500" height="900"><rect width="1500" height="900" fill="teal"/></svg>',
    })
  })
  await page.goto('/@bob')
  const said = page.getByText('a public post')
  await expect(said).toBeVisible()
  await stays(said, async () => {
    answer()
    await expect
      .poll(() => page.locator('.page-frame img[src*="header.svg"]').first().evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0)
  })
})

// The line over the posts has no placeholder, as there may be none.
for (const known of [[], [account('4', 'carol', 'Carol')]]) test(`a profile’s posts wait for whether anyone you know follows them, and ${known.length ? 'say who' : 'say nothing of nobody'}`, async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: instance }))
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: bob }))
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/3/featured_tags', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/3/statuses**', (r) =>
    r.fulfill({ json: r.request().url().includes('pinned') ? [] : [post('5', 'a public post')] }),
  )
  const answer = await hold(page, '**/api/v1/accounts/familiar_followers**', [{ id: '3', accounts: known }])
  const posts = page.waitForResponse((r) => r.url().includes('/accounts/3/statuses') && !r.url().includes('pinned'))
  await page.goto('/@bob')
  await posts
  const main = page.locator('.page-frame')
  const line = main.getByText('Followed by')
  await expect(main.getByRole('status', { name: 'Loading' })).toBeVisible()
  await expect(main.getByText('a public post')).toHaveCount(0)
  // One: the posts'.
  await expect(main.getByRole('status', { name: 'Loading' })).toHaveCount(1)
  await expect(line).toHaveCount(0)
  answer()
  await expect(main.getByText('a public post')).toBeVisible()
  if (known.length) await expect(line).toHaveText('Followed by Carol')
  else await expect(line).toHaveCount(0)
})

test('who liked a post is not drawn before the post over them', async ({ page }) => {
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: instance }))
  const answer = await hold(page, '**/api/v1/statuses/5', post('5', 'a public post'))
  await page.route('**/api/v1/statuses/5/favourited_by**', (r) => r.fulfill({ json: [account('4', 'carol', 'Carol')] }))
  await page.goto('/@bob/5/favourites')
  const main = page.locator('.page-frame')
  await expect(main.getByRole('status', { name: 'Loading' })).toHaveCount(1)
  await expect(main.getByText('Carol', { exact: true })).toHaveCount(0)
  answer()
  await expect(main.getByText('a public post')).toBeVisible()
  await expect(main.getByText('Carol', { exact: true })).toBeVisible()
  await expect(main.getByRole('status', { name: 'Loading' })).toHaveCount(0)
})

test('a visitor’s front page keeps its tabs’ and description’s room until the server names itself', async ({ page }) => {
  const answer = await hold(page, '**/api/v2/instance', instance)
  await page.route('**/api/v1/timelines/public**', (r) => r.fulfill({ json: [post('5', 'a public post')] }))
  await page.goto('/')
  const said = page.getByText('a public post')
  await expect(said).toBeVisible()
  await stays(said, async () => {
    answer()
    await expect(page.getByText('A small place')).toBeVisible()
  })
  // The next visit starts from what this one learnt.
  await page.unroute('**/api/v2/instance')
  await hold(page, '**/api/v2/instance', instance)
  await page.reload()
  await expect(page.getByText('A small place')).toBeVisible()
})

// The side menu of someone's first visit, on each way a server takes people
// in. A server where only a provider signs people up answers as a closed one.
for (const [server, enabled, approval] of [
  ['open', true, false],
  ['reviewed', true, true],
  ['closed', false, false],
] as const) {
  for (const local of ['public', 'authenticated']) {
    test(`a visitor's side menu holds still on a server with ${server} sign-up and a ${local} feed`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.route((url) => url.pathname === '/about', async (r) => {
        const response = await r.fetch()
        const said = `<meta name="application-name" content="Example" /><meta name="sign-ups-enabled" content="${enabled}" /><meta name="live-feed-access" content="${local} authenticated" />`
        await r.fulfill({ response, body: (await response.text()).replace('</head>', `${said}</head>`) })
      })
      const answer = await hold(page, '**/api/v2/instance', {
        ...instance,
        registrations: { enabled, approval_required: approval },
        configuration: { timelines_access: { live_feeds: { local, remote: 'authenticated' } } },
      })
      await page.goto('/about')
      const rail = page.locator('aside.sidebar-frame')
      const signIn = rail.getByRole('button', { name: 'Sign in' })
      const about = rail.getByRole('link', { name: 'About' })
      await expect(signIn).toBeVisible()
      await expect(rail.getByRole('button', { name: 'Create account' })).toHaveCount(enabled ? 1 : 0)
      await expect(rail.locator('a[href="/local"]')).toHaveCount(local === 'public' ? 1 : 0)
      const aboutAt = await top(about)
      await stays(signIn, async () => {
        answer()
        await expect(page.getByText('A small place').first()).toBeVisible()
      })
      expect(Math.abs((await top(about)) - aboutAt)).toBeLessThan(2)
      await expect(rail.getByRole('button', { name: 'Create account' })).toHaveCount(enabled ? 1 : 0)
    })
  }
}
