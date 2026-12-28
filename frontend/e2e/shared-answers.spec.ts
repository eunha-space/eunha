import { expect, test, type BrowserContext } from '@playwright/test'

// Every tab asked again for what the navigation shows, and a dozen opened from
// a list used up the 300 requests a token has in five minutes.

const alice = {
  id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', note: '', url: 'https://example.invalid/@alice',
  avatar: '/missing.png', avatar_static: '/missing.png', header: '/missing.png', header_static: '/missing.png',
  followers_count: 0, following_count: 0, statuses_count: 0, created_at: '2026-08-12T00:00:00.000Z',
  emojis: [], fields: [], source: { note: '', fields: [], privacy: 'public', sensitive: false, follow_requests_count: 0 },
}

const SHARED = [
  '/api/v1/lists',
  '/api/v1/followed_tags',
  '/api/v1/invites',
  '/api/v1/scheduled_statuses',
  '/api/v1/notifications/unread_count',
  '/api/eunha/v1/chats/unread_count',
  '/api/eunha/v1/terms_of_service/interstitial',
]

async function serve(context: BrowserContext, failing: string[] = []) {
  const asked: string[] = []
  await context.addInitScript(() => {
    if (localStorage.getItem('eunha:accounts')) return
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await context.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    asked.push(path)
    if (failing.includes(path)) return route.fulfill({ status: 429, json: { error: 'Too many requests' } })
    if (path.endsWith('/verify_credentials')) return route.fulfill({ json: alice })
    if (path === '/api/v1/lists') return route.fulfill({ json: [{ id: '7', title: 'Neighbours', replies_policy: 'list', exclusive: false }] })
    if (path.endsWith('/unread_count')) return route.fulfill({ json: { count: 3 } })
    if (path.endsWith('/interstitial')) return route.fulfill({ json: { terms_of_service: null } })
    if (path === '/api/eunha/v1/preferences') return route.fulfill({ json: {} })
    if (path.endsWith('/instance')) return route.fulfill({ status: 404, json: {} })
    return route.fulfill({ json: [] })
  })
  const times = (path: string) => asked.filter((p) => p === path).length
  return { asked, times }
}

test('another tab starts from what this one was told, and a reload asks again', async ({ context, page }) => {
  const { asked, times } = await serve(context)
  await page.goto('/explore')
  for (const path of SHARED) await expect.poll(() => times(path), path).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')

  asked.length = 0
  const other = await context.newPage()
  await other.goto('/explore')
  await expect(other.getByRole('link', { name: 'Neighbours' }).first()).toBeVisible()
  await other.waitForLoadState('networkidle')
  expect(asked.filter((path) => SHARED.includes(path))).toEqual([])

  await other.reload()
  for (const path of SHARED) await expect.poll(() => times(path), path).toBeGreaterThan(0)
})

test('a refused request is not taken for an answer by another tab', async ({ context, page }) => {
  const failing = ['/api/v1/lists']
  const { times } = await serve(context, failing)
  await page.goto('/explore')
  await expect.poll(() => times('/api/v1/lists')).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')

  failing.length = 0
  const other = await context.newPage()
  await other.goto('/explore')
  await expect(other.getByRole('link', { name: 'Neighbours' }).first()).toBeVisible()
})
