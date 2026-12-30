import { expect, test, type Page } from '@playwright/test'

// In an app that draws the navigation, a finger going right brings in the
// drawer where there is no page to go back to, as in X's app.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const bob = { id: '2', username: 'bob', acct: 'bob', display_name: 'Bob', avatar: '', url: 'https://example.com/@bob', emojis: [], fields: [] }
const post = (id: string, text: string) => ({
  id, uri: `https://example.com/s/${id}`, url: `https://example.com/@bob/${id}`, created_at: new Date().toISOString(),
  account: bob, content: `<p>${text}</p>`, visibility: 'public', sensitive: false, spoiler_text: '',
  media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  reblog: null, poll: null, card: null, language: 'en', favourited: false, bookmarked: false,
})

async function open(page: Page, { app = true, path = '/' } = {}) {
  await page.addInitScript((app) => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    if (app) window.eunhaHost = { drawsNavigation: true, onState: (state) => Object.assign(window, { told: state }) }
  }, app)
  await page.route('**/api/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '', avatar_static: '', source: { privacy: 'public' },
  } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    domain: 'community.example', title: 'Community', registrations: { enabled: false },
    configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
  } }))
  await page.route('**/api/v1/timelines/**', (r) =>
    r.fulfill({ json: Array.from({ length: 20 }, (_, i) => post(String(100 - i), `post ${i}.`)) }))
  await page.goto(path)
  if (path === '/') await expect(page.getByText('post 0.')).toBeVisible()
}

// A finger put down and moved along, one step at a time, until it lets go.
const finger = async (page: Page, x: number, y: number) => {
  const touch = await page.context().newCDPSession(page)
  let at = x
  // Said, not measured: on a busy machine a flick would be a slow drag.
  let clock = Date.now()
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd') => {
    clock += 8
    return touch.send('Input.dispatchTouchEvent', {
      type, timestamp: clock / 1000, touchPoints: type === 'touchEnd' ? [] : [{ x: at, y }],
    })
  }
  await send('touchStart')
  return {
    to: async (next: number) => {
      const step = Math.sign(next - at) * 10
      while (at !== next) {
        at = Math.abs(next - at) <= 10 ? next : at + step
        await send('touchMove')
      }
    },
    up: () => send('touchEnd'),
    // Long enough at rest that letting go is no flick.
    rest: async () => {
      clock += 150
      await page.waitForTimeout(150)
    },
  }
}

const drawer = (page: Page) => page.locator('[data-slot="sidebar"][data-mobile="true"]')
/** How much of the drawer is on screen, 0 to 1. */
const shown = (page: Page) => drawer(page).evaluate((el) => {
  const { right, width } = el.getBoundingClientRect()
  return Math.max(0, right) / width
})
const told = (page: Page) => page.evaluate(() => (window as unknown as { told: { drawer: boolean } }).told.drawer)
const entries = (page: Page) => page.evaluate(() => history.length)

test('the drawer follows a finger in, and stays once let go past the middle', async ({ page }) => {
  await open(page)
  const touch = await finger(page, 60, 500)
  await touch.to(150)
  await expect(drawer(page)).toBeAttached()
  await touch.to(160)
  const some = await shown(page)
  expect(some).toBeGreaterThan(0.1)
  expect(some).toBeLessThan(0.7)
  await touch.to(280)
  expect(await shown(page)).toBeGreaterThan(some)
  // Not open yet, to the app or to Back.
  expect(await told(page)).toBe(false)
  await touch.rest()
  await touch.up()
  await expect.poll(() => shown(page)).toBe(1)
  await expect.poll(() => told(page)).toBe(true)
  await expect(drawer(page).getByRole('link', { name: 'Messages' })).toBeVisible()

  // Back closes it, on the same page.
  await page.goBack()
  await expect(drawer(page)).toHaveCount(0)
  await expect(page).toHaveURL(/\/$/)
})

test('let go early the drawer goes back, and has left nothing behind', async ({ page }) => {
  await open(page)
  const before = await entries(page)
  const touch = await finger(page, 100, 500)
  await touch.to(180)
  await expect(drawer(page)).toBeAttached()
  await touch.rest()
  await touch.up()
  await expect(drawer(page)).toHaveCount(0)
  expect(await entries(page)).toBe(before)
  // Let go of in the frame after the drawer is gone.
  await expect.poll(() => page.evaluate(() => 'drawerHeld' in document.documentElement.dataset)).toBe(false)
  // The page is still to be used, and the menu button opens the drawer as ever.
  await page.getByRole('banner').getByRole('button').first().click()
  await expect.poll(() => shown(page)).toBe(1)
})

