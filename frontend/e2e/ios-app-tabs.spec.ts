import { devices, expect, test, type Page } from '@playwright/test'

import { isStill } from './still-page.ts'

// The tabs of an app that draws the navigation (docs/operating/app-web-views.md):
// each keeps its pages, and where they were scrolled to, while another is open.

const { viewport, userAgent, hasTouch, isMobile, deviceScaleFactor } = devices['iPhone 13']
test.use({ viewport, userAgent, hasTouch, isMobile, deviceScaleFactor })

const person = (id: string, acct: string) => ({
  id, username: acct, acct, display_name: acct, note: '', url: `https://example.invalid/@${acct}`,
  uri: `https://example.invalid/users/${acct}`, avatar: '', avatar_static: '', header: '', header_static: '',
  followers_count: 0, following_count: 9, statuses_count: 0, created_at: '2026-01-01T00:00:00.000Z',
  last_status_at: null, emojis: [], fields: [], locked: false, bot: false, group: false,
})
const post = (id: number, word = 'post') => ({
  id: String(id), uri: `https://example.invalid/s/${id}`, url: `https://example.invalid/@bob/${id}`,
  created_at: '2026-01-01T00:00:00.000Z', account: person('2', 'bob'), content: `<p>${word} ${id}.</p>`,
  visibility: 'public', sensitive: false, spoiler_text: '', media_attachments: [], mentions: [], tags: [], emojis: [],
  reblogs_count: 0, favourites_count: 0, replies_count: 0, reblog: null, poll: null, card: null, language: 'en',
  in_reply_to_id: null, in_reply_to_account_id: null, edited_at: null,
})

async function start(page: Page, path = '/') {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    window.eunhaHost = { drawsNavigation: true }
    // The kinds of page change drawn (lib/page-change.ts).
    const kinds: string[] = []
    Object.assign(window, { kinds })
    new MutationObserver(() => {
      const kind = document.documentElement.dataset.pageChange
      if (kind) kinds.push(kind)
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-page-change'] })
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...person('1', 'alice'), source: { privacy: 'public' } } }))
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/conversations**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/timelines/home**', (r) => {
    const from = Number(new URL(r.request().url()).searchParams.get('max_id') ?? 101)
    return r.fulfill({ json: Array.from({ length: 20 }, (_, i) => post(from - 1 - i)) })
  })
  await page.route(/\/api\/v1\/statuses\/\d+$/, (r) => r.fulfill({ json: post(Number(r.request().url().split('/').at(-1))) }))
  await page.route('**/api/v1/statuses/*/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.goto(path)
}
const open = (page: Page, ...paths: string[]) =>
  page.evaluate((all) => {
    for (const path of all) {
      window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail: location.origin + path }))
    }
  }, paths)
const scrollY = (page: Page) => page.evaluate(() => window.scrollY)
const before = (page: Page) => page.evaluate(() => (history.state as { idx: number }).idx)
const kinds = (page: Page) => page.evaluate(() => (window as unknown as { kinds: string[] }).kinds)

/** Down the timeline, to a post well below the first screen. */
async function scrollDown(page: Page, word = 'post') {
  await expect(page.getByText(`${word} 100.`)).toBeVisible()
  await page.getByText(`${word} 88.`).scrollIntoViewIfNeeded()
  await expect.poll(() => scrollY(page)).toBeGreaterThan(300)
  // The page hears of it a frame later, and until then has not left the top.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  return scrollY(page)
}
const isBackAt = (page: Page, offset: number) =>
  expect.poll(async () => Math.abs((await scrollY(page)) - offset)).toBeLessThan(3)

test('a tab is where it was left', async ({ page }) => {
  await start(page)
  const offset = await scrollDown(page)
  await open(page, '/notifications')
  await expect(page).toHaveURL('/notifications')
  await open(page, '/')
  await expect(page).toHaveURL('/')
  await expect(page.getByText('post 88.')).toBeInViewport()
  await isBackAt(page, offset)
  expect(await before(page)).toBe(0)
})

