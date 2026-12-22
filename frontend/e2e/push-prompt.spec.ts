import { expect, test, type Page } from '@playwright/test'

// Turn on notifications, offered on the Notifications page.

const setUp = async (page: Page, { key = 'test-key', permission = 'default', answer = 'granted', title = 'Community' } = {}) => {
  await page.addInitScript(({ permission, answer }) => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    // The browser's side of web push: a real one needs a push service.
    let subscription: object | null = null
    const registration = {
      active: {},
      pushManager: {
        getSubscription: async () => subscription,
        subscribe: async () => (subscription = {
          endpoint: 'https://push.example/1',
          toJSON: () => ({ endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } }),
          unsubscribe: async () => { subscription = null; return true },
        }),
      },
    }
    Object.defineProperty(navigator, 'serviceWorker', { value: {
      getRegistration: async () => registration,
      register: async () => registration,
    } })
    const state = window as unknown as { asked: number }
    state.asked = 0
    Object.defineProperty(Notification, 'permission', { get: () => permission })
    Notification.requestPermission = async () => {
      state.asked += 1
      permission = answer
      return answer as NotificationPermission
    }
  }, { permission, answer })
  await page.route('**/api/v1/markers', (r) => r.fulfill({ json: {} }))
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/eunha/v1/preferences/push_key', (r) => r.fulfill({ json: { public_key: key } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    domain: 'community.example', title, registrations: { enabled: false },
    configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
  } }))
  const made: unknown[] = []
  await page.route('**/api/v1/push/subscription', (r) => {
    if (r.request().method() === 'POST') made.push(r.request().postDataJSON())
    if (r.request().method() === 'DELETE') made.pop()
    return made.length
      ? r.fulfill({ json: { endpoint: 'https://push.example/1', alerts: { mention: true }, policy: 'all' } })
      : r.fulfill({ status: 404, json: {} })
  })
  return made
}

const offer = (page: Page) => page.getByRole('region', { name: 'Turn on notifications' })
const asked = (page: Page) => page.evaluate(() => (window as unknown as { asked: number }).asked)
// The page has settled with nothing offered.
const expectNoOffer = async (page: Page) => {
  await expect(page.getByText('No notifications yet.')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await expect(offer(page)).toHaveCount(0)
}

test('one press turns notifications on, and nothing is asked before it', async ({ page }) => {
  const made = await setUp(page)
  await page.goto('/notifications')
  await expect(offer(page)).toContainText('even when Community is closed')
  expect(await asked(page)).toBe(0)
  await offer(page).getByRole('button', { name: 'Turn on notifications' }).click()
  await expect(page.getByText('Notifications are on')).toBeVisible()
  await expect(offer(page)).toHaveCount(0)
  expect(await asked(page)).toBe(1)
  expect(made).toMatchObject([{ subscription: { endpoint: 'https://push.example/1' }, data: { alerts: { mention: true } } }])
})

test('the empty list says so in the middle, as the end of a list does', async ({ page }) => {
  await setUp(page)
  await page.goto('/notifications')
  await expect(page.getByText('No notifications yet.')).toHaveCSS('text-align', 'center')
})

test('a dismissed offer stays away', async ({ page }) => {
  await setUp(page)
  await page.goto('/notifications')
  await offer(page).getByRole('button', { name: 'Dismiss' }).click()
  await expect(offer(page)).toHaveCount(0)
  await page.reload()
  await expectNoOffer(page)
})

test('turning notifications off in Settings puts the offer away', async ({ page }) => {
  await setUp(page)
  await page.goto('/settings/preferences/notifications')
  await page.getByRole('button', { name: 'Enable on this browser' }).click()
  await page.getByRole('button', { name: 'Disable on this browser' }).click()
  await expect(page.getByRole('button', { name: 'Enable on this browser' })).toBeVisible()
  await page.goto('/notifications')
  await expectNoOffer(page)
})

test('a refusal takes the offer away', async ({ page }) => {
  const made = await setUp(page, { answer: 'denied' })
  await page.goto('/notifications')
  await offer(page).getByRole('button', { name: 'Turn on notifications' }).click()
  await expect(page.getByText('Browser notification permission was declined')).toBeVisible()
  await expect(offer(page)).toHaveCount(0)
  expect(made).toEqual([])
})

test('nothing is offered where the browser has refused', async ({ page }) => {
  await setUp(page, { permission: 'denied' })
  await page.goto('/notifications')
  await expectNoOffer(page)
})

test('nothing is offered without a Web Push key', async ({ page }) => {
  await setUp(page, { key: '' })
  await page.goto('/notifications')
  await expectNoOffer(page)
})

// 이 after a consonant and 가 after a vowel; both where the spelling does not
// say how the name ends.
test.describe('in Korean', () => {
  test.use({ locale: 'ko-KR' })

  for (const [title, text] of [
    ['은하 마을', '은하 마을이 닫혀'],
    ['은하', '은하가 닫혀'],
    ['우리 (서울)', '우리 (서울)이 닫혀'],
    ['Mastodon', 'Mastodon이 닫혀'],
    ['eunha', 'eunha가 닫혀'],
    ['모임 2', '모임 2가 닫혀'],
    ['Space', 'Space이(가) 닫혀'],
  ]) {
    test(`the instance's name takes its particle: ${title}`, async ({ page }) => {
      await setUp(page, { title })
      await page.goto('/notifications')
      await expect(page.getByRole('region', { name: '알림 켜기' })).toContainText(`${text} 있을 때도`)
      if (title !== '은하 마을') return
      await page.goto('/settings/preferences/notifications')
      await expect(page.getByText('은하 마을이 닫혀 있을 때도 이 계정의 알림을 받습니다.')).toBeVisible()
    })
  }
})

test.describe('in a tab on an iPhone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  })

  test('the offer explains Add to Home Screen', async ({ page }) => {
    await setUp(page)
    await page.addInitScript(() => { delete (window as { PushManager?: unknown }).PushManager })
    await page.goto('/notifications')
    await expect(offer(page)).toContainText('add Community to your Home Screen')
    await offer(page).getByRole('button', { name: 'Show me how' }).click()
    await expect(page.getByRole('dialog', { name: 'Add to Home Screen' })).toBeVisible()
    expect(await asked(page)).toBe(0)
  })
})