test('let go, it only ever goes on the way it was let go', async ({ page }) => {
  await open(page)
  const touch = await finger(page, 60, 500)
  await touch.to(260)
  await expect(drawer(page)).toBeAttached()
  await page.evaluate(() => {
    const seen: number[] = []
    Object.assign(window, { seen })
    const look = () => {
      const el = document.querySelector('[data-slot="sidebar"][data-mobile="true"]')
      if (el) seen.push(el.getBoundingClientRect().right)
      requestAnimationFrame(look)
    }
    look()
  })
  await touch.rest()
  await touch.up()
  await expect.poll(() => told(page)).toBe(true)
  // Its own transition would take 200 ms.
  await page.waitForTimeout(300)
  const seen = await page.evaluate(() => (window as unknown as { seen: number[] }).seen)
  expect(seen.length).toBeGreaterThan(5)
  expect(seen.some((right, i) => i > 0 && right < seen[i - 1] - 1)).toBe(false)
})

test('a flick opens it, and one the other way closes it', async ({ page }) => {
  await open(page)
  let touch = await finger(page, 100, 500)
  await touch.to(180)
  await touch.up()
  await expect.poll(() => shown(page)).toBe(1)
  await expect.poll(() => told(page)).toBe(true)
  touch = await finger(page, 200, 500)
  await touch.to(130)
  await touch.up()
  await expect(drawer(page)).toHaveCount(0)
  await expect.poll(() => told(page)).toBe(false)
  // And in again, after both.
  touch = await finger(page, 10, 500)
  await touch.to(250)
  await touch.up()
  await expect.poll(() => shown(page)).toBe(1)
})

test('it opens from a tab of the app, but where a page comes before, not', async ({ page }) => {
  await open(page)
  const go = (path: string) => page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail }))
  }, path)
  await go('/bookmarks')
  await expect(page).toHaveURL(/\/bookmarks$/)
  let touch = await finger(page, 100, 500)
  await touch.to(300)
  await touch.up()
  await expect(drawer(page)).toHaveCount(0)
  await go('/messages')
  await expect(page).toHaveURL(/\/messages$/)
  touch = await finger(page, 100, 500)
  await touch.to(300)
  await touch.up()
  await expect.poll(() => shown(page)).toBe(1)
})

test('from the second timeline a finger goes to the first, and only then to the drawer', async ({ page }) => {
  await open(page, { path: '/local' })
  await expect(page.getByText('post 0.')).toBeVisible()
  const swipe = async () => {
    const touch = await finger(page, 60, 500)
    await touch.to(330)
    await touch.up()
  }
  await swipe()
  await expect(page).toHaveURL(/\/$/)
  await expect(drawer(page)).toHaveCount(0)
  await expect(page.locator('.timeline-peek')).toHaveCount(0)
  await swipe()
  await expect.poll(() => shown(page)).toBe(1)
})

test('in a browser no swipe opens it', async ({ page }) => {
  await open(page, { app: false })
  const touch = await finger(page, 60, 500)
  await touch.to(330)
  await touch.up()
  await expect(drawer(page)).toHaveCount(0)
})

const go = (page: Page, path: string) => page.evaluate((detail) => {
  window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail }))
}, path)
const drag = async (page: Page, from: number, to: number) => {
  const touch = await finger(page, from, 500)
  await touch.to(to)
  return touch
}

test('a finger going right goes back, wherever a page comes before', async ({ page }) => {
  await open(page)
  await go(page, '/lists')
  await expect(page).toHaveURL(/\/lists$/)
  // Let go early, the page stays, and is as it was.
  let touch = await drag(page, 100, 160)
  await touch.rest()
  await touch.up()
  await expect.poll(() => page.locator('.page-frame').first().evaluate((el) => el.style.transform)).toBe('')
  await expect(page).toHaveURL(/\/lists$/)

  touch = await drag(page, 100, 330)
  await touch.up()
  await expect(page).toHaveURL(/\/$/)
  // Its picture goes once it is drawn.
  await expect(page.locator('.page-before')).toHaveCount(0)
  await expect(page.getByText('post 0.')).toBeInViewport()
  await expect(drawer(page)).toHaveCount(0)
})