// The address changes before the page is drawn, on a slow phone well before.
test('a tab come back to before the other is drawn is where it was left', async ({ page }) => {
  await start(page)
  const offset = await scrollDown(page)
  await page.evaluate(async () => {
    const go = (path: string) =>
      window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail: location.origin + path }))
    // Within the change of address itself, so that nothing is drawn between.
    await new Promise<void>((done) => {
      const replace = history.replaceState
      history.replaceState = function (...args) {
        replace.apply(this, args)
        if (location.pathname !== '/notifications') return
        history.replaceState = replace
        queueMicrotask(() => { go('/'); done() })
      }
      go('/notifications')
    })
  })
  await expect(page).toHaveURL('/')
  await isStill(page)
  await expect(page.getByText('post 88.')).toBeInViewport()
  await isBackAt(page, offset)
})

test('a page opened from a tab is there again, over the tab as it was', async ({ page }) => {
  await start(page)
  const offset = await scrollDown(page)
  await page.getByText('post 88.').click()
  await expect(page).toHaveURL('/@bob/88')
  await isStill(page)
  const drawn = await kinds(page)

  await open(page, '/messages')
  await expect(page).toHaveURL('/messages')
  expect(await before(page)).toBe(0)
  await open(page, '/')
  await expect(page).toHaveURL('/@bob/88')
  await expect(page.getByText('post 88.').first()).toBeVisible()
  // From one tab to another nothing slides.
  expect(await kinds(page)).toEqual(drawn)

  await page.goBack()
  await expect(page).toHaveURL('/')
  await isBackAt(page, offset)
  // The other tab is under neither.
  expect(await before(page)).toBe(0)
})

test('the tab open goes back to its own page, and then to its top', async ({ page }) => {
  await start(page)
  const offset = await scrollDown(page)
  await page.getByText('post 88.').click()
  await expect(page).toHaveURL('/@bob/88')
  await open(page, '/@bob/70')
  await expect(page).toHaveURL('/@bob/70')
  await isStill(page)

  await open(page, '/')
  await expect(page).toHaveURL('/')
  await isBackAt(page, offset)
  expect(await before(page)).toBe(0)
  await isStill(page)
  if (await page.evaluate(() => 'startViewTransition' in document)) expect((await kinds(page)).at(-1)).toBe('back')

  await open(page, '/')
  await expect.poll(() => scrollY(page)).toBe(0)
})

// The app's button is not on the page, so no touch tells the page that the
// reader has moved on from where it was left.
test('come back to and taken to its top at once, a tab stays there as what is new comes in', async ({ page }) => {
  await start(page)
  await scrollDown(page)
  const offset = await scrollY(page)
  await open(page, '/notifications')
  await expect(page).toHaveURL('/notifications')
  await open(page, '/')
  await expect(page).toHaveURL('/')
  await isBackAt(page, offset)
  await isStill(page)

  // Longer ones, once the page is at its top, make it taller again.
  let answer = () => {}
  const asked = new Promise<void>((done) => { answer = done })
  await page.route('**/api/v1/timelines/home**', async (r) => {
    await asked
    const from = Number(new URL(r.request().url()).searchParams.get('max_id') ?? 105)
    await r.fulfill({ json: Array.from({ length: 20 }, (_, i) => ({ ...post(from - 1 - i), content: `<p>post ${from - 1 - i}.</p><p>And more of it.</p>` })) })
  })
  await open(page, '/')
  await expect.poll(() => scrollY(page)).toBe(0)
  answer()
  await expect(page.getByText('post 104.')).toBeVisible()
  await isStill(page)
  expect(await scrollY(page)).toBe(0)
})

for (const [timeline, word] of [['/local', 'here'], ['/public', 'elsewhere']]) {
  test(`home asked for on ${timeline} goes to the top of that timeline`, async ({ page }) => {
    let newest = 101
    // The timelines beside the page's are drawn too, each with its own words.
    await page.route('**/api/v1/timelines/public**', (r) => {
      const query = new URL(r.request().url()).searchParams
      const from = Number(query.get('max_id') ?? newest)
      const its = query.get('local') === 'true' ? 'here' : 'elsewhere'
      return r.fulfill({ json: Array.from({ length: 20 }, (_, i) => post(from - 1 - i, its)) })
    })
    await start(page)
    await expect(page.getByText('post 100.')).toBeVisible()
    await open(page, timeline)
    await expect(page).toHaveURL(timeline)
    const offset = await scrollDown(page, word)

    // From a post opened there, back to where the timeline was left.
    await page.getByText(`${word} 88.`).click()
    await expect(page).toHaveURL('/@bob/88')
    await isStill(page)
    await open(page, '/')
    await expect(page).toHaveURL(timeline)
    await isBackAt(page, offset)
    await isStill(page)

    // On the timeline itself, to its top, with what is new.
    newest = 102
    await open(page, '/')
    await expect.poll(() => scrollY(page)).toBe(0)
    await expect(page.getByText(`${word} 101.`)).toBeVisible()
    await expect(page).toHaveURL(timeline)
    expect(await before(page)).toBe(0)
  })
}

