import { expect, test, type Page } from '@playwright/test'

// Under the post a page is about, a member can write a reply right there, and
// only a post that is not public says who it is for.

const account = (id: string, acct: string) => ({
  id, username: acct, acct, display_name: acct, note: '',
  url: `https://example.invalid/@${acct}`, uri: `https://example.invalid/users/${acct}`,
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
})
const alice = account('1', 'alice')
const bob = account('2', 'bob')
const status = (id: string, by: ReturnType<typeof account>, extra: Record<string, unknown> = {}) => ({
  id, account: by, content: `<p>Post ${id}</p>`, created_at: '2026-01-01T00:00:00Z',
  in_reply_to_id: null, in_reply_to_account_id: null,
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: `https://example.invalid/s/${id}`, url: `https://example.invalid/@${by.acct}/${id}`,
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null, media_attachments: [],
  mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null, quote: null, ...extra,
})

async function open(page: Page, { member = true, extra = {} }: { member?: boolean; extra?: Record<string, unknown> } = {}) {
  const posted: Record<string, unknown>[] = []
  if (member) {
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
      localStorage.setItem('eunha:active-account', '1')
    })
  }
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: { ...alice, source: { privacy: 'public' } } }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/statuses/10', (r) => r.fulfill({ json: status('10', bob, extra) }))
  await page.route('**/api/v1/statuses/10/context', (r) => r.fulfill({ json: {
    ancestors: [],
    descendants: posted.length > 0 ? [status('11', alice, { content: '<p>my answer</p>', in_reply_to_id: '10' })] : [],
  } }))
  await page.route('**/api/v1/statuses', (r) => {
    posted.push(r.request().postDataJSON() as Record<string, unknown>)
    return r.fulfill({ json: status('11', alice) })
  })
  await page.goto('/@bob/10')
  await expect(page.getByText('Post 10')).toBeVisible()
  return posted
}

const box = (page: Page) => page.getByTestId('reply-box')

test('a reply is written right under the post', async ({ page }) => {
  const posted = await open(page)
  await box(page).getByRole('button', { name: 'Post your reply' }).click()
  // In the page, not in the composer's window.
  await expect(page.locator('.compose-panel')).toHaveCount(0)
  await page.keyboard.type('my answer')
  await box(page).getByRole('button', { name: 'Reply', exact: true }).click()
  await expect(page.getByText('Reply posted.')).toBeVisible()
  await expect(page.locator('[data-post]').getByText('my answer')).toBeVisible()
  expect(posted).toHaveLength(1)
  expect(posted[0]).toMatchObject({ in_reply_to_id: '10', status: '@bob my answer' })
  await expect(box(page).getByRole('button', { name: 'Post your reply' })).toBeVisible()
})

// The window has its close button right above; the box in the page has no other
// way to be put away.
test('only the box in the page has a cancel button', async ({ page }) => {
  await open(page)
  await box(page).getByRole('button', { name: 'Post your reply' }).click()
  await box(page).getByRole('button', { name: 'cancel', exact: true }).click()
  await expect(box(page).getByRole('button', { name: 'Post your reply' })).toBeVisible()

  await page.locator('[data-post]').getByRole('button', { name: 'Reply', exact: true }).click()
  const panel = page.locator('.compose-panel')
  await expect(panel.getByText('Replying to @bob')).toBeVisible()
  await expect(panel.getByRole('button', { name: 'cancel', exact: true })).toHaveCount(0)
  await panel.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(panel).toHaveCount(0)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('the box opens the composer’s window', async ({ page }) => {
    await open(page)
    await box(page).getByRole('button', { name: 'Post your reply' }).click()
    await expect(page.locator('.compose-panel').getByRole('heading', { name: 'Reply' })).toBeVisible()
  })
})

test('a visitor has no box to reply in', async ({ page }) => {
  await open(page, { member: false })
  await expect(box(page)).toHaveCount(0)
})

test('only a post that is not public says who it is for', async ({ page }) => {
  await open(page)
  await expect(page.locator('[data-post]').getByTitle('Public')).toHaveCount(0)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await open(page, { extra: { visibility: 'private' } })
  await expect(page.locator('[data-post]').getByTitle('Followers')).toHaveCount(1)
})
