import { expect, test, type Page } from '@playwright/test'

// A list that has run out says so, but for one too short to scroll, all of
// which is seen: that goes on by itself until it fills the window or ends.

const bob = { id: '3', username: 'bob', acct: 'bob', display_name: 'Bob', avatar: '', avatar_static: '', url: 'https://example.invalid/@bob', emojis: [], fields: [] }

async function signedIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: { ...bob, id: '1', acct: 'alice', username: 'alice', source: { privacy: 'public' } } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: { domain: 'example.invalid', title: 'Example', configuration: {}, registrations: { enabled: false } } }))
}

const end = (page: Page) => page.getByText('End', { exact: true })

test('a short list of messages goes on to its end, and says so only where there is anything to scroll', async ({ page }) => {
  await signedIn(page)
  const asked: string[] = []
  await page.route(/\/api\/eunha\/v1\/chats(\?|$)/, (r) => {
    const url = new URL(r.request().url())
    const max = url.searchParams.get('max_id')
    asked.push(max ?? 'first')
    if (max === '1') return r.fulfill({ json: [] })
    const id = max === '2' ? '1' : '2'
    url.searchParams.set('max_id', id)
    return r.fulfill({
      json: [{ id, unread: false, accounts: [{ ...bob, id: `3${id}`, display_name: `Bob ${id}`, acct: `bob${id}` }], account_ids: [{ ...bob.id, id: `3${id}`.id, display_name: `Bob ${id}`.id, acct: `bob${id}` }.id], last_status: null }],
      headers: { Link: `<${url}>; rel="next"` },
    })
  })
  await page.goto('/messages')
  await expect(page.getByText('Bob 1')).toBeVisible()
  await expect.poll(() => asked.filter((max) => max === '1')).toHaveLength(1)
  await expect(end(page)).toBeHidden()
  await page.setViewportSize({ width: 1280, height: 120 })
  await expect(end(page)).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(end(page)).toBeHidden()
})

test('a page that fails is not asked for in a loop', async ({ page }) => {
  await signedIn(page)
  let failed = 0
  await page.route(/\/api\/eunha\/v1\/chats(\?|$)/, (r) => {
    const url = new URL(r.request().url())
    if (url.searchParams.has('max_id')) {
      failed++
      return r.fulfill({ status: 422, json: { error: 'No' } })
    }
    url.searchParams.set('max_id', '2')
    return r.fulfill({
      json: [{ id: '2', unread: false, accounts: [bob], account_ids: [bob.id], last_status: null }],
      headers: { Link: `<${url}>; rel="next"` },
    })
  })
  await page.goto('/messages')
  await expect.poll(() => failed).toBe(1)
  await page.waitForTimeout(500)
  expect(failed).toBe(1)
  await expect(end(page)).toHaveCount(0)
})

// The pages before it are walked again, as a paginator that failed has ended,
// and nothing of them is drawn twice.
test('a page that failed can be asked for again, where the list stopped', async ({ page }) => {
  await signedIn(page)
  let down = true
  await page.route(/\/api\/eunha\/v1\/chats(\?|$)/, (r) => {
    const url = new URL(r.request().url())
    const max = url.searchParams.get('max_id')
    if (max === '1') return r.fulfill({ json: [] })
    if (max === '2' && down) return r.fulfill({ status: 422, json: { error: 'No' } })
    const id = max === '2' ? '1' : '2'
    url.searchParams.set('max_id', id)
    return r.fulfill({
      json: [{ id, unread: false, accounts: [{ ...bob, id: `3${id}`, display_name: `Bob ${id}`, acct: `bob${id}` }], account_ids: [{ ...bob.id, id: `3${id}`.id, display_name: `Bob ${id}`.id, acct: `bob${id}` }.id], last_status: null }],
      headers: { Link: `<${url}>; rel="next"` },
    })
  })
  await page.goto('/messages')
  await expect(page.getByText('Could not load more.')).toBeVisible()
  down = false
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByText('Bob 1')).toBeVisible()
  await expect(page.getByText('Bob 2')).toHaveCount(1)
  await expect(page.getByText('Could not load more.')).toHaveCount(0)
})

test('an empty list has no end to speak of', async ({ page }) => {
  await signedIn(page)
  await page.goto('/messages')
  await expect(page.getByText('No messages yet.')).toBeVisible()
  await expect(end(page)).toHaveCount(0)
})