test('the page a finger brought back does not slide in once more', async ({ page }) => {
  await open(page)
  await go(page, '/lists')
  await expect(page).toHaveURL(/\/lists$/)
  await expect(page.locator('html')).not.toHaveAttribute('data-page-change')
  await page.evaluate(() => {
    const slides: (string | undefined)[] = []
    Object.assign(window, { slides })
    const start = document.startViewTransition.bind(document)
    document.startViewTransition = ((update: () => Promise<void>) => {
      slides.push(document.documentElement.dataset.pageChange)
      return start(update)
    }) as typeof document.startViewTransition
  })
  const slides = () => page.evaluate(() => (window as unknown as { slides: string[] }).slides)

  await (await drag(page, 100, 330)).up()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.locator('.page-before')).toHaveCount(0)
  await expect(page.getByText('post 0.')).toBeInViewport()
  expect(await slides()).toEqual([])

  // Back without a finger slides as ever.
  await go(page, '/lists')
  await expect(page).toHaveURL(/\/lists$/)
  await expect(page.locator('html')).not.toHaveAttribute('data-page-change')
  await page.goBack()
  await expect(page.getByText('post 0.')).toBeInViewport()
  await expect.poll(slides).toEqual(['forward', 'back'])
})

test('the page before is under the finger as it was left', async ({ page }) => {
  await open(page)
  await page.evaluate(() => window.scrollTo(0, 700))
  const seen = page.locator('.page-frame').getByText('post 8.')
  await expect(seen).toBeInViewport()
  const was = (await seen.boundingBox())!
  await go(page, '/lists')
  await expect(page).toHaveURL(/\/lists$/)
  await expect(seen).toHaveCount(0)
  await expect(page.locator('html')).not.toHaveAttribute('data-page-change')

  const before = page.locator('.page-before')
  let touch = await drag(page, 100, 300)
  await expect(before.getByText('post 8.')).toBeInViewport()
  const under = (await before.getByText('post 8.').boundingBox())!
  expect(Math.abs(under.y - was.y)).toBeLessThan(2)
  // Coming in from the side, slower than the page over it goes.
  expect(under.x).toBeLessThan(was.x)
  await page.screenshot({ path: test.info().outputPath('under.png') })
  // Put back, it leaves nothing behind.
  await touch.to(150)
  await touch.rest()
  await touch.up()
  await expect(before).toHaveCount(0)
  await expect(page).toHaveURL(/\/lists$/)

  touch = await drag(page, 100, 330)
  await touch.up()
  await expect(page).toHaveURL(/\/$/)
  await expect(before).toHaveCount(0)
  await expect(seen).toBeInViewport()
  expect(Math.abs((await seen.boundingBox())!.y - was.y)).toBeLessThan(2)
  await expect(page.locator('.page-over')).toHaveCount(0)
})

// The installed app's header is fixed, with a gap in the page in its place,
// and the timelines' is taller than other pages' by their tabs.
for (const scroll of [0, 700]) {
  test(`nothing moves as the page gone back to is drawn, ${scroll} down`, async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))
    await open(page)
    await page.evaluate((top) => window.scrollTo(0, top), scroll)
    const text = scroll ? 'post 8.' : 'post 2.'
    const parts = (root: string) => page.locator(root).evaluate((frame, text) => {
      const top = (element?: Element | null) => Math.round(element!.getBoundingClientRect().top)
      return {
        header: top(frame.querySelector('.mobile-header')),
        tabs: top(frame.querySelector('.timeline-tabs')),
        post: top([...frame.querySelectorAll('p')].find((p) => p.textContent === text)),
      }
    }, text)
    await expect(page.getByText(text)).toBeInViewport()
    const was = await parts('.page-frame')
    expect(was.header).toBe(0)
    await go(page, '/lists')
    await expect(page).toHaveURL(/\/lists$/)
    await expect(page.locator('html')).not.toHaveAttribute('data-page-change')

    const touch = await drag(page, 100, 330)
    expect(await parts('.page-before .page-frame')).toEqual(was)
    // Nor in any frame between, in the picture of it or the page itself.
    await page.evaluate((text) => {
      const tops = new Set<number>()
      Object.assign(window, { tops })
      const look = () => {
        for (const p of document.querySelectorAll('.page-frame p')) {
          if (p.textContent === text) tops.add(Math.round(p.getBoundingClientRect().top))
        }
        requestAnimationFrame(look)
      }
      look()
    }, text)
    await touch.up()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.locator('.page-before')).toHaveCount(0)
    expect(await parts('.page-frame')).toEqual(was)
    expect(await page.evaluate(() => [...(window as unknown as { tops: Set<number> }).tops])).toEqual([was.post])
  })
}

