import { expect, test, type Page } from '@playwright/test'

// Pulling the page down from its top reloads the feed, in the installed app
// only (a browser tab has its own pull to refresh).

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const signedIn = async (page: Page, installed: boolean) => {
  await page.addInitScript((installed) => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    if (installed) Object.defineProperty(navigator, 'standalone', { value: true })
  }, installed)
  // Routes match last first, so the home feed's own comes after.
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  let fetches = 0
  await page.route('**/api/v1/timelines/home**', (r) => {
    fetches++
    return r.fulfill({ json: [] })
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '', avatar_static: '',
    source: { privacy: 'public' },
  } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    domain: 'community.example', title: 'Community', registrations: { enabled: false },
    configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
  } }))
  return () => fetches
}

// A finger down the page by `by` pixels, in steps, then lifted.
const pull = async (page: Page, by: number, release = true) => {
  await page.evaluate(({ by, release }) => {
    const touch = (y: number) => new Touch({ identifier: 1, target: document.body, clientX: 195, clientY: y })
    const send = (type: string, y: number) =>
      window.dispatchEvent(new TouchEvent(type, {
        touches: type === 'touchend' ? [] : [touch(y)],
        changedTouches: [touch(y)],
      }))
    send('touchstart', 200)
    for (let step = 1; step <= 10; step++) send('touchmove', 200 + (by * step) / 10)
    if (release) send('touchend', 200 + by)
  }, { by, release })
}

test('in the installed app, pulling far enough refreshes the feed', async ({ page }) => {
  const fetches = await signedIn(page, true)
  await page.goto('/')
  await expect.poll(fetches).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')
  const loaded = fetches()

  // Not far enough: the circle follows, and nothing reloads on release.
  await pull(page, 80, false)
  await expect(page.locator('.pull-to-refresh')).toBeVisible()
  await expect(page.locator('.pull-to-refresh')).not.toHaveAttribute('data-ready')
  await page.evaluate(() => window.dispatchEvent(new TouchEvent('touchend', { touches: [] })))
  await expect(page.locator('.pull-to-refresh')).toHaveCount(0)
  expect(fetches()).toBe(loaded)

  // Past the threshold, it spins while the feed loads again, with the ring
  // full though the circle rests a little higher.
  await pull(page, 200)
  await expect(page.getByRole('status', { name: 'Refreshing' })).toBeVisible()
  expect(await page.locator('.pull-to-refresh').evaluate((el) => getComputedStyle(el).getPropertyValue('--pull-progress'))).toBe('1')
  await expect.poll(fetches).toBe(loaded + 1)
  await expect(page.locator('.pull-to-refresh')).toHaveCount(0)
})

test('the page keeps its bounce, and a refresh does not cut it short', async ({ page }) => {
  const fetches = await signedIn(page, true)
  await page.goto('/')
  await expect.poll(fetches).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')
  const loaded = fetches()
  // `none` would stop an iPhone's bounce; `auto` would let Android reload too.
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY)).toBe('contain')
  // Mid-bounce, an iPhone's page is above its top.
  await page.evaluate(() => {
    const calls: unknown[] = []
    Object.assign(window, { calls })
    Object.defineProperty(window, 'scrollY', { get: () => -80 })
    window.scrollTo = (...args: unknown[]) => { calls.push(args) }
  })
  const gap = (await page.locator('.pull-gap').boundingBox())!.height
  await pull(page, 200)
  await expect.poll(fetches).toBe(loaded + 1)
  expect(await page.evaluate(() => (window as unknown as { calls: unknown[] }).calls)).toEqual([])
  // No gap opens for the circle: the list springs back once, on its own.
  await page.waitForTimeout(400)
  expect((await page.locator('.pull-gap').boundingBox())!.height).toBe(gap)
})

