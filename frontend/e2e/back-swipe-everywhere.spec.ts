import { expect, test, type Page } from '@playwright/test'

import { isStill } from './still-page.ts'

// In an app that draws the navigation, a finger going right goes back from any
// page, wherever on it and however it was opened: this goes through them all,
// so that a page of its own kind is not found out by somebody's finger. Each is
// gone back from once, on an iPhone. Only the pages with tabs, whose posts
// follow a finger too and in another way on other phones (`TimelinePager`), are
// tried from top to bottom and on both.

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
test.skip(({ browserName }) => browserName !== 'chromium', 'touches are sent through Chromium’s DevTools')

const account = (id: string, name: string) => ({
  id, username: name, acct: name, display_name: name, avatar: '', avatar_static: '', header: '', header_static: '',
  url: `https://community.example/@${name}`, uri: `https://community.example/users/${name}`, note: `<p>${'A long bio. '.repeat(30)}</p>`,
  emojis: [], fields: [], followers_count: 3, following_count: 3, statuses_count: 3, created_at: '2026-01-01T00:00:00.000Z',
  last_status_at: null, show_media: true, show_media_replies: true, show_featured: true, source: { privacy: 'public', note: '', fields: [] },
})
const [alice, bob] = [account('1', 'alice'), account('2', 'bob')]
const post = (id: number, text: string) => ({
  id: String(id), uri: `https://community.example/s/${id}`, url: `https://community.example/@bob/${id}`, created_at: '2026-01-01T00:00:00.000Z',
  account: bob, content: `<p>${text}</p>`, visibility: 'public', sensitive: false, spoiler_text: '',
  media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  reblog: null, poll: null, card: null, language: 'en', favourited: false, bookmarked: false,
})
const posts = (first: number, text: string) => Array.from({ length: 20 }, (_, i) => post(first - i, `${text} ${i}.`))

async function openHome(page: Page) {
  // Word of what could not be loaded, which a finger over it puts away.
  await page.addInitScript(() => addEventListener('DOMContentLoaded', () => {
    document.head.append(Object.assign(document.createElement('style'), { textContent: '.toaster { display: none }' }))
  }))
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    window.eunhaHost = { drawsNavigation: true }
    Object.defineProperty(navigator, 'standalone', { value: true })
  })
  await page.route('**/api/**', (r) => {
    const { pathname, searchParams } = new URL(r.request().url())
    const json = (body: unknown) => r.fulfill({ json: body })
    if (pathname.endsWith('/verify_credentials')) return json(alice)
    if (pathname.endsWith('/api/v2/instance')) return json({
      domain: 'community.example', title: 'Community', registrations: { enabled: false },
      configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
    })
    if (searchParams.has('max_id') || searchParams.has('pinned')) return json([])
    if (pathname.endsWith('/accounts/lookup')) return json(searchParams.get('acct') === 'alice' ? alice : bob)
    if (/\/accounts\/\d+$/.test(pathname)) return json(bob)
    if (pathname.includes('/timelines/')) return json(posts(100, 'post'))
    if (/\/accounts\/\d+\/statuses$|\/(bookmarks|favourites)$|\/trends\/statuses$/.test(pathname)) return json(posts(900, 'other'))
    if (/\/statuses\/\d+$/.test(pathname)) return json(post(90, 'the post itself'))
    if (pathname.endsWith('/context')) return json({ ancestors: [], descendants: posts(80, 'reply') })
    if (/\/(followers|following)$/.test(pathname)) return json([alice, bob])
    if (pathname.endsWith('/api/v2/search')) return json({ accounts: [bob], statuses: posts(700, 'found'), hashtags: [] })
    // What is not a list: its page says it could not be loaded.
    if (/privacy_policy|terms_of_service|\/collections\/\d+$|\/eunha\/v1\/(email|two_factor|exports|imports)|\/notifications\/groups\/|\/grouped_notifications|\/v2\/notifications/.test(pathname)) {
      return r.fulfill({ status: 404, json: { error: 'Record not found' } })
    }
    return json([])
  })
  await page.goto('/')
  await expect(page.getByText('post 0.')).toBeVisible()
}

async function swipe(page: Page, y: number, halfway?: () => Promise<void>, from = 100) {
  const cdp = await page.context().newCDPSession(page)
  let clock = Date.now()
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, timestamp: (clock += 8) / 1000, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
  await send('touchStart', from)
  for (let x = from + 10; x <= 330; x += 10) await send('touchMove', x)
  await halfway?.()
  await send('touchEnd', 330)
}

