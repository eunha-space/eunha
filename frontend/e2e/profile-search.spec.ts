import { expect, test, type Page } from '@playwright/test'

const account = (id: string, acct: string, more = {}) => ({
  id, username: acct.split('@')[0], acct, display_name: acct.split('@')[0], note: '',
  url: `https://remote.example/@${acct}`, uri: `https://remote.example/users/${acct}`,
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 1, last_status_at: null,
  created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
  discoverable: true, indexable: true, ...more,
})
const me = account('1', 'alice')
const bob = account('2', 'bob')

const post = (id: string, content: string) => ({
  id, account: bob, content: `<p>${content}</p>`, created_at: '2026-01-01T00:00:00Z',
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: `https://remote.example/users/bob/statuses/${id}`, url: `https://remote.example/@bob/${id}`,
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
  media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null,
  poll: null, quote: null,
})

/** Serves `owner`'s profile and `found` for a first page of a search, and
 *  returns the searches made. */
async function serve(page: Page, { owner = bob, found = [post('20', 'A post about tea')], signedIn = true } = {}) {
  const searches: URLSearchParams[] = []
  if (signedIn) {
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
      localStorage.setItem('eunha:active-account', '1')
    })
  }
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...me, source: { privacy: 'public' } } }),
  )
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: owner }))
  await page.route('**/api/v1/accounts/*/statuses**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/search**', (r) => {
    const params = new URL(r.request().url()).searchParams
    searches.push(params)
    return r.fulfill({ json: { accounts: [], hashtags: [], statuses: params.has('max_id') ? [] : found } })
  })
  return searches
}

test('a profile leads to a search of its own posts, and Back to the profile', async ({ page }) => {
  const searches = await serve(page)
  await page.goto('/@bob')
  await page.getByRole('link', { name: 'Search @bob’s posts' }).click()
  await expect(page).toHaveURL(/\/@bob\/search$/)

  const box = page.getByRole('searchbox', { name: 'Search @bob’s posts' })
  await expect(box).toBeFocused()
  await box.fill('green tea')
  await box.press('Enter')
  await expect(page.getByText('A post about tea')).toBeVisible()
  await expect(page).toHaveURL(/\/@bob\/search\?q=green(\+|%20)tea$/)
  expect(searches.length).toBeGreaterThan(0)
  for (const params of searches) {
    expect(params.get('q')).toBe('green tea')
    expect(params.get('type')).toBe('statuses')
    expect(params.get('account_id')).toBe('2')
  }

  await page.goBack()
  await expect(page).toHaveURL(/\/@bob$/)
})

test('a search of a profile says when it finds nothing', async ({ page }) => {
  await serve(page, { found: [] })
  await page.goto('/@bob/search?q=tea')
  await expect(page.getByText('No results for “tea”.')).toBeVisible()
  await expect(page.getByText('hasn’t opted in to post search')).toHaveCount(0)
})

test('the search says that someone has not opted in to it, and where the rest of their posts are', async ({ page }) => {
  await serve(page, { owner: account('2', 'bob@remote.example', { indexable: false }), found: [] })
  await page.goto('/@bob@remote.example/search?q=tea')
  await expect(page.getByText('@bob@remote.example hasn’t opted in to post search')).toBeVisible()
  await expect(page.getByRole('link', { name: 'See more posts on remote.example' })).toBeVisible()
})

test('a visitor is offered no search of a profile, and is asked to sign in at its address', async ({ page }) => {
  const searches = await serve(page, { signedIn: false })
  await page.goto('/@bob')
  await expect(page.getByRole('heading', { name: 'bob', level: 1 })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Search @bob’s posts' })).toHaveCount(0)
  await page.goto('/@bob/search?q=tea')
  await expect(page.getByText('Sign in to see this page.')).toBeVisible()
  expect(searches).toHaveLength(0)
})