test('a page scrolled down keeps its header under the finger', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))
  await open(page)
  await go(page, '/bookmarks')
  await expect(page).toHaveURL(/\/bookmarks$/)
  await expect(page.locator('html')).not.toHaveAttribute('data-page-change')
  // Tall enough to scroll, whatever is on it.
  await page.addStyleTag({ content: '.page-frame { min-height: 3000px }' })
  await page.evaluate(() => window.scrollTo(0, 700))
  const top = () => page.locator('.page-over .mobile-header, body:not(:has(.page-over)) .mobile-header')
    .evaluate((el) => Math.round(el.getBoundingClientRect().top))
  expect(await top()).toBe(0)
  const touch = await drag(page, 100, 200)
  await expect(page.locator('.page-over')).toHaveCount(1)
  expect(await top()).toBe(0)
  await touch.rest()
  await touch.up()
  await expect(page.locator('.page-over')).toHaveCount(0)
  expect(await top()).toBe(0)
})

test('from a second tab a finger goes to the first, and then back', async ({ page }) => {
  await open(page)
  await go(page, '/bookmarks')
  await expect(page).toHaveURL(/\/bookmarks$/)
  // The address changes before the page is drawn, and a finger needs the page.
  await expect(page.locator('.page-frame').getByRole('link', { name: 'Likes', exact: true })).toBeVisible()
  await expect(page.locator('html')).not.toHaveAttribute('data-page-change')
  await (await drag(page, 300, 60)).up()
  await expect(page).toHaveURL(/\/favourites$/)
  await expect(page.locator('.timeline-peek')).toHaveCount(0)
  await (await drag(page, 60, 330)).up()
  await expect(page).toHaveURL(/\/bookmarks$/)
  await expect(page.locator('.timeline-peek')).toHaveCount(0)
  await (await drag(page, 60, 330)).up()
  await expect(page).toHaveURL(/\/$/)
  // Its picture goes once it is drawn.
  await expect(page.locator('.page-before')).toHaveCount(0)
  await expect(page.getByText('post 0.')).toBeInViewport()
})

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
for (const phone of ['an iPhone', 'another phone']) {
  test.describe(`a profile, on ${phone}`, () => {
    if (phone === 'an iPhone') test.use({ userAgent: IPHONE })

    const openHome = async (page: Page) => {
      await open(page)
      await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: {
        ...bob, id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', note: `<p>${'A long bio. '.repeat(40)}</p>`,
        uri: 'https://example.com/users/alice', avatar_static: '', header: '', header_static: '', followers_count: 0, following_count: 0,
        statuses_count: 3, created_at: '2026-01-01T00:00:00.000Z', last_status_at: null, show_media: true, show_media_replies: true, show_featured: true,
      } }))
      await page.route('**/api/v1/accounts/1/statuses**', (r) => r.fulfill({ json: /pinned|max_id/.test(r.request().url())
        ? [] : Array.from({ length: 20 }, (_, i) => post(String(900 - i), `hers ${i}.`)) }))
    }
    const isHome = async (page: Page) => {
      await expect(page).toHaveURL(/\/$/)
      await expect(page.locator('.page-before')).toHaveCount(0)
      await expect(page.getByText('post 0.')).toBeInViewport()
      await expect(drawer(page)).toHaveCount(0)
    }

    test('opened from the drawer it goes back under a finger, not to the drawer', async ({ page }) => {
      await openHome(page)
      await page.getByRole('banner').getByRole('button').first().click()
      await expect.poll(() => shown(page)).toBe(1)
      await drawer(page).getByRole('link', { name: 'Profile', exact: true }).click()
      await expect(page.locator('.profile-tabs')).toBeVisible()
      await expect(drawer(page)).toHaveCount(0)
      const touch = await drag(page, 100, 330)
      await expect(drawer(page)).toHaveCount(0)
      await expect(page.locator('.page-before').getByText('post 0.')).toBeAttached()
      await touch.up()
      await isHome(page)
      // There, the drawer is a finger's again.
      await (await drag(page, 60, 330)).up()
      await expect.poll(() => shown(page)).toBe(1)
    })

    test('from another tab a finger over its head goes back, and one over the posts to the tab before', async ({ page }) => {
      await openHome(page)
      await go(page, '/@alice')
      const tabs = page.getByRole('navigation', { name: 'Profile', exact: true })
      await expect(page.locator('html')).not.toHaveAttribute('data-page-change')
      const replies = async () => {
        await tabs.getByRole('link', { name: 'Replies' }).click()
        await expect(page).toHaveURL(/\/with_replies$/)
        // The address changes before the page is drawn, and a finger needs the page.
        await expect(tabs.getByRole('link', { name: 'Replies' })).toHaveAttribute('aria-current', 'page')
        await expect(page.locator(':is(.timeline-pager, .timeline-scroller):not([data-first])')).toBeVisible()
        await expect(page.getByText('hers 0.')).toBeVisible()
      }
      await replies()
      const swipe = async (y: number) => {
        const touch = await finger(page, 100, y)
        await touch.to(330)
        await touch.up()
      }
      await swipe(800)
      await expect(page).toHaveURL(/\/@alice$/)
      // Until it is drawn, Replies is still the tab open, and a click on it asks for it again.
      await expect(tabs.getByRole('link', { name: 'Posts' })).toHaveAttribute('aria-current', 'page')
      await replies()
      await swipe(300)
      await isHome(page)
    })
  })
}

