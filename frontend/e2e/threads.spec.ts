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
  await expect(page.getByRole('link', { name: 'Show this thread' })).toBeVisible()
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