const go = (page: Page, path: string) => page.evaluate((detail) => {
  window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail }))
}, path)
/** The page notes where it is as it hears that it was scrolled, a frame later. */
const scrollTo = (page: Page, top: number) => page.evaluate(async (top) => {
  window.scrollTo(0, top)
  for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame)
}, top)
const at = (page: Page) => page.evaluate(() => location.pathname + location.search)

/** Where the header, its tabs and a post are, in the page itself or the one uncovered. */
const parts = (page: Page, root: string) => page.locator(root).evaluate((frame) => {
  const top = (element?: Element | null) => element ? Math.round(element.getBoundingClientRect().top) : null
  return {
    header: top(frame.querySelector('.mobile-header')),
    tabs: top(frame.querySelector('[data-slot="timeline-tabs"]')),
    post: top([...frame.querySelectorAll('p')].find((p) => / 8\.$/.test(p.textContent ?? ''))),
  }
})

type Parts = Awaited<ReturnType<typeof parts>>
/** Whether they are in the same places, give or take what is rounded. */
const isSame = (one: Parts | null, other: Parts) => one !== null && (Object.keys(other) as (keyof Parts)[]).every((part) =>
  one[part] === other[part] || Math.abs((one[part] ?? Infinity) - (other[part] ?? Infinity)) < 5)

/** Goes back with a finger from what `open` opens over the page on screen, and
    says what was wrong: from its middle, or its top or its header where that is a tab's
    own to follow; with `everywhere`, from its top, middle and bottom, and its header
    where all of those are the tab's. */
async function goesBack(page: Page, open: () => Promise<void>, everywhere = false) {
  const from = await at(page)
  const was = await parts(page, '.page-frame')
  const wrong: string[] = []
  let swiped = 0
  for (const y of everywhere ? [130, 420, 760, 24] : [420, 130, 24]) {
    if (swiped > 0 && (!everywhere || y === 24)) break
    await open()
    await expect.poll(() => at(page)).not.toBe(from)
    await expect(page.locator('.page-frame')).toHaveCount(1)
    await isStill(page)
    // The page's own content, which comes a moment after it.
    await page.waitForTimeout(250)
    await expect(page.locator('.page-frame')).toHaveCount(1)
    const opened = await at(page)
    // Done typing, as in a search opened with its words in the box.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    // There a finger goes to the tab before (drawer-swipe.spec.ts).
    const isOnTab = await page.evaluate((y) => !!document.elementFromPoint(100, y)
      ?.closest('.timeline-pager:not([data-first]), .timeline-scroller:not([data-first])'), y)
    if (isOnTab) {
      await page.goBack()
      await expect.poll(() => at(page)).toBe(from)
      await isStill(page)
      await page.waitForTimeout(100)
      continue
    }
    swiped++
    let under: Parts | null = null
    await swipe(page, y, async () => {
      if (await page.locator('.page-before .page-frame').count()) under = await parts(page, '.page-before .page-frame')
    })
    await expect.poll(() => at(page), { timeout: 2000 }).toBe(from).catch(() => {})
    await expect(page.locator('.page-before')).toHaveCount(0, { timeout: 2000 }).catch(() => {})
    const now = await at(page)
    if (now !== from) {
      wrong.push(`${opened} at ${y}: went to ${now}${await page.locator('[data-slot="sidebar"][data-mobile="true"]').count() ? ' with the drawer' : ''}`)
      return wrong
    }
    if (!isSame(under, was)) wrong.push(`${opened} at ${y}: under it ${JSON.stringify(under)}, was ${JSON.stringify(was)}`)
    // The page has to be where it was, not to have come there within so long.
    let after = await parts(page, '.page-frame')
    for (let i = 0; i < 20 && !isSame(after, was); i++) {
      await page.waitForTimeout(100)
      after = await parts(page, '.page-frame')
    }
    if (!isSame(after, was)) wrong.push(`${opened} at ${y}: back at ${JSON.stringify(after)}, was ${JSON.stringify(was)}`)
  }
  if (swiped === 0) wrong.push('nowhere to swipe from')
  return wrong
}