test('in a browser a finger going right does not go back', async ({ page }) => {
  await open(page, { app: false })
  await page.getByRole('link', { name: 'Notifications' }).first().click()
  await expect(page).toHaveURL(/\/notifications$/)
  await (await drag(page, 60, 330)).up()
  await expect(page).toHaveURL(/\/notifications$/)
})

test.describe('on a wide touch screen', () => {
  test.use({ viewport: { width: 1100, height: 800 } })

  test('a finger goes between the timelines, from the column alone', async ({ page }) => {
    await open(page, { app: false })
    const swipe = async (from: number, to: number) => (await drag(page, from, to)).up()
    // Over the rail, which does not go with it.
    await swipe(200, 60)
    await expect(page.locator('.timeline-peek')).toHaveCount(0)
    await expect(page).toHaveURL(/\/$/)
    await swipe(800, 400)
    await expect(page).toHaveURL(/\/local$/)
    await expect(page.locator('.timeline-peek')).toHaveCount(0)
    await swipe(400, 800)
    await expect(page).toHaveURL(/\/$/)
    await expect(page.locator('.timeline-peek')).toHaveCount(0)
    await swipe(400, 800)
    await page.waitForTimeout(400)
    await expect(page).toHaveURL(/\/$/)
    await expect(drawer(page)).toHaveCount(0)
  })
})

// An app's sidebar may leave the page no wider than a phone's.
for (const width of [700, 813]) {
  test(`beside the app’s own sidebar no swipe opens it, ${width} wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 744 })
    await open(page)
    await page.addInitScript(() => {
      Object.assign(window.eunhaHost!, { drawsSidebar: true, sidebarOpen: true })
    })
    await page.reload()
    await expect(page.getByText('post 0.')).toBeVisible()
    await (await drag(page, 60, 500)).up()
    await page.waitForTimeout(400)
    await expect(drawer(page)).toHaveCount(0)
    // The timelines are swiped as ever, and the menu button opens it.
    await (await drag(page, 600, 100)).up()
    await expect(page).toHaveURL(/\/local$/)
    await expect(page.locator('.timeline-peek')).toHaveCount(0)
    await page.getByRole('button', { name: 'Open menu' }).click()
    await expect.poll(() => shown(page)).toBe(1)
    await page.goBack()
    await expect(drawer(page)).toHaveCount(0)
    if (width > 767) return
    // Closed, the drawer is a finger's again.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('eunha:sidebar', { detail: false })))
    await page.locator('[data-slot="timeline-tabs"]').getByRole('link', { name: 'Following' }).click()
    await expect(page).toHaveURL(/\/$/)
    // The address changes before the page is drawn, and a finger needs the page.
    await expect(page.locator(':is(.timeline-pager, .timeline-scroller)[data-first]')).toBeVisible()
    await (await drag(page, 60, 500)).up()
    await expect.poll(() => shown(page)).toBe(1)
  })
}
