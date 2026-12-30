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
  await pull(page, 200)
  await expect.poll(fetches).toBe(loaded + 1)
  expect(await page.evaluate(() => (window as unknown as { calls: unknown[] }).calls)).toEqual([])
})

test('the circle follows the finger, and settles and leaves without a jump', async ({ page }) => {
  await signedIn(page, true)
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  // How much of the circle shows, on every frame.
  await page.evaluate(() => {
    const frames: { opacity: number }[] = []
    Object.assign(window, { frames })
    const sample = () => {
      const el = document.querySelector('.pull-to-refresh')
      if (el) frames.push({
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
  const frames = await page.evaluate(() => (window as unknown as { frames: { opacity: number }[] }).frames)
  // It comes in from nothing, and has faded by the time it is taken away.
  expect(frames[0].opacity).toBeLessThan(0.3)
  expect(frames.at(-1)!.opacity).toBeLessThan(0.3)
})

test('the circle turns ready where letting go refreshes', async ({ page }) => {
  await signedIn(page, true)
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  const circle = page.locator('.pull-to-refresh')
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
  const before = await fill()

  // At it: ready, and the circle fills.
  await move(100 + 8 + 130)
  await expect(circle).toHaveAttribute('data-ready')
  await expect.poll(fill).not.toBe(before)

  // Ready, the ring gives way to the filled circle.
  await expect(circle.locator('.pull-to-refresh-ring')).toHaveCSS('opacity', '0')

  // Back up above it, no longer ready.
  await move(100 + 8 + 60)
  await expect(circle).not.toHaveAttribute('data-ready')
})

test('where the page bounces, the circle shows as the list clears it', async ({ page }) => {
  await signedIn(page, true)
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  const circle = page.locator('.pull-to-refresh')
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
  expect(await opacity()).toBe(0)
  await move(100 + 8 + 100, 40)
  const partly = await opacity()
  expect(partly).toBeGreaterThan(0)
  expect(partly).toBeLessThan(1)
  await move(100 + 8 + 300, 90)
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
  const height = async () => (await gap.boundingBox())!.height
  const rest = await height()
  await pull(page, 200)
  await expect.poll(height).toBeGreaterThan(rest)
  expect(await header.boundingBox()).toEqual(box)
  await expect.poll(height).toBe(rest)
})

// Explore and Notifications have tabs under their title; Messages has only the title.
for (const [path, heading] of [
  ['/explore/posts', '.heading-tabs'],
  ['/notifications', '.heading-tabs'],
  ['/messages', '.page-rule'],
]) {
  test(`on ${path} the circle and its gap are under the page's own heading`, async ({ page }) => {
    await signedIn(page, true)
    for (const url of ['**/api/v1/trends/**', '**/api/v1/conversations**', '**/api/v1/notifications**']) {
      await page.route(url, (r) => r.fulfill({ json: [] }))
    }
    await page.goto(path)
    const bar = page.locator(heading)
    await expect(bar).toBeVisible()
    await page.waitForLoadState('networkidle')
    const circle = page.locator('.pull-to-refresh-circle')
    const bottom = async () => {
      const box = (await bar.boundingBox())!
      return box.y + box.height
    }

    // The heading is fixed while the page is pulled, so a bounce leaves it.
    await pull(page, 200, false)
    await expect(bar).toHaveCSS('position', 'fixed')
    await expect.poll(async () => (await circle.boundingBox())!.y).toBeGreaterThan(await bottom())
    await page.evaluate(() => window.dispatchEvent(new TouchEvent('touchend', { touches: [] })))

    // Let go, the gap opens there, not over the heading.
    await expect(page.getByRole('status', { name: 'Refreshing' })).toBeVisible()
    await expect(page.locator('.pull-room')).not.toHaveCSS('padding-bottom', '0px')
    await expect(page.locator('.pull-gap')).toHaveCSS('padding-bottom', '0px')

    // And with the circle gone it scrolls with the page again.
    await expect(page.locator('.pull-to-refresh')).toHaveCount(0)
    await expect(bar).not.toHaveCSS('position', 'fixed')
  })
}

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
  await page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name: 'localhost' }).click()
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

test('an app that shows the page is asked for a tap as the pull turns ready, once', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { taps: 0, eunhaHost: { onHaptic: () => { (window as unknown as { taps: number }).taps++ } } })
  })
  const fetches = await signedIn(page, true)
  await page.goto('/')
  await expect.poll(fetches).toBeGreaterThan(0)
  await expect(page.getByRole('button', { name: 'Open menu' })).toBeVisible()
  const taps = () => page.evaluate(() => (window as unknown as { taps: number }).taps)
  await pull(page, 80)
  expect(await taps()).toBe(0)
  await expect(page.locator('.pull-to-refresh')).toHaveCount(0)
  await pull(page, 200)
  expect(await taps()).toBe(1)
})