const PAGES = [
  '/@bob', '/@bob/with_replies', '/@bob/media', '/@bob/featured', '/@bob/tagged/a', '/@bob/search', '/@bob/followers', '/@bob/following', '/@bob/followers_you_know',
  '/@bob/90', '/@bob/90/favourites', '/@bob/90/reblogs', '/@bob/90/history', '/tags/a', '/search?q=a',
  '/bookmarks', '/favourites', '/lists', '/lists/1', '/collections', '/collections/1', '/followed_tags', '/scheduled', '/filters',
  '/messages/bob', '/notifications/groups/1', '/notifications/requests', '/follow-requests', '/notifications/mentions', '/explore/tags', '/explore/directory',
  '/blocked', '/muted', '/domain_blocks', '/invites', '/invite-tree', '/about', '/privacy-policy', '/terms-of-service', '/disputes/strikes',
  '/settings', '/settings/account', '/settings/privacy', '/settings/preferences/appearance', '/settings/preferences/notifications',
  '/settings/statuses_cleanup', '/settings/export', '/settings/applications', '/settings/applications/new',
]
const TABBED = ['/@bob', '/@bob/with_replies', '/notifications/mentions', '/explore/tags', '/search?q=a', '/bookmarks']
for (const phone of ['an iPhone', 'another phone']) {
  test.describe(`on ${phone}`, () => {
    if (phone === 'an iPhone') test.use({ userAgent: IPHONE })

    const isIphone = phone === 'an iPhone'

    for (const path of isIphone ? PAGES : TABBED) {
      test(`a finger goes back from ${path}`, async ({ page }) => {
        await openHome(page)
        await scrollTo(page, 700)
        expect(await goesBack(page, () => go(page, path), TABBED.includes(path))).toEqual([])
      })
    }

    for (const name of isIphone ? ['Profile', 'Search', 'Saved'] : []) {
      test(`a finger goes back from ${name}, opened from the drawer`, async ({ page }) => {
        await openHome(page)
        await scrollTo(page, 700)
        expect(await goesBack(page, async () => {
          await page.getByRole('banner').getByRole('button').first().click()
          await page.locator('[data-slot="sidebar"][data-mobile="true"]').getByRole('link', { name, exact: true }).click()
        })).toEqual([])
      })
    }

    for (const [first, second] of [
      ['/@bob/with_replies', '/@bob/90'], ['/local', '/@bob'],
      ...(isIphone ? [
        ['/@bob', '/@bob/90'], ['/@bob/90', '/@bob'], ['/@bob/90', '/@alice/91'],
        ['/tags/a', '/@bob/90'], ['/bookmarks', '/@bob'], ['/favourites', '/@bob/90'], ['/search?q=a', '/@bob'],
        ['/notifications', '/@bob/90'], ['/explore/posts', '/@bob/90'],
        ['/@bob/followers', '/@alice'], ['/settings', '/settings/privacy'], ['/lists', '/lists/1'],
      ] : []),
    ]) {
      test(`a finger goes back to ${first} from ${second}`, async ({ page }) => {
        await openHome(page)
        await go(page, first)
        await expect.poll(() => at(page)).toBe(first)
        await isStill(page)
        await page.waitForTimeout(400)
        await scrollTo(page, 500)
        expect(await goesBack(page, () => go(page, second))).toEqual([])
      })
    }
  })
}

test('a finger on a field goes back, but not over what is typed in it', async ({ page }) => {
  await openHome(page)
  await go(page, '/filters')
  await expect.poll(() => at(page)).toBe('/filters')
  await isStill(page)
  await page.getByRole('button', { name: 'New filter' }).click()
  const field = page.locator('.page-frame input').first()
  await field.fill('some words')
  const { y, height } = (await field.boundingBox())!
  await swipe(page, y + height / 2)
  await page.waitForTimeout(400)
  expect(await at(page)).toBe('/filters')
  await field.blur()
  await swipe(page, y + height / 2)
  await expect.poll(() => at(page)).toBe('/')
})

