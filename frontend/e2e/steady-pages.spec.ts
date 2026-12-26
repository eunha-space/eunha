// A page opened from what is on screen starts from that, rather than from a
// placeholder that flashes by while the server is asked for it again.
import { expect, test, type Page } from '@playwright/test'

const account = (id: string, acct: string, name: string) => ({
  id, username: acct, acct, display_name: name, note: `<p>I am ${name}</p>`,
  url: `https://example.invalid/@${acct}`, uri: `https://example.invalid/users/${acct}`,
  avatar: '', avatar_static: '', header: '', header_static: '',
  followers_count: 0, following_count: 0, statuses_count: 0,
  created_at: '2026-01-01T00:00:00.000Z', last_status_at: null, emojis: [], fields: [],
  locked: false, bot: false, group: false, discoverable: true, indexable: true,
})
const me = account('1', 'alice', 'Alice')
const bob = account('3', 'bob', 'Bob')

const post = (id: string, content: string, answers: string | null = null) => ({
  id, created_at: `2026-01-01T00:0${id}:00.000Z`,
  in_reply_to_id: answers, in_reply_to_account_id: answers && bob.id,
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: `https://example.invalid/users/bob/statuses/${id}`, url: `https://example.invalid/@bob/${id}`,
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
  content: `<p>${content}</p>`, reblog: null, account: bob, media_attachments: [], mentions: [],
  tags: [], emojis: [], card: null, poll: null,
  favourited: false, reblogged: false, muted: false, bookmarked: false,
})

// The server answers what it is asked at `held` only once `answer` is called.
async function start(page: Page, timeline: ReturnType<typeof post>[], held: Record<string, unknown>) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...me, source: { privacy: 'public', note: '', fields: [] } } }),
  )
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v2/instance', (r) =>
    r.fulfill({ json: {
      domain: 'example.invalid', title: 'Example', configuration: {},
      registrations: { enabled: false, approval_required: false },
    } }),
  )
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: timeline }))
  let answer = () => {}
  const told = new Promise<void>((resolve) => { answer = resolve })
  for (const [path, json] of Object.entries(held)) {
    await page.route(path, async (r) => {
      await told
      await r.fulfill({ json })
    })
  }
  await page.goto('/')
  return answer
}

test('a post opened from a timeline is there at once', async ({ page }) => {
  const said = post('2', 'a public post')
  const answer = await start(page, [said], {
    '**/api/v1/statuses/2': said,
    '**/api/v1/statuses/2/context': { ancestors: [], descendants: [post('4', 'an answer', '2')] },
  })
  const main = page.locator('.page-frame')
  await main.getByText('a public post').click()
  await expect(page).toHaveURL(/\/@bob\/2$/)
  await expect(main.getByText('a public post')).toBeVisible()
  await expect(main.getByRole('status', { name: 'Loading' })).toHaveCount(0)
  answer()
  await expect(main.getByText('an answer')).toBeVisible()
})

// The post above it would otherwise come in over it and push it down.
test('a reply opened from a timeline is drawn with what it answers', async ({ page }) => {
  const reply = post('3', 'the reply', '2')
  const answer = await start(page, [reply], {
    '**/api/v1/statuses/3': reply,
    '**/api/v1/statuses/3/context': { ancestors: [post('2', 'the first post')], descendants: [] },
  })
  const main = page.locator('.page-frame')
  await main.getByText('the reply').click()
  await expect(page).toHaveURL(/\/@bob\/3$/)
  await expect(main.getByRole('status', { name: 'Loading' })).toHaveCount(1)
  await expect(main.getByText('the reply')).toHaveCount(0)
  answer()
  await expect(main.getByText('the first post')).toBeVisible()
  await expect(main.getByText('the reply')).toBeVisible()
})

test('a profile opened from a post is there at once', async ({ page }) => {
  const answer = await start(page, [post('2', 'a public post')], {
    '**/api/v1/accounts/lookup**': { ...bob, note: '<p>I am still Bob</p>' },
  })
  await page.locator('.page-frame [data-post]').getByRole('link', { name: 'Bob' }).first().click()
  await expect(page).toHaveURL(/\/@bob$/)
  await expect(page.getByRole('heading', { name: 'Bob', exact: true, level: 1 })).toBeVisible()
  await expect(page.getByText('I am Bob', { exact: true })).toBeVisible()
  answer()
  await expect(page.getByText('I am still Bob', { exact: true })).toBeVisible()
})
