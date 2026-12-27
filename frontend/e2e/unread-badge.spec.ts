import { expect, test, type WebSocketRoute } from '@playwright/test'

// The badge is only useful if it clears, and it clears because the
// notifications page moves the marker the server counts from. So the test that
// matters is not "a number appears" but "reading moves the marker" — without
// that write the count would only ever grow.
test('the notification badge shows a count, and reading marks the timeline', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })

  let marked: Record<string, unknown> | null = null
  let unread = 3

  await page.route('**/api/v1/markers', async (route) => {
    if (route.request().method() === 'POST') {
      marked = route.request().postDataJSON()
      unread = 0
      await route.fulfill({ json: {} })
      return
    }
    await route.fulfill({ json: {} })
  })
  await page.route('**/api/v1/timelines/public**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications**', (r) =>
    r.fulfill({
      json: [
        {
          id: '42',
          type: 'follow',
          created_at: '2026-01-01T00:00:00.000Z',
          account: {
            id: '3',
            username: 'bob',
            acct: 'bob',
            display_name: 'Bob',
            note: '',
            url: 'https://example.invalid/@bob',
            uri: 'https://example.invalid/users/bob',
            avatar: '',
            avatar_static: '',
            header: '',
            header_static: '',
            followers_count: 0,
            following_count: 0,
            statuses_count: 0,
            created_at: '2026-01-01T00:00:00.000Z',
            last_status_at: null,
            emojis: [],
            fields: [],
            locked: false,
            bot: false,
            group: false,
          },
        },
      ],
    }),
  )

  // Registered last so it wins over the broad notifications route above:
  // Playwright matches routes newest-first.
  await page.route('**/api/v1/notifications/unread_count**', (r) =>
    r.fulfill({ json: { count: unread } }),
  )

  await page.goto('/local')
  await expect(page.getByLabel('3 unread').first()).toBeVisible()

  await page.getByRole('link', { name: 'Notifications' }).first().click()
  await expect(page.getByText('followed you')).toBeVisible()

  // The marker is moved to the newest notification on screen.
  await expect.poll(() => marked).toEqual({ notifications: { last_read_id: '42' } })
  await expect(page.getByLabel(/unread/)).toHaveCount(0)
})


test('notification count survives a remount and a failed refresh', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/timelines/**', r => r.fulfill({ json: [] }))
  await page.route('**/api/v1/invites', r => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications/unread_count**', r => r.fulfill({ json: { count: 3 } }))
  await page.clock.install()
  await page.goto('/local')
  const badge = page.locator('aside').getByLabel('3 unread')
  await expect(badge).toBeVisible()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/v1/notifications/unread_count**', async r => {
    await held
    await r.fulfill({ status: 500 })
  })
  // A count a few seconds old stands in for a new one; past that, the next
  // page asks again.
  await page.clock.fastForward(11_000)
  const refresh = page.waitForRequest('**/api/v1/notifications/unread_count**')
  await page.locator('aside').getByRole('link', { name: 'Explore', exact: true }).click()
  await refresh
  await expect(badge).toBeVisible()
  const failed = page.waitForResponse(r => r.url().includes('/notifications/unread_count') && r.status() === 500)
  release()
  await failed
  await expect(badge).toBeVisible()
})

test('a hidden tab does not poll, and catches up once it is looked at', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    let hidden = false
    Object.defineProperty(document, 'hidden', { get: () => hidden })
    Object.assign(window, { setHidden(value: boolean) {
      hidden = value
      document.dispatchEvent(new Event('visibilitychange'))
    } })
  })
  let asked = 0
  let count = 1
  await page.route('**/api/v1/timelines/**', r => r.fulfill({ json: [] }))
  await page.route('**/api/v1/invites', r => r.fulfill({ json: [] }))
  await page.route('**/api/eunha/v1/chats/unread_count', r => {
    asked++
    return r.fulfill({ json: { count } })
  })
  await page.route('**/api/v1/notifications/unread_count**', r => r.fulfill({ json: { count: 0 } }))
  await page.clock.install()
  await page.goto('/local')
  await expect(page.locator('aside').getByLabel('1 unread')).toBeVisible()
  const setHidden = (value: boolean) =>
    page.evaluate((v) => (window as unknown as { setHidden(v: boolean): void }).setHidden(v), value)

  await setHidden(true)
  const before = asked
  count = 2
  await page.clock.runFor(180_000)
  expect(asked).toBe(before)

  await setHidden(false)
  await expect(page.locator('aside').getByLabel('2 unread')).toBeVisible()
})

