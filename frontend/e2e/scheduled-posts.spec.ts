import { expect, test, type Page } from '@playwright/test'

// Scheduling a post from the composer, and the page of posts waiting to go
// out. Every request is stubbed.
const me = {
  id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', note: '',
  url: 'https://example.invalid/@alice', uri: 'https://example.invalid/users/alice',
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 0,
  created_at: '2026-01-01T00:00:00.000Z', last_status_at: null, locked: false, bot: false, group: false,
}

async function signedIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...me, source: { privacy: 'public' } } }),
  )
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
}

const local = (date: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const scheduled = (id: string, text: string, at: Date) => ({
  id,
  scheduled_at: at.toISOString(),
  params: {
    text, visibility: 'public', spoiler_text: null, sensitive: null, in_reply_to_id: null,
    media_ids: null, application_id: '1', poll: null, idempotency: null, with_rate_limit: false,
    scheduled_at: null, language: null,
  },
  media_attachments: [],
})

test('a post scheduled from the composer is sent with its time, not published', async ({ page }) => {
  await signedIn(page)
  let sent: Record<string, unknown> | null = null
  const at = new Date(Date.now() + 2 * 60 * 60 * 1000)
  at.setSeconds(0, 0)
  await page.route('**/api/v1/statuses', async (route) => {
    sent = route.request().postDataJSON()
    await route.fulfill({ json: scheduled('5', 'later', at) })
  })

  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('textbox').fill('later')
  await page.getByRole('button', { name: 'Schedule post' }).click()

  // Too soon is refused before anything is sent.
  await page.getByTestId('schedule-at').fill(local(new Date(Date.now() + 60 * 1000)))
  await expect(page.getByText('A post can be scheduled at least five minutes ahead.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Set time' })).toBeDisabled()

  await page.getByTestId('schedule-at').fill(local(at))
  await page.getByRole('button', { name: 'Set time' }).click()
  await expect(page.getByTestId('compose-scheduled')).toContainText('Will be posted')

  await page.getByRole('button', { name: 'Schedule', exact: true }).click()
  await expect.poll(() => sent).toMatchObject({ status: 'later', scheduled_at: at.toISOString() })
  await expect(page.getByText(/^Scheduled for /)).toBeVisible()
})

// Only the button used to keep the time, and the post then went out at once.
test('a time that was picked stays when its popover is closed', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('textbox').fill('later')
  await page.getByRole('button', { name: 'Schedule post' }).click()
  await page.getByTestId('schedule-at').fill(local(new Date(Date.now() + 2 * 60 * 60 * 1000)))
  await page.getByRole('heading', { name: 'New post' }).click()
  await expect(page.getByTestId('schedule-at')).toHaveCount(0)
  await expect(page.getByTestId('compose-scheduled')).toContainText('Will be posted')
  await expect(page.getByRole('button', { name: 'Schedule', exact: true })).toBeVisible()
})

test('a scheduled post can be moved to another time or cancelled', async ({ page }) => {
  await signedIn(page)
  const soon = new Date(Date.now() + 60 * 60 * 1000)
  const later = new Date(Date.now() + 3 * 60 * 60 * 1000)
  later.setSeconds(0, 0)
  const calls: string[] = []
  await page.route('**/api/v1/scheduled_statuses**', async (route) => {
    const request = route.request()
    if (request.method() === 'GET') {
      await route.fulfill({ json: [scheduled('5', 'first thing', soon), scheduled('6', 'second thing', later)] })
      return
    }
    calls.push(`${request.method()} ${new URL(request.url()).pathname}`)
    if (request.method() === 'PUT') {
      const body = request.postDataJSON() as { scheduled_at: string }
      await route.fulfill({ json: scheduled('5', 'first thing', new Date(body.scheduled_at)) })
    } else {
      await route.fulfill({ json: {} })
    }
  })

  await page.goto('/scheduled')
  const posts = page.getByTestId('scheduled-post')
  await expect(posts).toHaveCount(2)
  await expect(posts.first()).toContainText('first thing')

  await posts.first().getByRole('button', { name: 'Change time' }).click()
  const moved = new Date(Date.now() + 5 * 60 * 60 * 1000)
  moved.setSeconds(0, 0)
  await posts.first().getByLabel('Post at').fill(local(moved))
  await posts.first().getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => calls).toEqual(['PUT /api/v1/scheduled_statuses/5'])
  // Moved past the other one, it is listed after it.
  await expect(posts.last()).toContainText('first thing')

  await posts.first().getByRole('button', { name: 'Cancel post' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel post' }).click()
  await expect.poll(() => calls).toEqual([
    'PUT /api/v1/scheduled_statuses/5',
    'DELETE /api/v1/scheduled_statuses/6',
  ])
  await expect(posts).toHaveCount(1)
})
