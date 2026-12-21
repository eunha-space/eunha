import { expect, test } from '@playwright/test'

// A new member's first home timeline is empty, and on a phone there is no
// sidebar of suggestions beside it: the timeline itself offers people to
// follow, and once one is followed, the posts they brought.
const acct = (id: string, username: string, name: string) => ({
  id, username, acct: username, display_name: name, note: '',
  url: `https://example.invalid/@${username}`, uri: `https://example.invalid/users/${username}`,
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 3, following_count: 0, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
})

test.use({ viewport: { width: 375, height: 812 } })

test('an empty home timeline suggests people to follow, then shows their posts', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  const mira = acct('6', 'mira', 'Mira')
  let followed = false
  await page.route('**/api/v1/timelines/home**', (r) =>
    r.fulfill({
      json: followed
        ? [{
            id: '100', account: mira, content: '<p>hello from mira.</p>', created_at: '2026-01-01T00:00:00Z',
            in_reply_to_id: null, in_reply_to_account_id: null, sensitive: false, spoiler_text: '',
            visibility: 'public', language: 'en', uri: 'https://example.invalid/100', url: 'https://example.invalid/@mira/100',
            replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
            media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
          }]
        : [],
    }))
  await page.route('**/api/v2/suggestions**', (r) =>
    r.fulfill({ json: followed ? [] : [{ source: 'staff', sources: ['featured'], account: mira }] }))
  await page.route('**/api/v1/accounts/relationships**', (r) =>
    r.fulfill({ json: [{ id: '6', following: followed, followed_by: false, requested: false }] }))
  await page.route('**/api/v1/accounts/6/follow', (r) => {
    followed = true
    return r.fulfill({ json: { id: '6', following: true, followed_by: false, requested: false } })
  })

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Follow people to get started' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Mira/ })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Explore' }).last()).toBeVisible()
  await page.screenshot({ path: 'test-results/home-welcome-phone.png' })

  await page.getByRole('button', { name: 'Follow', exact: true }).click()
  await page.getByRole('button', { name: 'Show posts from the people you followed' }).click()
  await expect(page.getByText('hello from mira.')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Follow people to get started' })).toHaveCount(0)
})
