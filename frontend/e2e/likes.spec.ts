import { expect, test, type Page } from '@playwright/test'

const person = (id: string, name: string) => ({
  id, username: name.toLowerCase(), acct: name.toLowerCase(), display_name: name, note: '', url: `https://example.invalid/@${name.toLowerCase()}`,
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 1, following_count: 0, statuses_count: 1, created_at: '2026-01-01T00:00:00Z',
  locked: false, bot: false, group: false,
})
const alice = person('1', 'Alice')
const bob = person('2', 'Bob')
const liked = {
  id: '10', uri: 'https://example.invalid/10', url: 'https://example.invalid/@bob/10', created_at: '2026-01-01T00:00:00Z',
  account: bob, content: '<p>a liked post</p>', visibility: 'public', sensitive: false, spoiler_text: '', language: 'en',
  media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 1, replies_count: 0,
  reblog: null, poll: null, card: null, favourited: true, bookmarked: false,
}

async function signIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: { ...alice, source: { privacy: 'public' } } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    domain: 'community.example', title: 'Community', registrations: { enabled: false }, configuration: { translation: { enabled: false } },
  } }))
}

test('the posts a member liked have a page, in the rail', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/favourites**', (r) => r.fulfill({ json: [liked] }))
  await page.goto('/bookmarks')
  await page.locator('aside.sidebar-frame').getByRole('link', { name: 'Likes' }).click()
  await expect(page).toHaveURL(/\/favourites$/)
  await expect(page.getByRole('heading', { name: 'Likes' })).toBeVisible()
  await expect(page.locator('[data-post]').getByText('a liked post')).toBeVisible()
  await expect(page.locator('[data-post]').getByRole('button', { name: 'Like', exact: true }).locator('svg')).toHaveClass(/lucide-heart/)
})

const follower = { id: '2', following: false, followed_by: true, showing_reblogs: false, notifying: false, blocking: false,
  blocked_by: false, muting: false, muting_notifications: false, requested: false, domain_blocking: false, endorsed: false, note: '' }

test('a follower is removed from the member’s own list, after asking', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: alice }))
  await page.route('**/api/v1/accounts/1/followers**', (r) => r.fulfill({ json: [bob] }))
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [follower] }))
  let calls = 0
  await page.route('**/api/v1/accounts/2/remove_from_followers', (r) => {
    calls++
    return r.fulfill({ json: { ...follower, followed_by: false } })
  })
  await page.goto('/@alice/followers')
  const row = page.locator('.page-frame').getByRole('link', { name: /Bob/ })
  await expect(row).toBeVisible()
  const remove = async () => {
    await page.getByRole('button', { name: 'More actions for @bob' }).click()
    await page.getByRole('menuitem', { name: 'Remove from followers' }).click()
  }
  const question = page.getByTestId('confirm-remove-follower')
  await remove()
  await question.getByRole('button', { name: 'Cancel' }).click()
  await expect(question).toHaveCount(0)
  expect(calls).toBe(0)
  await remove()
  await question.getByRole('button', { name: 'Remove' }).click()
  await expect(row).toHaveCount(0)
  expect(calls).toBe(1)
})

test('a follower is removed from their profile', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: bob }))
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [follower] }))
  await page.route('**/api/v1/accounts/2/remove_from_followers', (r) => r.fulfill({ json: { ...follower, followed_by: false } }))
  await page.goto('/@bob')
  await expect(page.getByText('Follows you')).toBeVisible()
  await page.getByRole('button', { name: 'More actions for @bob' }).click()
  await page.getByRole('menuitem', { name: 'Remove from followers' }).click()
  await page.getByTestId('confirm-remove-follower').getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByText('Follows you')).toHaveCount(0)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('a member searches from Explore', async ({ page }) => {
    await signIn(page)
    await page.goto('/explore/posts')
    await page.getByRole('searchbox', { name: 'Search' }).fill('hello world')
    await page.getByRole('searchbox', { name: 'Search' }).press('Enter')
    await expect(page).toHaveURL(/\/search\?q=hello(%20|\+)world$/)
  })

  test('a visitor’s Explore has no search', async ({ page }) => {
    await page.route('**/api/v1/trends/**', (r) => r.fulfill({ json: [] }))
    await page.goto('/explore/posts')
    await expect(page.getByText('No posts are trending yet.')).toBeVisible()
    await expect(page.getByRole('searchbox')).toHaveCount(0)
  })
})