test('the circle follows the finger, and settles and leaves without a jump', async ({ page }) => {
  await signedIn(page, true)
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  // Where the circle is and how much of it shows, on every frame.
  await page.evaluate(() => {
    const frames: { y: number; opacity: number }[] = []
    Object.assign(window, { frames })
    const sample = () => {
      const el = document.querySelector('.pull-to-refresh')
      if (el) frames.push({
        y: new DOMMatrix(getComputedStyle(el).transform).m42,
        opacity: Number(getComputedStyle(el.firstElementChild!).opacity),
      })
      requestAnimationFrame(sample)
    }
    sample()
  })
  const touch = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
    touch.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 195, y }] })
  await send('touchStart', 200)
  for (let y = 204; y <= 440; y += 4) await send('touchMove', y)
  await send('touchEnd')
  await expect(page.getByRole('status', { name: 'Refreshing' })).toBeVisible()
  await expect(page.locator('.pull-to-refresh')).toHaveCount(0)
  const frames = await page.evaluate(() => (window as unknown as { frames: { y: number; opacity: number }[] }).frames)
  // It comes in from nothing, and has faded by the time it is taken away.
  expect(frames[0].opacity).toBeLessThan(0.3)
  expect(frames.at(-1)!.opacity).toBeLessThan(0.3)
  // Let go past the threshold, it comes back up to its place by degrees.
  const furthest = Math.max(...frames.map((frame) => frame.y))
  expect(furthest).toBeGreaterThan(64)
  expect(frames.some((frame) => frame.y > 51 && frame.y < furthest - 2)).toBe(true)
  expect(frames.at(-1)!.y).toBeCloseTo(50, 0)
})

test('the circle stops where letting go refreshes, and turns ready there', async ({ page }) => {
  await signedIn(page, true)
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  const circle = page.locator('.pull-to-refresh')
  const y = () => circle.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m42)
  const fill = () => circle.evaluate((el) => getComputedStyle(el.querySelector('.pull-to-refresh-circle')!).backgroundColor)
  const move = (to: number) => page.evaluate((to) => {
    const touch = (y: number) => new Touch({ identifier: 1, target: document.body, clientX: 195, clientY: y })
    window.dispatchEvent(new TouchEvent('touchmove', { touches: [touch(to)], changedTouches: [touch(to)] }))
  }, to)
  await page.evaluate(() => {
    const touch = new Touch({ identifier: 1, target: document.body, clientX: 195, clientY: 100 })
    window.dispatchEvent(new TouchEvent('touchstart', { touches: [touch], changedTouches: [touch] }))
  })

  // Just short of it: still coming down, the ring not yet full, not ready.
  await move(100 + 8 + 120)
  await expect(circle).not.toHaveAttribute('data-ready')
  const short = await y()
  expect(short).toBeLessThan(64)
  const before = await fill()

  // At it: ready, and the circle fills.
  await move(100 + 8 + 130)
  await expect(circle).toHaveAttribute('data-ready')
  await expect.poll(fill).not.toBe(before)
  const at = await y()
  expect(at).toBeGreaterThanOrEqual(64)

  // Far past it, the circle has all but stopped.
  await move(100 + 8 + 600)
  expect(await y()).toBeLessThanOrEqual(64 + 8)
  expect(await y() - at).toBeLessThan(10)

  // Ready, the ring gives way to the filled circle.
  await expect(circle.locator('.pull-to-refresh-ring')).toHaveCSS('opacity', '0')

  // Back up above it, no longer ready.
  await move(100 + 8 + 60)
  await expect(circle).not.toHaveAttribute('data-ready')
})

