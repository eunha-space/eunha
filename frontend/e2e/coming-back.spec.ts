import { expect, test, type Page } from '@playwright/test'

import { isStill } from './still-page.ts'

// A timeline gone back to is as the reader left it: what they opened in it is
// still open, what they did is still done, and nothing comes in late to push
// the posts about.
const person = (id: string, username: string, name: string) => ({
  id, username, acct: username, display_name: name, note: '',
  url: `https://example.invalid/@${username}`, uri: `https://example.invalid/users/${username}`,
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 3, following_count: 9, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
})
const post = (id: string, content: string, changes: object = {}) => ({
  id, account: person('6', 'mira', 'Mira'), content: `<p>${content}</p>`, created_at: '2026-01-01T00:00:00Z',
  in_reply_to_id: null, in_reply_to_account_id: null, sensitive: false, spoiler_text: '',
  visibility: 'public', language: 'en', uri: `https://example.invalid/${id}`, url: `https://example.invalid/@mira/${id}`,
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null, favourited: false, reblogged: false,
  bookmarked: false, media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
  ...changes,
})
// The post whose page is gone to, and back from.
const plain = post('10', 'a plain post')

async function open(page: Page, posts: object[]) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...person('1', 'alice', 'Alice'), source: { privacy: 'public' } } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    domain: 'community.example', title: 'Community', registrations: { enabled: false },
    configuration: { translation: { enabled: true } },
  } }))
  await page.route('**/api/v1/instance/translation_languages', (r) => r.fulfill({ json: { ko: ['en'] } }))
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({
    json: new URL(r.request().url()).searchParams.has('max_id') ? [] : [plain, ...posts],
  }))
  await page.route('**/api/v1/statuses/*/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.route('**/api/v1/statuses/10', (r) => r.fulfill({ json: plain }))
}

const cardOf = (page: Page, text: string) => page.locator('[data-post]').filter({ hasText: text })

async function goToPost(page: Page) {
  await page.locator('a[href="/@mira/10"]').first().click()
  await expect(page).toHaveURL(/\/@mira\/10$/)
  await isStill(page)
}
async function comeBack(page: Page) {
  await page.goBack()
  await expect(page).toHaveURL(/\/$/)
  await isStill(page)
  await expect(page.getByText('a plain post')).toBeVisible()
}

