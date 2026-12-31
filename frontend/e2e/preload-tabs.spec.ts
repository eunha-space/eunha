import { expect, test, type Page } from '@playwright/test'

// What the tabs open on is fetched before they are opened (preload-tabs.ts).

const person = (id: string, acct: string) => ({
  id, username: acct, acct, display_name: acct, note: '', url: `https://example.invalid/@${acct}`,
  uri: `https://example.invalid/users/${acct}`, avatar: '', avatar_static: '', header: '', header_static: '',
  followers_count: 0, following_count: 9, statuses_count: 0, created_at: '2026-01-01T00:00:00.000Z',
  last_status_at: null, emojis: [], fields: [], locked: false, bot: false, group: false,
})
const post = (id: string, visibility = 'public') => ({
  id, uri: `https://example.invalid/s/${id}`, url: `https://example.invalid/@bob/${id}`,
  created_at: '2026-01-01T00:00:00.000Z', account: person('2', 'bob'), content: `<p>post ${id}.</p>`,
  visibility, sensitive: false, spoiler_text: '', media_attachments: [], mentions: [], tags: [], emojis: [],
  reblogs_count: 0, favourites_count: 0, replies_count: 0, reblog: null, poll: null, card: null, language: 'en',
  in_reply_to_id: null, in_reply_to_account_id: null, edited_at: null,
})

const NOTIFICATIONS = '/api/v1/notifications'
const CHATS = '/api/eunha/v1/chats'
const TRENDS = '/api/v1/trends/statuses'

async function start(page: Page, path: string) {
  const asked: string[] = []
  let held = false
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/**', (route) => {
    const { pathname, searchParams } = new URL(route.request().url())
    // Not the pages after a list's first.
    if (!searchParams.has('max_id')) asked.push(`${route.request().method()} ${pathname}`)
    // Never answered.
    if (held) return
    if (pathname.endsWith('/verify_credentials')) {
      return route.fulfill({ json: { ...person('1', 'alice'), source: { privacy: 'public' } } })
    }
    if (pathname === NOTIFICATIONS) {
      return route.fulfill({
        json: [{ id: '5', type: 'mention', created_at: '2026-01-01T00:00:00.000Z', account: person('2', 'bob'), status: post('31') }],
      })
    }
    if (pathname === CHATS) {
      return route.fulfill({
        json: [{ id: '6', unread: true, accounts: [person('2', 'bob')], account_ids: [person('2'.id, 'bob').id], last_status: post('32', 'direct') }],
      })
    }
    if (pathname === TRENDS) return route.fulfill({ json: ['41', '42', '43', '44', '45'].map((id) => post(id)) })
    if (pathname.endsWith('/unread_count')) return route.fulfill({ json: { count: 1 } })
    if (/\/api\/v1\/statuses\/\d+$/.test(pathname)) return route.fulfill({ json: post('31') })
    if (pathname.endsWith('/context')) return route.fulfill({ json: { ancestors: [], descendants: [] } })
    if (pathname.endsWith('/instance')) return route.fulfill({ status: 404, json: {} })
    return route.fulfill({ json: [] })
  })
  await page.goto(path)
  return {
    asked,
    times: (path: string) => asked.filter((each) => each === `GET ${path}`).length,
    hold: () => { held = true },
  }
}

const goTo = (page: Page, path: string) =>
  page.evaluate((to) => {
    history.pushState({}, '', to)
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }))
  }, path)

test('each tab has something to show the first time it is opened', async ({ page }) => {
  const { asked, times, hold } = await start(page, '/')
  // Explore asks which of its tabs to open on, and then for what is in it.
  await expect.poll(() => times(TRENDS), { timeout: 15_000 }).toBe(2)
  await page.waitForLoadState('networkidle')
  // Fetched, not read.
  expect(asked.filter((each) => each.startsWith('POST'))).toEqual([])

  hold()
  await goTo(page, '/notifications')
  await expect(page.getByText('post 31.')).toBeVisible()
  await goTo(page, '/messages')
  await expect(page.getByText('post 32.')).toBeVisible()
  await goTo(page, '/explore')
  await expect(page.getByText('post 41.')).toBeVisible()
})

test('the tab the page starts on is not fetched again', async ({ page }) => {
  const { times } = await start(page, '/notifications')
  await expect.poll(() => times(TRENDS), { timeout: 15_000 }).toBe(2)
  expect(times(NOTIFICATIONS)).toBe(1)
})

test('a post opened in a tab of its own does not fetch them', async ({ page }) => {
  const { times } = await start(page, '/@bob/31')
  await expect(page.getByText('post 31.').first()).toBeVisible()
  // Past the longest it waits to begin (lib/lazy-page.ts).
  await page.waitForTimeout(11_000)
  expect([times(NOTIFICATIONS), times(CHATS), times(TRENDS)]).toEqual([0, 0, 0])
})
