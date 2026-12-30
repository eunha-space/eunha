import { expect, test, type Page } from '@playwright/test'

// What a moderator does from the public pages: making a hashtag trend,
// recommending an account, and muting one for everyone.
const person = (id: string, name: string) => ({
  id, username: name, acct: name, display_name: name, note: '',
  url: `https://example.invalid/@${name}`, uri: `https://example.invalid/users/${name}`,
  avatar: '/missing.png', avatar_static: '/missing.png', header: '/missing.png', header_static: '/missing.png',
  followers_count: 0, following_count: 0, statuses_count: 0, created_at: '2026-08-12T00:00:00.000Z',
  emojis: [], fields: [], locked: false, bot: false, group: false, discoverable: true, indexable: true,
})
const remote = { ...person('2', 'bob'), acct: 'bob@other.example' }
const post = {
  id: '7', uri: 'https://other.example/7', url: 'https://other.example/7', created_at: '2026-08-12T00:00:00.000Z',
  account: remote, content: '<p>from another server</p>', visibility: 'public', sensitive: false, spoiler_text: '',
  media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  favourited: false, reblogged: false, bookmarked: false, muted: false, reblog: null, card: null, poll: null,
}

async function signIn(page: Page, permissions: number) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({
    json: {
      ...person('1', 'alice'), source: { privacy: 'public', sensitive: false, language: 'en', note: '', fields: [] },
      role: { id: '3', name: 'Moderator', permissions: String(permissions) },
    },
  }))
}

const MANAGE_TAXONOMIES = 1 << 8
const MANAGE_USERS = 1 << 10

async function promotions(page: Page, path: string) {
  let promoted = false
  const asked: string[] = []
  await page.route(`**/api/eunha/v1/admin/${path}`, (r) => {
    const method = r.request().method()
    if (method !== 'GET') {
      asked.push(method)
      promoted = method === 'PUT'
    }
    return r.fulfill({ json: { id: '10', promoted } })
  })
  return asked
}

async function tagPage(page: Page) {
  await page.route('**/api/v1/tags/quiet', (r) =>
    r.fulfill({ json: { id: '10', name: 'quiet', url: 'https://example.invalid/tags/quiet', history: [], following: false } }))
  await page.route('**/api/v1/timelines/tag/quiet**', (r) => r.fulfill({ json: [] }))
  await page.goto('/tags/quiet')
}

test('a moderator makes a hashtag trend from its page, and stops it', async ({ page }) => {
  await signIn(page, MANAGE_TAXONOMIES)
  const asked = await promotions(page, 'promoted_tags/quiet')
  await tagPage(page)
  await page.getByRole('button', { name: 'Make it trend' }).click()
  await expect(page.getByText('#quiet is trending now')).toBeVisible()
  await page.getByRole('button', { name: 'Stop trending' }).click()
  await expect(page.getByRole('button', { name: 'Make it trend' })).toBeVisible()
  expect(asked).toEqual(['PUT', 'DELETE'])
})

test('no one else is offered to make a hashtag trend', async ({ page }) => {
  await signIn(page, 0)
  await tagPage(page)
  await expect(page.getByRole('button', { name: 'Follow', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Make it trend' })).toHaveCount(0)
})

test('a moderator recommends an account to everyone from its profile', async ({ page }) => {
  await signIn(page, MANAGE_TAXONOMIES)
  const asked = await promotions(page, 'promoted_accounts/2')
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: remote }))
  await page.route('**/api/v1/accounts/relationships**', (r) =>
    r.fulfill({ json: [{ id: '2', following: false, followed_by: false, requested: false, blocking: false, muting: false, note: '' }] }))
  await page.route('**/api/v1/accounts/2/statuses**', (r) => r.fulfill({ json: [] }))
  await page.goto('/@bob@other.example')
  const more = page.getByRole('button', { name: 'More actions for @bob@other.example' })
  await more.click()
  const moderation = page.getByRole('group', { name: 'Moderation' })
  await expect(moderation.getByRole('menuitem', { name: 'Hide from everyone’s recommendations' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Open original page' })).toBeVisible()
  await expect(moderation.getByRole('menuitem', { name: 'Open original page' })).toHaveCount(0)
  await moderation.getByRole('menuitem', { name: 'Recommend to everyone', exact: true }).click()
  await expect(page.getByText('is now recommended to everyone')).toBeVisible()
  await more.click()
  await expect(page.getByRole('menuitem', { name: 'Stop recommending to everyone' })).toBeVisible()
  // Hiding would not hide one recommended by name.
  await expect(page.getByRole('menuitem', { name: 'Hide from everyone’s recommendations' })).toHaveCount(0)
  expect(asked).toEqual(['PUT'])
})

test('a moderator mutes an account for everyone from a post, and undoes it', async ({ page }) => {
  await signIn(page, MANAGE_USERS)
  await page.route('**/api/v1/timelines/public**', (r) => r.fulfill({ json: [post] }))
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
  const asked: [string, unknown][] = []
  await page.route('**/api/v1/admin/accounts/2/*', (r) => {
    asked.push([new URL(r.request().url()).pathname.split('/').pop()!, r.request().postDataJSON()])
    return r.fulfill({ json: {} })
  })
  await page.goto('/public')
  const card = page.locator('[data-post]', { hasText: 'from another server' })
  await expect(card).toBeVisible()
  await page.waitForFunction(() => localStorage.getItem('eunha:me-account')?.includes('permissions'))
  await card.getByRole('button', { name: 'More', exact: true }).click()
  // Named by the handle without its server.
  await expect(page.getByRole('menuitem', { name: 'Mute @bob for everyone', exact: true })).toBeVisible()
  // Only a member of this server can be suspended from here.
  await expect(page.getByRole('menuitem', { name: /^Suspend/ })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Mute @bob for everyone' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Mute for everyone' }).click()
  await expect(card).toHaveCount(0)
  expect(asked).toEqual([['action', { type: 'silence', send_email_notification: false }]])
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(card).toBeVisible()
  expect(asked[1][0]).toBe('unsilence')
})