test('from a post opened first, as from a notification, home comes as if under it', async ({ page }) => {
  await start(page, '/@bob/88')
  await expect(page.getByText('post 88.').first()).toBeVisible()
  await open(page, '/')
  await expect(page).toHaveURL('/')
  await expect(page.getByText('post 100.')).toBeVisible()
  expect(await before(page)).toBe(0)
  await isStill(page)
  if (await page.evaluate(() => 'startViewTransition' in document)) expect(await kinds(page)).toContain('back')
})

test('a tab a link led to is the one it leads into', async ({ page }) => {
  await start(page)
  await scrollDown(page)
  await page.getByText('post 88.').click()
  await expect(page).toHaveURL('/@bob/88')
  await page.evaluate(() => {
    const link = document.querySelector<HTMLAnchorElement>('a[href="/notifications"]')
    if (link) link.click()
    else window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail: '/notifications/mentions' }))
  })
  await expect(page).toHaveURL(/\/notifications/)
  await open(page, '/')
  await expect(page).toHaveURL('/@bob/88')
  await open(page, '/notifications')
  await expect(page).toHaveURL(/\/notifications/)
})

test('tabs turned to in a hurry each keep their place', async ({ page }) => {
  await start(page)
  await scrollDown(page)
  await page.getByText('post 88.').click()
  await expect(page).toHaveURL('/@bob/88')
  await isStill(page)
  await open(page, '/messages', '/notifications')
  await expect(page).toHaveURL('/notifications')
  expect(await before(page)).toBe(0)
  await open(page, '/messages', '/')
  await expect(page).toHaveURL('/@bob/88')
  expect(await before(page)).toBe(1)
})

test('left at its top, a tab shows what is new', async ({ page }) => {
  await start(page)
  await expect(page.getByText('post 100.')).toBeVisible()
  await open(page, '/notifications')
  await expect(page).toHaveURL('/notifications')
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: [post(101)] }))
  await open(page, '/')
  await expect(page.getByText('post 101.')).toBeVisible()
})

test('Explore asked for again is into its search box, from anywhere down the page', async ({ page }) => {
  await page.route('**/api/v1/trends/statuses**', (r) => {
    const from = Number(new URL(r.request().url()).searchParams.get('offset') ?? 0)
    return r.fulfill({ json: from ? [] : Array.from({ length: 20 }, (_, i) => post(100 - i)) })
  })
  await start(page)
  const box = page.locator('.page-frame').getByRole('searchbox')
  await open(page, '/explore')
  await expect(page).toHaveURL('/explore/posts')
  await expect(box).toBeVisible()
  // Come to from another tab, no keyboard is raised.
  await expect(box).not.toBeFocused()
  await scrollDown(page)
  await open(page, '/explore')
  // At once, or an iPhone's keyboard would not come up.
  expect(await box.evaluate((el) => el === document.activeElement)).toBe(true)
  await expect.poll(() => scrollY(page)).toBe(0)
  await expect(box).toBeFocused()
  await expect(page).toHaveURL('/explore/posts')

  // From what was searched for it is back to Explore first.
  await page.keyboard.type('cats')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/search?q=cats')
  // The address changes before the page is drawn. Until this one is, the box
  // looked for below would be the one typed in, soon to go.
  await expect(page.getByPlaceholder('Search posts, people, and hashtags')).toBeVisible()
  await open(page, '/explore')
  await expect(page).toHaveURL('/explore/posts')
  await expect(page.getByPlaceholder('Search or paste link…').and(box)).toBeVisible()
  await isStill(page)
  await open(page, '/explore')
  await expect(box).toBeFocused()
})
