import { expect, test, type Page } from '@playwright/test'

// On a phone a page opened slides in, and a profile grows out of the picture
// tapped for it (src/lib/page-change.ts).

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const person = (id: string, name: string) => ({
  id, username: name.toLowerCase(), acct: name.toLowerCase(), display_name: name, avatar: '', avatar_static: '', header: '',
  url: `https://example.com/@${name.toLowerCase()}`, note: '', emojis: [], fields: [], created_at: '2026-01-01T00:00:00Z',
  followers_count: 0, following_count: 0, statuses_count: 1,
})
const bob = person('2', 'Bob')
const post = (id: string) => ({
  id, uri: `https://example.com/s/${id}`, url: `https://example.com/@bob/${id}`, created_at: new Date().toISOString(),
  account: bob, content: `<p>post ${id}.</p>`, visibility: 'public', sensitive: false, spoiler_text: '',
  media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  reblog: null, poll: null, card: null, language: 'en', favourited: false, bookmarked: false,
})

type Change = { kind: string | undefined; before: number; after: number }
const changes = (page: Page) => page.evaluate(() => (window as unknown as { changes: Change[] }).changes)

async function open(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    // What the browser is asked to draw, and how many pictures it carries over.
    const seen: Change[] = []
    Object.assign(window, { changes: seen })
    const pictures = () => [...document.querySelectorAll<HTMLElement>('[data-slot="avatar"]')]
      .filter((el) => el.style.getPropertyValue('view-transition-name')).length
    const start = document.startViewTransition.bind(document)
    document.startViewTransition = ((update: () => Promise<void>) => {
      const change: Change = { kind: document.documentElement.dataset.pageChange, before: pictures(), after: 0 }
      return start(async () => {
        await update()
        change.after = pictures()
        seen.push(change)
      })
    }) as typeof document.startViewTransition
  })
  await page.route('**/api/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: { ...person('1', 'Alice'), source: { privacy: 'public' } } }))
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: bob }))
  await page.route('**/api/v1/accounts/2', (r) => r.fulfill({ json: bob }))
  await page.route('**/api/v1/statuses/*/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.route('**/api/v1/statuses/*', (r) => r.fulfill({ json: post(r.request().url().split('/').at(-1)!) }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    domain: 'community.example', title: 'Community', registrations: { enabled: false },
    configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
  } }))
  await page.route('**/api/v1/timelines/**', (r) =>
    r.fulfill({ json: Array.from({ length: 20 }, (_, i) => post(String(100 - i))) }))
  await page.goto('/')
  await expect(page.getByText('post 100.')).toBeVisible()
}
const settled = (page: Page) => expect(page.locator('html')).not.toHaveAttribute('data-page-change')

test('a picture tapped is carried into the profile, and back to where it was', async ({ page }) => {
  await open(page)
  await page.getByText('post 95.').scrollIntoViewIfNeeded()
  await page.locator('[data-post]', { hasText: 'post 95.' }).locator('[data-slot="avatar"]').first().click()
  await expect(page).toHaveURL(/\/@bob$/)
  await expect.poll(() => changes(page)).toEqual([{ kind: 'picture', before: 1, after: 1 }])
  await settled(page)

  await page.goBack()
  await expect(page.getByText('post 95.')).toBeInViewport()
  await expect.poll(() => changes(page)).toEqual([{ kind: 'picture', before: 1, after: 1 }, { kind: 'picture', before: 1, after: 1 }])
  await settled(page)
  // Nothing is left behind on either.
  await expect(page.locator('[style*="view-transition-name"]')).toHaveCount(0)
})

test('a post opened slides in, and out again going back', async ({ page }) => {
  await open(page)
  await page.getByText('post 100.').click()
  await expect(page).toHaveURL(/\/@bob\/100$/)
  await settled(page)
  await page.goBack()
  await expect(page.getByText('post 99.')).toBeVisible()
  await expect.poll(async () => (await changes(page)).map(({ kind }) => kind)).toEqual(['forward', 'back'])
})

test('from one tab to another nothing slides', async ({ page }) => {
  await open(page)
  await page.getByRole('link', { name: 'Notifications' }).first().click()
  await expect(page).toHaveURL(/\/notifications$/)
  await page.goBack()
  await expect(page.getByText('post 100.')).toBeVisible()
  expect(await changes(page)).toEqual([])
})

test('a page asked for while another slides in is the one that stays', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    const go = (detail: string) => window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail }))
    go('/@bob/100')
    go('/@bob')
  })
  await expect(page).toHaveURL(/\/@bob$/)
  await expect(page.locator('[data-profile-picture]')).toBeVisible()
  await settled(page)
})

test('with less motion asked for, pages just change', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page)
  await page.getByText('post 100.').click()
  await expect(page).toHaveURL(/\/@bob\/100$/)
  expect(await changes(page)).toEqual([])
})

test.describe('on a computer', () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false })
  test('pages just change', async ({ page }) => {
    await open(page)
    await page.locator('[data-post]').first().locator('[data-slot="avatar"]').first().click()
    await expect(page).toHaveURL(/\/@bob$/)
    expect(await changes(page)).toEqual([])
  })
})
