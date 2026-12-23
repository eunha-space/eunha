import { expect, test, type Page } from '@playwright/test'

const account = {
  id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', note: '',
  url: 'https://example.invalid/@alice', uri: 'https://example.invalid/users/alice',
  avatar: '', avatar_static: '', header: '', header_static: '',
  followers_count: 0, following_count: 0, statuses_count: 2,
  created_at: '2026-01-01T00:00:00.000Z', last_status_at: null,
  emojis: [], fields: [], locked: false, bot: false, group: false,
  discoverable: true, indexable: true,
}

const status = (id: string, content: string) => ({
  id, created_at: '2026-01-01T00:00:00.000Z',
  in_reply_to_id: null, in_reply_to_account_id: null,
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: `https://example.invalid/users/alice/statuses/${id}`,
  url: `https://example.invalid/@alice/${id}`,
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
  content: `<p>${content}</p>`, reblog: null, account,
  media_attachments: [], mentions: [], tags: [], emojis: [],
  card: null, poll: null, favourited: false, reblogged: false,
  muted: false, bookmarked: false, pinned: false,
})

async function setUp(page: Page) {
  const deleted: string[] = []
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  const posts = () => [status('2', 'the doomed post'), status('1', 'the other post')].filter((s) => !deleted.includes(s.id))
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: account }))
  await page.route('**/api/v1/accounts/verify_credentials**', (route) => route.fulfill({ json: account }))
  await page.route('**/api/v1/accounts/relationships**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/1/statuses**', (route) =>
    route.fulfill({ json: route.request().url().includes('pinned=true') ? [] : posts() }))
  await page.route('**/api/v1/timelines/home**', (route) => route.fulfill({ json: posts() }))
  await page.route('**/api/v1/statuses/2/context', (route) => route.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.route('**/api/v1/statuses/2', (route) => {
    if (route.request().method() === 'DELETE') {
      deleted.push('2')
      return route.fulfill({ json: { ...status('2', ''), content: undefined, text: 'the doomed post' } })
    }
    return route.fulfill({ json: status('2', 'the doomed post') })
  })
  return deleted
}

const doomed = (page: Page) => page.locator('[data-post]', { hasText: 'the doomed post' })

async function deletePost(page: Page) {
  await doomed(page).getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('alertdialog', { name: 'Delete this post?' }).getByRole('button', { name: 'Delete' }).click()
}

for (const path of ['/', '/@alice']) {
  test(`a post is deleted from ${path}`, async ({ page }) => {
    const deleted = await setUp(page)
    await page.goto(path)
    await deletePost(page)
    await expect(doomed(page)).toHaveCount(0)
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(page.getByText('the other post')).toBeVisible()
    expect(deleted).toEqual(['2'])
  })
}

// The timeline comes back as it was left, from before the post was deleted.
test('deleting a post on its own page goes back to a timeline without it', async ({ page }) => {
  const deleted = await setUp(page)
  await page.goto('/')
  await doomed(page).locator('a[href="/@alice/2"]').first().click()
  await expect(page).toHaveURL('/@alice/2')
  await deletePost(page)
  await expect(page).toHaveURL('/')
  await expect(page.getByText('the other post')).toBeVisible()
  await expect(doomed(page)).toHaveCount(0)
  expect(deleted).toEqual(['2'])
})

test('a post opened directly leaves for home once deleted', async ({ page }) => {
  await setUp(page)
  await page.goto('/@alice/2')
  await deletePost(page)
  await expect(page).toHaveURL('/')
  await expect(page.getByText('the other post')).toBeVisible()
})

test('a post that could not be deleted stays, and says so', async ({ page }) => {
  await setUp(page)
  await page.route('**/api/v1/statuses/2', (route) =>
    route.fulfill({ status: 500, json: { error: 'It would not go' } }))
  await page.goto('/')
  await deletePost(page)
  await expect(page.getByText('It would not go')).toBeVisible()
  await expect(doomed(page)).toBeVisible()
})