// A finger going aslant took the page along sideways while it also scrolled
// the page up and down: it does the one or the other.
test.describe('a finger going aslant', () => {
  /** Where a finger going `dx`, `dy` from the middle has taken the page, and
      whatever `moves` says of the rest, before it lets go. */
  async function aslant(page: Page, dx: number, dy: number, moves: () => Promise<number>) {
    const top = await page.evaluate(() => scrollY)
    const cdp = await page.context().newCDPSession(page)
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', part: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 100 + dx * part, y: 420 + dy * part }] })
    await send('touchStart', 0)
    for (let step = 1; step <= 20; step++) await send('touchMove', step / 20)
    // The browser scrolls in a frame of its own.
    await page.waitForTimeout(100)
    const moved = { sideways: await moves() > 0, down: Math.abs(await page.evaluate(() => scrollY) - top) > 20 }
    await send('touchEnd', 1)
    return moved
  }
  const pageMoves = (page: Page) => () => page.locator('.page-frame').first().evaluate((el) => el.getBoundingClientRect().left)
  const drawerMoves = (page: Page) => async () => {
    const drawer = page.locator('[data-slot="sidebar"][data-mobile="true"]')
    return await drawer.count() ? drawer.evaluate((el) => Math.max(0, el.getBoundingClientRect().right)) : 0
  }

  for (const path of ['/@bob/90', '/@bob/followers', '/messages']) {
    test(`takes ${path} one way only`, async ({ page }) => {
      await openHome(page)
      const people = Array.from({ length: 40 }, (_, i) => account(String(i + 10), `friend${i}`))
      const message = { ...post(90, 'the newest'), visibility: 'direct', mentions: [{ id: '1', username: 'alice', acct: 'alice', url: '' }] }
      await page.route('**/followers?**', (r) => r.fulfill({ json: people }))
      await page.route('**/api/eunha/v1/chats?**', (r) => r.fulfill({ json: people.map((who) => ({
        id: who.id, unread: false, accounts: [who], account_ids: [who.id], last_status: message })) }))
      // The post is a chat's.
      await page.route('**/api/v1/statuses/90', (r) => r.fulfill({ json: message }))
      await page.route('**/api/eunha/v1/chats/messages**', (r) => r.fulfill({ json: Array.from({ length: 40 }, (_, i) => ({
        ...message, id: String(90 - i), content: `<p>message ${i}</p>` })) }))
      const drawer = path === '/messages'
      const moves = (drawer ? drawerMoves : pageMoves)(page)
      await go(page, path)
      await expect.poll(() => at(page)).toBe(path)
      await isStill(page)
      await page.waitForTimeout(400)

      for (const [dx, dy, expected] of [
        [160, 130, { sideways: true, down: false }],
        [160, -130, { sideways: true, down: false }],
        [110, -200, { sideways: false, down: true }],
      ] as const) {
        // With room to scroll both ways.
        await page.evaluate(() => window.scrollTo(0, 400))
        await page.waitForTimeout(100)
        expect(await page.evaluate(() => scrollY)).toBe(400)
        expect(await aslant(page, dx, dy, moves), `${dx}, ${dy}`).toEqual(expected)
        // Let go of at rest, short of the middle, the page goes back into place.
        await expect(page.locator('.page-before')).toHaveCount(0)
        if (drawer && expected.sideways) {
          // Past its middle, the drawer goes on in, and Back puts it away.
          const it = page.locator('[data-slot="sidebar"][data-mobile="true"]')
          await expect.poll(() => it.evaluate((el) => el.getBoundingClientRect().left)).toBe(0)
          await expect.poll(() => page.evaluate(() => 'drawerHeld' in document.documentElement.dataset)).toBe(false)
          await page.goBack()
          await expect(it).toHaveCount(0)
          await expect.poll(() => at(page)).toBe(path)
        }
      }
    })
  }
})

test.describe('from the side of the screen', () => {
  const swipesBack = (page: Page) => page.evaluate(() => (window as unknown as { told?: { swipesBack: boolean } }).told?.swipesBack)
  const before = (page: Page) => page.locator('.page-before')

  test('a finger goes back over the page before, in an app that leaves that to the page', async ({ page }) => {
    await page.addInitScript(() => {
      const told = (state: unknown) => { Object.assign(window, { told: state }) }
      // `openHome` sets its own after this.
      Object.defineProperty(window, 'eunhaHost', { get: () => ({ drawsNavigation: true, leavesBackSwipe: true, onState: told }), set: () => {} })
    })
    await openHome(page)
    await expect.poll(() => swipesBack(page)).toBe(false)
    await scrollTo(page, 700)
    // On a profile's other tab too, where a finger from its middle goes to the tab before.
    for (const path of ['/@bob/90', '/@bob/with_replies']) {
      await go(page, path)
      await expect.poll(() => at(page)).toBe(path)
      await expect.poll(() => swipesBack(page)).toBe(true)
      await isStill(page)
      await page.waitForTimeout(250)
      await swipe(page, 700, async () => {
        await expect(before(page).getByText('post 8.')).toBeInViewport()
      }, 2)
      await expect.poll(() => at(page)).toBe('/')
      await expect(before(page)).toHaveCount(0)
      await expect(page.getByText('post 8.')).toBeInViewport()
      await expect.poll(() => swipesBack(page)).toBe(false)
    }
  })

  test('a finger is left to any other app', async ({ page }) => {
    await openHome(page)
    await go(page, '/@bob/90')
    await expect.poll(() => at(page)).toBe('/@bob/90')
    await isStill(page)
    await swipe(page, 700, async () => { await expect(before(page)).toHaveCount(0) }, 2)
    await page.waitForTimeout(400)
    expect(await at(page)).toBe('/@bob/90')
  })
})