test('direct messages badge Messages, and stay out of the notifications', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  const asked: string[] = []
  await page.route('**/api/v1/timelines/**', r => r.fulfill({ json: [] }))
  await page.route('**/api/v1/invites', r => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications/unread_count**', r => {
    asked.push(new URL(r.request().url()).search)
    return r.fulfill({ json: { count: 0 } })
  })
  await page.route('**/api/eunha/v1/chats/unread_count', r => r.fulfill({ json: { count: 1 } }))
  await page.goto('/local')
  await expect(page.locator('aside').getByLabel('1 unread')).toBeVisible()
  await expect.poll(() => asked.some((q) => decodeURIComponent(q).includes('exclude_visibilities[]=direct'))).toBe(true)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  // A phone has no rail, and the menu's badges are behind a button, so the
  // tab bar at the foot of the screen is where a new notification shows. It
  // has to move when one streams in, not at the next minute's poll, and clear
  // once the notifications are read.
  test('the tab bar shows unread notifications live, and clears once read', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
      localStorage.setItem('eunha:active-account', '1')
    })
    const sockets: WebSocketRoute[] = []
    await page.routeWebSocket(/\/api\/v1\/streaming/, (ws) => {
      ws.onMessage((message) => {
        const data = JSON.parse(String(message))
        if (data.type === 'subscribe' && data.stream === 'user:notification') sockets.push(ws)
      })
    })

    let unread = 0
    let marked: Record<string, unknown> | null = null
    const follow = {
      id: '42',
      type: 'follow',
      created_at: '2026-01-01T00:00:00.000Z',
      account: {
        id: '3', username: 'bob', acct: 'bob', display_name: 'Bob', note: '',
        url: 'https://example.invalid/@bob', uri: 'https://example.invalid/users/bob',
        avatar: '', avatar_static: '', header: '', header_static: '',
        followers_count: 0, following_count: 0, statuses_count: 0,
        created_at: '2026-01-01T00:00:00.000Z', last_status_at: null,
        emojis: [], fields: [], locked: false, bot: false, group: false,
      },
    }
    await page.route('**/api/v1/markers', async (route) => {
      if (route.request().method() === 'POST') {
        marked = route.request().postDataJSON()
        unread = 0
      }
      await route.fulfill({ json: {} })
    })
    await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/v1/notifications**', (r) => r.fulfill({ json: [follow] }))
    await page.route('**/api/v1/notifications/unread_count**', (r) =>
      r.fulfill({ json: { count: unread } }),
    )

    await page.goto('/local')
    const tabs = page.locator('nav.tab-bar')
    await expect(tabs.getByRole('link', { name: 'Notifications' })).toBeVisible()
    await expect(tabs.getByLabel(/unread/)).toHaveCount(0)

    // The page ends above the bar rather than under it.
    const room = await page.evaluate(() => ({
      bar: document.querySelector('nav.tab-bar')!.getBoundingClientRect().height,
      padding: parseFloat(getComputedStyle(document.querySelector('.page-frame')!).paddingBottom),
    }))
    expect(room.padding).toBeGreaterThanOrEqual(room.bar)

    // One arrives on the stream: the badge appears without a page change.
    await expect.poll(() => sockets.length).toBeGreaterThan(0)
    unread = 2
    for (const ws of sockets) {
      ws.send(JSON.stringify({ stream: ['user:notification'], event: 'notification', payload: JSON.stringify(follow) }))
    }
    await expect(tabs.getByLabel('2 unread')).toBeVisible()

    // Reading them moves the marker, and the badge goes.
    await tabs.getByRole('link', { name: 'Notifications' }).click()
    await expect(page.getByText('followed you')).toBeVisible()
    await expect.poll(() => marked).toEqual({ notifications: { last_read_id: '42' } })
    await expect(tabs.getByLabel(/unread/)).toHaveCount(0)
    await expect(tabs.getByRole('link', { name: 'Notifications' })).toHaveAttribute('aria-current', 'page')
  })
})