test('a long post, a filtered one and a translation stay open', async ({ page }) => {
  await open(page, [
    post('9', Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('<br>')),
    post('8', 'about the match', { filtered: [{
      filter: { id: '1', title: 'Sports', context: ['home'], expires_at: null, filter_action: 'warn' },
      keyword_matches: [], status_matches: [],
    }] }),
    post('7', '안녕하세요', { language: 'ko' }),
  ])
  let translated = 0
  await page.route('**/api/v1/statuses/7/translate', (r) => {
    translated++
    return r.fulfill({ json: {
      detected_source_language: 'ko', language: 'en', provider: 'Claude', content: '<p>good morning</p>',
      spoiler_text: '', poll: null, media_attachments: [],
    } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Read more' }).click()
  await page.getByRole('button', { name: 'Show anyway' }).click()
  await page.getByRole('button', { name: 'Translate post' }).click()
  await expect(page.getByText('good morning')).toBeVisible()

  await goToPost(page)
  await comeBack(page)
  await expect(cardOf(page, 'line 1').getByRole('button', { name: 'Show less' })).toBeVisible()
  await expect(page.getByText('about the match')).toBeVisible()
  await expect(page.getByText('good morning')).toBeVisible()
  expect(translated).toBe(1)
})

test('a vote and a like made in the timeline are still there', async ({ page }) => {
  const poll = {
    id: '3', expires_at: null, expired: false, multiple: false, votes_count: 1, voters_count: 1, voted: false,
    own_votes: [], options: [{ title: 'Tea', votes_count: 1 }, { title: 'Coffee', votes_count: 0 }], emojis: [],
  }
  await open(page, [post('9', 'tea or coffee', { poll }), post('8', 'likeable')])
  await page.route('**/api/v1/polls/3/votes', (r) => r.fulfill({ json: {
    ...poll, voted: true, own_votes: [1], votes_count: 2, voters_count: 2,
    options: [{ title: 'Tea', votes_count: 1 }, { title: 'Coffee', votes_count: 1 }],
  } }))
  await page.route('**/api/v1/statuses/8/favourite', (r) =>
    r.fulfill({ json: post('8', 'likeable', { favourited: true, favourites_count: 1 }) }))
  await page.goto('/')
  await page.getByRole('radio', { name: 'Coffee' }).check()
  await page.getByRole('button', { name: 'Vote' }).click()
  await expect(page.getByText('2 votes')).toBeVisible()
  const like = cardOf(page, 'likeable').getByRole('button', { name: 'Like', exact: true })
  const liked = page.getByRole('link', { name: '1 like', exact: true })
  await like.click()
  await expect(liked).toBeVisible()

  await goToPost(page)
  await comeBack(page)
  await expect(page.getByText('2 votes')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Vote' })).toHaveCount(0)
  await expect(liked).toBeVisible()
})

test('a like made on the post’s page shows in the timeline, until the server says otherwise', async ({ page }) => {
  await open(page, [])
  await page.route('**/api/v1/statuses/10/favourite', (r) =>
    r.fulfill({ json: { ...plain, favourited: true, favourites_count: 1 } }))
  await page.goto('/')
  await expect(page.getByText('a plain post')).toBeVisible()
  await goToPost(page)
  const like = cardOf(page, 'a plain post').getByRole('button', { name: 'Like', exact: true })
  const liked = page.getByRole('link', { name: '1 like', exact: true })
  await like.click()
  await expect(liked).toBeVisible()
  await comeBack(page)
  await expect(liked).toBeVisible()

  // Its page asks for it again, and there it is not liked: taken back on
  // another device, say.
  await goToPost(page)
  await expect(liked).toHaveCount(0)
})

test('announcements stay open', async ({ page }) => {
  await open(page, [])
  await page.route('**/api/v1/announcements**', (r) => r.fulfill({ json: [{
    id: '1', content: '<p>Maintenance tonight</p>', starts_at: null, ends_at: null, all_day: false,
    published_at: '2026-09-01T12:00:00Z', updated_at: '2026-09-01T12:00:00Z', read: true,
    mentions: [], statuses: [], tags: [], emojis: [], reactions: [],
  }] }))
  await page.goto('/')
  await page.getByRole('button', { name: 'Show announcements' }).click()
  await expect(page.getByText('Maintenance tonight')).toBeVisible()
  await goToPost(page)
  await comeBack(page)
  await expect(page.getByText('Maintenance tonight')).toBeVisible()
})

test('an ad is where it was, and counted once', async ({ page }) => {
  await open(page, [post('9', 'another post')])
  let asked = 0
  await page.route((url) => url.pathname === '/api/eunha/v1/ads', (r) => {
    asked++
    return r.fulfill({ json: { first_after: 1, every: 10, ads: [{
      id: '7', advertiser: 'Hanbit Coffee', domain: 'hanbitcoffee.kr', text: '20% off.',
      link: { url: 'https://hanbitcoffee.kr/beans', title: 'Browse beans', description: '' },
      image: null, daily_per_member: 1,
    }] } })
  })
  let counted = 0
  await page.route('**/api/eunha/v1/ads/7/impressions', (r) => {
    counted++
    return r.fulfill({ status: 204 })
  })
  await page.goto('/')
  const ad = page.getByRole('article', { name: 'Ad: Hanbit Coffee' })
  await expect(ad).toBeVisible()
  await expect.poll(() => counted).toBe(1)
  await goToPost(page)
  await comeBack(page)
  await expect(ad).toBeVisible()
  expect(asked).toBe(1)
  expect(counted).toBe(1)
})
