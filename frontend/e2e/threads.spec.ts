import { expect, test, type Page } from '@playwright/test'

// A thread of one author's own is gathered into one row of the home
// timeline, and links to its page only when that page holds more.
const account = {
  id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', note: '',
  url: 'https://example.invalid/@alice', uri: 'https://example.invalid/users/alice',
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 2,
  created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
}

const post = (id: string, inReplyTo: string | null, replies: number) => ({
  id, account, content: `<p>post ${id}</p>`, created_at: '2026-01-01T00:00:00Z',
  in_reply_to_id: inReplyTo, in_reply_to_account_id: inReplyTo ? '1' : null,
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: `https://example.invalid/users/alice/statuses/${id}`, url: `https://example.invalid/@alice/${id}`,
  replies_count: replies, reblogs_count: 0, favourites_count: 0, edited_at: null,
  media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
})

async function home(page: Page, statuses: unknown[]) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '9', acct: 'me' } }]))
    localStorage.setItem('eunha:active-account', '9')
  })
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: statuses }))
  await page.goto('/')
  await expect(page.getByText('post 10')).toBeVisible()
}

test('a thread shown whole has no link to itself', async ({ page }) => {
  // Newest first, as the timeline sends them; 10's one reply is 11.
  await home(page, [post('11', '10', 0), post('10', null, 1)])
  await expect(page.getByText('post 11')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Show this thread' })).toHaveCount(0)
})

test('a thread with replies by others links to them', async ({ page }) => {
  await home(page, [post('11', '10', 1), post('10', null, 1)])
  const link = page.getByRole('link', { name: 'Show this thread' })
  await expect(link).toBeVisible()
  // Right under the last post's buttons, with no gap of a row's height.
  const buttons = (await page.locator('[data-post]').filter({ hasText: 'post 11' }).getByRole('button', { name: 'Bookmark' }).boundingBox())!
  const box = (await link.boundingBox())!
  expect(box.y - (buttons.y + buttons.height)).toBeLessThan(6)
})

test("a thread's posts are joined by a line between their avatars", async ({ page }) => {
  await home(page, [post('12', '11', 0), post('11', '10', 0), post('10', null, 1)])
  await expect(page.getByText('post 12')).toBeVisible()
  // From the first post to the second, and the second to the third; none
  // runs on from the last.
  await expect(page.locator('[data-thread-line]')).toHaveCount(2)
  await expect(page.locator('[data-post]').filter({ hasText: 'post 12' }).locator('[data-thread-line]')).toHaveCount(0)
})

test("a post's page draws the focused post the way X does", async ({ page }) => {
  await page.route('**/api/v1/statuses/11', (r) => r.fulfill({ json: post('11', '10', 0) }))
  await page.route('**/api/v1/statuses/11/context', (r) =>
    r.fulfill({ json: { ancestors: [post('10', null, 1)], descendants: [] } }),
  )
  await page.goto('/@alice/11')
  const above = page.locator('[data-post]').filter({ hasText: 'post 10' })
  const focused = page.locator('[data-post]').filter({ hasText: 'post 11' })
  await expect(focused).toBeVisible()
  // The post above leads into the focused one by a line between avatars.
  await expect(above.locator('[data-thread-line]')).toHaveCount(1)

  const left = async (post: typeof above, selector: string) =>
    (await post.locator(selector).first().boundingBox())!.x
  // A post's text is indented past its avatar; the focused post's runs the
  // full width, from under its avatar.
  expect(await left(above, '.status-content')).toBeGreaterThan(await left(above, '[data-slot="avatar"]') + 40)
  expect(Math.abs((await left(focused, '.status-content')) - (await left(focused, '[data-slot="avatar"]')))).toBeLessThan(2)

  // Its time is given in full under it, not as a relative time beside the name.
  await expect(focused.locator('time')).toHaveText(/2026/)
})

test('a long thread shows its first and newest posts, and the way to the rest', async ({ page }) => {
  await home(page, [post('14', '13', 0), post('13', '12', 0), post('12', '11', 0), post('11', '10', 0), post('10', null, 1)])
  await expect(page.getByText('post 14')).toBeVisible()
  await expect(page.getByText('post 12')).toHaveCount(0)
  const gap = page.getByRole('link', { name: 'Show 3 more posts in this thread' })
  await expect(gap).toBeVisible()
  // The way to the rest starts right under the first post's buttons, beside
  // its dots, not a post's distance below them.
  const buttons = (await page.locator('[data-post]').filter({ hasText: 'post 10' }).getByRole('button', { name: 'Bookmark' }).boundingBox())!
  const box = (await gap.boundingBox())!
  expect(box.y + box.height - (buttons.y + buttons.height)).toBeLessThan(32)
})

test('a reply comes under the post it answers', async ({ page }) => {
  const bob = { ...account, id: '2', username: 'bob', acct: 'bob', display_name: 'Bob' }
  const theirs = { ...post('20', null, 1), account: bob, content: '<p>the question</p>' }
  const reply = { ...post('10', '20', 0), in_reply_to_account_id: '2' }
  await page.route((url) => url.pathname === '/api/v1/statuses', (r) => r.fulfill({ json: [theirs] }))
  await home(page, [reply])
  await expect(page.getByText('the question')).toBeVisible()
  await expect(page.locator('[data-post]').filter({ hasText: 'the question' }).locator('[data-thread-line]')).toHaveCount(1)
})

test('a thread whose start is not loaded starts from its first post', async ({ page }) => {
  await page.route('**/api/v1/statuses/12/context', (r) =>
    r.fulfill({ json: { ancestors: [post('10', null, 1), post('11', '10', 1)], descendants: [] } }),
  )
  await home(page, [post('12', '11', 0)])
  await expect(page.getByText('post 12')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Show 1 more post in this thread' })).toBeVisible()
  await expect(page.getByText('post 11')).toHaveCount(0)
})