test('where the page bounces, the circle stays still and shows as the list clears it', async ({ page }) => {
  await signedIn(page, true)
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  const circle = page.locator('.pull-to-refresh')
  const y = () => circle.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m42)
  const opacity = () => circle.evaluate((el) => Number(getComputedStyle(el.firstElementChild!).opacity))
  // An iPhone's page above its top by `bounce` as the finger reaches `to`.
  const move = (to: number, bounce: number) => page.evaluate(({ to, bounce }) => {
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => -bounce })
    const touch = (y: number) => new Touch({ identifier: 1, target: document.body, clientX: 195, clientY: y })
    window.dispatchEvent(new TouchEvent('touchmove', { touches: [touch(to)], changedTouches: [touch(to)] }))
  }, { to, bounce })
  await page.evaluate(() => {
    const touch = new Touch({ identifier: 1, target: document.body, clientX: 195, clientY: 100 })
    window.dispatchEvent(new TouchEvent('touchstart', { touches: [touch], changedTouches: [touch] }))
  })
  await move(100 + 8 + 40, 10)
  expect(await y()).toBeCloseTo(50, 0)
  expect(await opacity()).toBe(0)
  await move(100 + 8 + 100, 40)
  expect(await y()).toBeCloseTo(50, 0)
  const partly = await opacity()
  expect(partly).toBeGreaterThan(0)
  expect(partly).toBeLessThan(1)
  await move(100 + 8 + 300, 90)
  expect(await y()).toBeCloseTo(50, 0)
  await expect(circle).toHaveAttribute('data-ready')
  expect(await opacity()).toBe(1)
})

test('the list comes down for the circle, and the header stays put', async ({ page }) => {
  await signedIn(page, true)
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  const header = page.locator('.mobile-header')
  const gap = page.locator('.pull-gap')
  await expect(header).toHaveCSS('position', 'fixed')
  const box = (await header.boundingBox())!
  // The page begins where the header ends.
  await expect.poll(async () => (await gap.boundingBox())!.height).toBe(box.height)
  await pull(page, 200)
  await expect.poll(async () => (await gap.boundingBox())!.height).toBe(box.height + 56)
  expect(await header.boundingBox()).toEqual(box)
  await expect.poll(async () => (await gap.boundingBox())!.height).toBe(box.height)
})

test('the space for the header does not move as another timeline is opened', async ({ page }) => {
  await signedIn(page, true)
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => {
    const w = window as unknown as { heights: Set<number> }
    w.heights = new Set()
    const look = () => {
      const gap = document.querySelector('.pull-gap')
      if (gap) w.heights.add(gap.getBoundingClientRect().height)
      requestAnimationFrame(look)
    }
    look()
  })
  await page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name: 'This server' }).click()
  await expect(page).toHaveURL(/\/local$/)
  await page.waitForTimeout(400)
  expect(await page.evaluate(() => (window as unknown as { heights: Set<number> }).heights.size)).toBe(1)
})

test('a finger on the header does not pull the list', async ({ page }) => {
  await signedIn(page, true)
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => {
    const target = document.querySelector('.mobile-header')!
    const touch = (y: number) => new Touch({ identifier: 1, target, clientX: 195, clientY: y })
    for (const [type, y] of [['touchstart', 20], ['touchmove', 60], ['touchmove', 240]] as const) {
      target.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: [touch(y)] }))
    }
  })
  await expect(page.locator('.pull-to-refresh')).toHaveCount(0)
})

test('a sideways swipe does not pull', async ({ page }) => {
  await signedIn(page, true)
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => {
    const touch = (x: number, y: number) => new Touch({ identifier: 1, target: document.body, clientX: x, clientY: y })
    window.dispatchEvent(new TouchEvent('touchstart', { touches: [touch(100, 200)] }))
    window.dispatchEvent(new TouchEvent('touchmove', { touches: [touch(130, 215)] }))
    window.dispatchEvent(new TouchEvent('touchmove', { touches: [touch(200, 300)] }))
  })
  await expect(page.locator('.pull-to-refresh')).toHaveCount(0)
})

test('in a browser tab, the browser keeps its own pull to refresh', async ({ page }) => {
  const fetches = await signedIn(page, false)
  await page.goto('/')
  await expect.poll(fetches).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')
  const loaded = fetches()
  await pull(page, 200)
  await expect(page.locator('.pull-to-refresh')).toHaveCount(0)
  expect(fetches()).toBe(loaded)
  expect(await page.evaluate(() => 'pullToRefresh' in document.documentElement.dataset)).toBe(false)
})
