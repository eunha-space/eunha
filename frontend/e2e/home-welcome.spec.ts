import { expect, test } from '@playwright/test'

// A new member's first home timeline is empty, and on a phone there is no
// sidebar of suggestions beside it: the timeline itself offers people to
// follow, with what people here are posting under them, and once one is
// followed, the posts they brought.
const post = (id: string, account: ReturnType<typeof acct>, text: string) => ({
  id, account, content: `<p>${text}</p>`, created_at: '2026-01-01T00:00:00Z',
  in_reply_to_id: null, in_reply_to_account_id: null, sensitive: false, spoiler_text: '',
  visibility: 'public', language: 'en', uri: `https://example.invalid/${id}`, url: `https://example.invalid/@${account.username}/${id}`,
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
  media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
})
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
  await page.route('**/api/v2/instance', (r) =>
    r.fulfill({
      json: {
        domain: 'example.invalid', title: 'Example', version: '4.5.0', source_url: '', description: '',
        usage: { users: { active_month: 1 } }, thumbnail: { url: '' }, languages: ['en'],
        configuration: {
          urls: {}, accounts: {}, statuses: {}, media_attachments: {}, polls: {}, translation: { enabled: false },
          timelines_access: { live_feeds: { local: 'authenticated', remote: 'authenticated' } },
        },
        registrations: { enabled: false, approval_required: false }, contact: { email: '' }, rules: [],
      },
    }))
  await page.route('**/api/v1/timelines/home**', (r) =>
    r.fulfill({ json: followed ? [post('100', mira, 'hello from mira.')] : [] }))
  await page.route('**/api/v1/timelines/public**', (r) =>
    r.fulfill({
      json: new URL(r.request().url()).searchParams.get('local') === 'true' && !new URL(r.request().url()).searchParams.get('max_id')
        ? [post('90', acct('7', 'nori', 'Nori'), 'first post on this server.')]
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
  await expect(page.getByRole('heading', { name: 'Your timeline is empty' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Mira/ })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'What people here are posting' })).toBeVisible()
  await expect(page.getByText('first post on this server.')).toBeVisible()
  await page.screenshot({ path: 'test-results/home-welcome-phone.png', fullPage: true })

  await page.getByRole('button', { name: 'Follow', exact: true }).click()
  await page.getByRole('button', { name: 'Show posts from the people you followed' }).click()
  await expect(page.getByText('hello from mira.')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Your timeline is empty' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'What people here are posting' })).toHaveCount(0)
})

// Following one person must not empty the page of ways to find more: a short
// list comes after the first posts until a few people are followed.
for (const [following, shown] of [[1, 1], [5, 0]] as const) {
  test(`a member following ${following} is ${shown ? '' : 'not '}offered more among their posts`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
      localStorage.setItem('eunha:active-account', '1')
    })
    await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
      r.fulfill({ json: { ...acct('1', 'alice', 'Alice'), following_count: following, source: { privacy: 'public' } } }))
    const mira = acct('6', 'mira', 'Mira')
    await page.route('**/api/v1/timelines/home**', (r) =>
      r.fulfill({ json: new URL(r.request().url()).searchParams.get('max_id') ? [] : [post('100', mira, 'hello from mira.')] }))
    await page.route('**/api/v2/suggestions**', (r) =>
      r.fulfill({ json: [{ source: 'staff', sources: ['featured'], account: acct('7', 'nori', 'Nori') }] }))
    await page.route('**/api/v1/accounts/relationships**', (r) =>
      r.fulfill({ json: [{ id: '7', following: false, followed_by: false, requested: false }] }))
    const me = page.waitForResponse('**/api/v1/accounts/verify_credentials**')
    await page.goto('/')
    await me
    await expect(page.getByText('hello from mira.')).toBeVisible()
    if (!shown) await page.waitForTimeout(500)
    await expect(page.getByRole('heading', { name: 'Who to follow' })).toHaveCount(shown)
    await expect(page.getByRole('link', { name: /Nori/ })).toHaveCount(shown)
  })
}
