import { expect, test, type Page } from '@playwright/test'

import { isStill } from './still-page.ts'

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
  await isStill(page)
  await deletePost(page)
  await expect(page).toHaveURL('/')
  await expect(page.getByText('the other post')).toBeVisible()
  await expect(doomed(page)).toHaveCount(0)
  expect(deleted).toEqual(['2'])
})

test('deleting a post on its own page goes back over the question and the page, no further', async ({ page }) => {
  await setUp(page)
  await page.goto('/@alice')
  await page.getByRole('link', { name: 'Home' }).first().click()
  await expect(page).toHaveURL('/')
  await doomed(page).locator('a[href="/@alice/2"]').first().click()
  await expect(page).toHaveURL('/@alice/2')
  await isStill(page)
  await deletePost(page)
  await expect(page).toHaveURL('/')
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await page.goBack()
  await expect(page).toHaveURL('/@alice')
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

// A moderator deletes someone else's post, or marks it sensitive, from the
// post itself: a report is made for it and resolved by the action.
const bob = { ...account, id: '2', username: 'bob', acct: 'bob', display_name: 'Bob' }
const offending = {
  ...status('7', 'the offending post'),
  account: bob,
  media_attachments: [{ id: '70', type: 'image', url: '/x.png', preview_url: '/x.png', description: 'x', meta: null, blurhash: null }],
}

async function setUpModerator(page: Page, permissions: number, refused = false) {
  await setUp(page)
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({
    json: {
      ...account,
      source: { privacy: 'public', sensitive: false, language: 'en', note: '', fields: [] },
      role: { id: '3', name: 'Moderator', permissions: String(permissions) },
    },
  }))
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: [offending, status('1', 'the other post')] }))
  const asked: [string, unknown][] = []
  await page.route('**/api/v1/admin/**', (r) => {
    const { pathname } = new URL(r.request().url())
    asked.push([pathname.replace('/api/v1/admin/', ''), r.request().postDataJSON()])
    if (refused && pathname.endsWith('/actions')) {
      return r.fulfill({ status: 403, json: { error: 'This action is not allowed' } })
    }
    return r.fulfill({ json: { id: '9', statuses: [offending] } })
  })
  await page.goto('/')
  const post = page.locator('[data-post]', { hasText: 'the offending post' })
  await expect(post).toBeVisible()
  // The role is known once the account menu is.
  await page.waitForFunction(() => localStorage.getItem('eunha:me-account')?.includes('permissions'))
  await post.getByRole('button', { name: 'More', exact: true }).click()
  return { asked, post }
}

const MANAGE_REPORTS = 1 << 4

test('a moderator deletes a post from its menu', async ({ page }) => {
  const { asked, post } = await setUpModerator(page, MANAGE_REPORTS)
  // What only a moderator may do is under a heading of its own.
  const moderation = page.getByRole('group', { name: 'Moderation' })
  await expect(moderation.getByRole('menuitem', { name: 'Delete as moderator' })).toBeVisible()
  await expect(moderation.getByRole('menuitem', { name: 'Report post' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Delete as moderator' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()
  await expect(post).toHaveCount(0)
  await expect(page.getByText('the other post')).toBeVisible()
  expect(asked).toEqual([
    ['accounts/2/statuses/batch', { type: 'report', status_ids: ['7'] }],
    ['reports/9/actions', { moderation_action: 'delete', send_email_notification: false }],
  ])
})

test('a moderator marks a post sensitive from its menu', async ({ page }) => {
  const { asked, post } = await setUpModerator(page, MANAGE_REPORTS)
  await page.getByRole('menuitem', { name: 'Mark as sensitive for everyone' }).click()
  const dialog = page.getByRole('alertdialog')
  await dialog.getByRole('checkbox', { name: 'Notify the user by email' }).click()
  await dialog.getByRole('button', { name: 'Mark as sensitive' }).click()
  await expect(post.getByText('Sensitive content')).toBeVisible()
  expect(asked[1]).toEqual(['reports/9/actions', { moderation_action: 'mark_as_sensitive', send_email_notification: true }])
})

test('a refused deletion leaves the post and closes its report', async ({ page }) => {
  const { asked, post } = await setUpModerator(page, MANAGE_REPORTS, true)
  await page.getByRole('menuitem', { name: 'Delete as moderator' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('This action is not allowed')).toBeVisible()
  await expect(post).toHaveCount(1)
  expect(asked.map(([path]) => path)).toEqual(['accounts/2/statuses/batch', 'reports/9/actions', 'reports/9/resolve'])
})

test('no one else is offered to moderate a post', async ({ page }) => {
  await setUpModerator(page, 0)
  await expect(page.getByRole('menuitem', { name: 'Report post' })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Moderation' })).toHaveCount(0)
  await expect(page.getByRole('menuitem', { name: 'Delete as moderator' })).toHaveCount(0)
  await expect(page.getByRole('menuitem', { name: 'Mark as sensitive for everyone' })).toHaveCount(0)
})

const MANAGE_USERS = 1 << 10

test('a moderator suspends a member from a post, and undoes it', async ({ page }) => {
  const { asked, post } = await setUpModerator(page, MANAGE_USERS)
  await page.getByRole('group', { name: 'Moderation' }).getByRole('menuitem', { name: 'Suspend @bob…' }).click()
  const dialog = page.getByRole('alertdialog', { name: 'Suspend @bob?' })
  await dialog.getByRole('button', { name: 'Suspend' }).click()
  await expect(post).toHaveCount(0)
  await expect(page.getByText('the other post')).toBeVisible()
  expect(asked).toEqual([['accounts/2/action', { type: 'suspend', send_email_notification: false }]])
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(post).toBeVisible()
  expect(asked[1][0]).toBe('accounts/2/unsuspend')
})

test('suspending a member from their post’s own page leaves it', async ({ page }) => {
  const { post } = await setUpModerator(page, MANAGE_USERS)
  await page.route('**/api/v1/statuses/7/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.route('**/api/v1/statuses/7', (r) => r.fulfill({ json: offending }))
  await page.goto('/@bob/7')
  await post.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Suspend @bob…' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Suspend' }).click()
  await expect(page).toHaveURL('/')
  await expect(page.getByText('the other post')).toBeVisible()
  await expect(post).toHaveCount(0)
})

test('a refused suspension leaves the member’s posts', async ({ page }) => {
  const { post } = await setUpModerator(page, MANAGE_USERS)
  await page.route('**/api/v1/admin/accounts/2/action', (r) =>
    r.fulfill({ status: 403, json: { error: 'This action is not allowed' } }))
  await page.getByRole('menuitem', { name: 'Suspend @bob…' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Suspend' }).click()
  await expect(page.getByText('This action is not allowed')).toBeVisible()
  await expect(post).toHaveCount(1)
})

test('only a role that manages users is offered to suspend a member', async ({ page }) => {
  await setUpModerator(page, MANAGE_REPORTS)
  await expect(page.getByRole('menuitem', { name: 'Delete as moderator' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /^Suspend/ })).toHaveCount(0)
})
