import { expect, test, type Page } from '@playwright/test'
import { litNames } from './tab-names.ts'

// On a phone, a swipe sideways moves between the timeline tabs, and a tap on a
// post opens it, as X's app does.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const bob = { id: '2', username: 'bob', acct: 'bob', display_name: 'Bob', avatar: '', url: 'https://example.com/@bob', emojis: [], fields: [] }
const post = (id: string, text: string) => ({
  id, uri: `https://example.com/s/${id}`, url: `https://example.com/@bob/${id}`, created_at: new Date().toISOString(),
  account: bob, content: `<p>${text} <a href="https://example.com/x">a link</a></p>`, visibility: 'public', sensitive: false, spoiler_text: '',
  media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  reblog: null, poll: null, card: null, language: 'en', favourited: false, bookmarked: false,
})

async function signIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '', avatar_static: '',
    source: { privacy: 'public' },
  } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    domain: 'community.example', title: 'Community', registrations: { enabled: false },
    configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
  } }))
  await page.route('**/api/v1/notifications**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: [post('11', 'home post')] }))
}

// The tab the page is on, once the page for it has drawn its tabs.
const on = (page: Page, tab: string) =>
  expect(page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name: tab })).toHaveAttribute('aria-current', 'page')

// A finger across the page from `from` to `to`, in steps, then lifted.
const swipe = (page: Page, from: [number, number], to: [number, number]) =>
  page.evaluate(({ from, to }) => {
    const target = document.elementFromPoint(from[0], from[1]) ?? document.body
    const touch = (x: number, y: number) => new Touch({ identifier: 1, target, clientX: x, clientY: y })
    const send = (type: string, x: number, y: number) =>
      target.dispatchEvent(new TouchEvent(type, {
        bubbles: true,
        touches: type === 'touchend' ? [] : [touch(x, y)],
        changedTouches: [touch(x, y)],
      }))
    send('touchstart', from[0], from[1])
    for (let step = 1; step <= 10; step++)
      send('touchmove', from[0] + ((to[0] - from[0]) * step) / 10, from[1] + ((to[1] - from[1]) * step) / 10)
    send('touchend', to[0], to[1])
  }, { from, to })

test('a swipe sideways goes to the timeline beside this one', async ({ page }) => {
  await signIn(page)
  await page.goto('/')
  await expect(page.getByText('home post')).toBeVisible()

  await swipe(page, [300, 500], [100, 510])
  await expect(page).toHaveURL(/\/local$/)
  await on(page, 'localhost')
  await swipe(page, [300, 500], [100, 510])
  await expect(page).toHaveURL(/\/public$/)
  await on(page, 'Elsewhere')
  // There is no tab past the last one.
  await swipe(page, [300, 500], [100, 510])
  await expect(page).toHaveURL(/\/public$/)
  await on(page, 'Elsewhere')
  await swipe(page, [100, 500], [300, 510])
  await expect(page).toHaveURL(/\/local$/)
  await on(page, 'localhost')

  // Mostly up and down is the page's scroll.
  await swipe(page, [200, 600], [120, 300])
  await expect(page).toHaveURL(/\/local$/)
  await on(page, 'localhost')
  // From the screen's side is the system's back gesture.
  await swipe(page, [5, 500], [250, 500])
  await expect(page).toHaveURL(/\/local$/)
  await on(page, 'localhost')
})

test('going back leaves the timelines, not one at a time', async ({ page }) => {
  await signIn(page)
  await page.goto('/notifications')
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await expect(page.getByText('home post')).toBeVisible()
  const entries = await page.evaluate(() => history.length)
  await swipe(page, [300, 500], [100, 510])
  await on(page, 'localhost')
  await swipe(page, [300, 500], [100, 510])
  await on(page, 'Elsewhere')
  await page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name: 'Following' }).click()
  await on(page, 'Following')
  await page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name: 'localhost' }).click()
  await on(page, 'localhost')
  expect(await page.evaluate(() => history.length)).toBe(entries)
  await page.goBack()
  await expect(page).toHaveURL(/\/notifications$/)
})

// A finger put down and moved along, one step at a time, until it lets go.
const finger = async (page: Page, x: number, y: number) => {
  const touch = await page.context().newCDPSession(page)
  let at = x
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd') =>
    touch.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: at, y }] })
  await send('touchStart')
  return {
    // Each step waits for the page to have drawn the one before, so a flick
    // takes long ones.
    to: async (next: number, length = 10) => {
      const step = Math.sign(next - at) * length
      while (at !== next) {
        at = Math.abs(next - at) <= length ? next : at + step
        await send('touchMove')
      }
    },
    up: () => send('touchEnd'),
    // Long enough at rest that letting go is no flick.
    rest: () => page.waitForTimeout(150),
  }
}

test('a finger brings in the timeline beside this one, and may put it back', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/timelines/public**', (r) =>
    r.fulfill({ json: [post('21', r.request().url().includes('local=true') ? 'local post' : 'other post')] }))
  await page.goto('/')
  const home = page.getByText('home post')
  const local = page.getByText('local post')
  await expect(home).toBeVisible()
  const pager = page.locator('.timeline-pager')
  const left = () => pager.evaluate((el) => Math.round(el.getBoundingClientRect().left - 12))
  const bar = page.locator('[data-slot="timeline-indicator"]')
  const barLeft = async () => (await bar.boundingBox())!.x
  const rest = await barLeft()

  // It follows the finger, with the next timeline's posts beside it.
  let touch = await finger(page, 300, 500)
  await touch.to(200)
  await expect.poll(left).toBe(-90)
  await expect(local).toBeInViewport()
  await expect(home).toBeInViewport()
  expect(await barLeft()).toBeGreaterThan(rest + 10)
  expect(await litNames(page)).toEqual(['Following'])
  await expect(page).toHaveURL(/\/$/)
  // Let go short of the middle, it goes back, and nothing has changed.
  await touch.rest()
  await touch.up()
  await expect(page.locator('.timeline-peek')).toHaveCount(0)
  await expect(page).toHaveURL(/\/$/)
  expect(await left()).toBe(0)
  expect(await barLeft()).toBe(rest)

  // Past the middle, then flicked back: it goes back.
  touch = await finger(page, 360, 500)
  await touch.to(60)
  // The name goes with the finger, and the page only once it lets go.
  await expect.poll(() => litNames(page)).toEqual(['localhost'])
  await on(page, 'Following')
  await touch.rest()
  await touch.to(130, 35)
  await touch.up()
  await expect(page.locator('.timeline-peek')).toHaveCount(0)
  await on(page, 'Following')
  expect(await litNames(page)).toEqual(['Following'])

  // The first timeline has none before it: it gives a little.
  touch = await finger(page, 100, 500)
  await touch.to(210)
  await expect.poll(left).toBe(20)
  await expect(page.locator('.timeline-peek')).toHaveCount(0)
  await touch.up()
  await expect.poll(left).toBe(0)
  await on(page, 'Following')

  // Past the middle, it goes there, with no moment without its posts.
  await page.evaluate(() => {
    const w = window as unknown as { missing: number }
    w.missing = 0
    const look = () => {
      const seen = [...document.querySelectorAll('[data-post]')].some((el) => {
        const box = el.getBoundingClientRect()
        return box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight
      })
      if (!seen) w.missing++
      requestAnimationFrame(look)
    }
    look()
  })
  touch = await finger(page, 360, 500)
  await touch.to(110)
  await expect(local).toBeInViewport()
  await touch.rest()
  await touch.up()
  await expect(page).toHaveURL(/\/local$/)
  await on(page, 'localhost')
  await expect(page.locator('.timeline-peek')).toHaveCount(0)
  expect(await litNames(page)).toEqual(['localhost'])
  expect(await left()).toBe(0)
  await expect(local).toBeInViewport()
  expect(await page.evaluate(() => (window as unknown as { missing: number }).missing)).toBe(0)
})

test('a swipe on the heels of another goes on from it', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/timelines/public**', (r) =>
    r.fulfill({ json: [post('21', r.request().url().includes('local=true') ? 'local post' : 'other post')] }))
  await page.goto('/')
  await expect(page.getByText('home post')).toBeVisible()
  const flick = async (from: number, to: number) => {
    const touch = await finger(page, from, 500)
    await touch.to(to, 40)
    await touch.up()
  }
  // Each comes down as the one before is still on its way.
  await flick(340, 100)
  await flick(340, 100)
  await on(page, 'Elsewhere')
  await expect(page.getByText('other post')).toBeInViewport()
  await flick(100, 340)
  await flick(100, 340)
  await on(page, 'Following')
  await expect(page.getByText('home post')).toBeInViewport()
  await expect(page.locator('.timeline-peek')).toHaveCount(0)
})

test('following a finger only moves what is painted', async ({ page }) => {
  await signIn(page)
  await page.goto('/')
  await expect(page.getByText('home post')).toBeVisible()
  const layer = () => page.evaluate(() =>
    ['.timeline-pager', '[data-slot="timeline-indicator"]'].map((it) => getComputedStyle(document.querySelector(it)!).willChange))
  expect(await layer()).toEqual(['auto', 'auto'])
  const touch = await finger(page, 300, 500)
  await touch.to(200)
  await expect(page.locator('.timeline-peek')).toHaveCount(1)
  await page.waitForLoadState('networkidle')
  expect(await layer()).toEqual(['transform', 'transform'])
  // No move of the finger lays the page out again.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const layouts = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'LayoutCount')!.value
  const before = await layouts()
  await touch.to(100)
  await touch.to(200)
  expect((await layouts()) - before).toBeLessThan(5)
  await touch.rest()
  await touch.up()
  await expect(page.locator('.timeline-peek')).toHaveCount(0)
  expect(await layer()).toEqual(['auto', 'auto'])
})

test('a timeline still loading as it is brought in is not asked for again', async ({ page }) => {
  await signIn(page)
  let asked = 0
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/v1/timelines/public**', async (r) => {
    if (r.request().url().includes('max_id')) return r.fulfill({ json: [] })
    asked++
    await held
    await r.fulfill({ json: [post('21', 'local post')] })
  })
  await page.goto('/')
  await expect(page.getByText('home post')).toBeVisible()
  const touch = await finger(page, 360, 500)
  await touch.to(110)
  await expect.poll(() => asked).toBe(1)
  await touch.up()
  await on(page, 'localhost')
  release()
  await expect(page.getByText('local post')).toBeVisible()
  expect(asked).toBe(1)
})

test('each timeline is taken up where it was left', async ({ page }) => {
  await signIn(page)
  const feed = (name: string) => Array.from({ length: 40 }, (_, i) => post(String(1000 - i), `${name} ${i}`))
  // Two pages each, so that coming back has to bring back the second as well.
  const pages = (name: string) => (url: string) => {
    const max = new URL(url).searchParams.get('max_id')
    const all = feed(name)
    if (!max) return all.slice(0, 20)
    return max === '981' ? all.slice(20) : []
  }
  let homeLoads = 0
  await page.route('**/api/v1/timelines/home**', (r) => {
    if (!r.request().url().includes('max_id')) homeLoads++
    return r.fulfill({ json: pages('home')(r.request().url()) })
  })
  await page.route('**/api/v1/timelines/public**', (r) =>
    r.fulfill({ json: pages(r.request().url().includes('local=true') ? 'local' : 'other')(r.request().url()) }))
  const y = () => page.evaluate(() => Math.round(window.scrollY))
  const scrollTo = async (text: string) => {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await expect(page.getByText(text, { exact: false }).first()).toBeAttached()
    await page.getByText(text, { exact: false }).first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
    // The page notes where it is as it scrolls.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    return y()
  }
  await page.goto('/')
  await expect(page.getByText('home 0')).toBeVisible()
  const home = await scrollTo('home 30')
  expect(home).toBeGreaterThan(1500)
  const loads = homeLoads

  // A timeline not read yet starts at its top.
  await swipe(page, [300, 500], [100, 510])
  await on(page, 'localhost')
  await expect(page.getByText('local 0')).toBeInViewport()
  expect(await y()).toBe(0)
  const local = await scrollTo('local 25')
  await swipe(page, [300, 500], [100, 510])
  await on(page, 'Elsewhere')
  await expect(page.getByText('other 0')).toBeInViewport()

  // Back by swipe, and by its tab.
  await swipe(page, [100, 500], [300, 510])
  await on(page, 'localhost')
  await expect(page.getByText('local 25')).toBeInViewport()
  await expect.poll(async () => Math.abs((await y()) - local)).toBeLessThan(3)
  await page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name: 'Following' }).click()
  await expect(page.getByText('home 30')).toBeInViewport()
  await expect.poll(async () => Math.abs((await y()) - home)).toBeLessThan(3)
  expect(homeLoads).toBe(loads)

  // Left at its top, it loads again.
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(100)
  await swipe(page, [300, 500], [100, 510])
  await on(page, 'localhost')
  await expect(page.getByText('local 25')).toBeInViewport()
  await swipe(page, [100, 500], [300, 510])
  await on(page, 'Following')
  await expect(page.getByText('home 0')).toBeInViewport()
  await expect.poll(() => homeLoads).toBe(loads + 1)
})

test('switching timelines glides', async ({ page }) => {
  await signIn(page)
  await page.addInitScript(() => {
    // What was animated from script, and from which transform.
    const played: string[] = []
    Object.assign(window, { played })
    const animate = Element.prototype.animate
    Element.prototype.animate = function (frames, options) {
      const from = (frames as Keyframe[])[0].transform
      if (this.closest('.page-frame') && from) played.push(`${(this as HTMLElement).dataset.slot ?? 'feed'} ${from}`)
      return animate.call(this, frames, options)
    }
  })
  const played = () => page.evaluate(() => (window as unknown as { played: string[] }).played.splice(0))
  await page.goto('/')
  await expect(page.getByText('home post')).toBeVisible()
  // Nothing moves when a page is first drawn.
  expect(await played()).toEqual([])

  const tabs = page.getByRole('navigation', { name: 'Timelines' })
  const bar = tabs.locator('[data-slot="timeline-indicator"]')
  for (const name of ['Following', 'localhost', 'Elsewhere']) {
    await tabs.getByRole('link', { name }).click()
    await on(page, name)
    await expect.poll(() => bar.evaluate((el) => el.getAnimations().length)).toBe(0)
  }
  const forward = await played()
  expect(forward.filter((entry) => entry === 'feed translateX(35%)')).toHaveLength(2)
  expect(forward.filter((entry) => entry.startsWith('timeline-indicator translateX(-'))).toHaveLength(2)
  await tabs.getByRole('link', { name: 'localhost' }).click()
  await on(page, 'localhost')
  expect(await played()).toContain('feed translateX(-35%)')
  // A finger takes the feed and the bar there itself, so neither moves again
  // once the page is the other timeline's.
  await swipe(page, [100, 500], [300, 510])
  await on(page, 'Following')
  const brought = await played()
  expect(brought.filter((entry) => entry.includes('%'))).toEqual([])
  expect(brought.filter((entry) => entry.startsWith('timeline-indicator'))).toHaveLength(1)
  await expect.poll(() => page.evaluate(() => document.querySelector<HTMLElement>('.page-frame')!.style.overflowX)).toBe('')

  // Back from another page is not a switch.
  await page.getByRole('navigation').getByRole('link', { name: 'Notifications' }).click()
  await expect(page).toHaveURL(/notifications/)
  await page.waitForTimeout(100)
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await expect(page.getByText('home post')).toBeVisible()
  expect(await played()).toEqual([])
})

test('a swipe right leaves the drawer shut, as it is the system’s way back', async ({ page }) => {
  await signIn(page)
  const drawer = page.locator('[data-mobile="true"][data-slot="sidebar"]')
  for (const path of ['/', '/notifications']) {
    await page.goto(path)
    await expect(page.getByRole('button', { name: 'Open menu' })).toBeVisible()
    await page.waitForLoadState('networkidle')
    await swipe(page, [100, 700], [300, 710])
    await page.waitForTimeout(300)
    await expect(drawer, path).toHaveCount(0)
  }
  await page.getByRole('button', { name: 'Open menu' }).click()
  await expect(drawer).toBeVisible()
  await page.goBack()
  await expect(drawer).toHaveCount(0)
  await expect(page).toHaveURL(/\/notifications$/)
})

test('a tap on a post opens it, but not one on its controls', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/statuses/11**', (r) => r.fulfill({ json: post('11', 'home post') }))
  await page.route('**/api/v1/statuses/11/context**', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.goto('/')
  const card = page.locator('[data-post]').filter({ hasText: 'home post' })
  await expect(card).toBeVisible()

  await card.getByRole('button', { name: 'Bookmark' }).click()
  await expect(page).toHaveURL(/\/$/)

  await card.getByText('home post').click()
  await expect(page).toHaveURL(/\/@bob\/11$/)
})

test('on a wide screen a click on a post opens it, but not one that selects its text', async ({ page, context }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await signIn(page)
  await page.route('**/api/v1/statuses/11**', (r) => r.fulfill({ json: post('11', 'home post') }))
  await page.route('**/api/v1/statuses/11/context**', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.goto('/')
  const text = page.locator('[data-post]').getByText('home post')
  const box = (await text.boundingBox())!
  await page.mouse.move(box.x + 1, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 4 })
  await page.mouse.up()
  expect(await page.evaluate(() => window.getSelection()!.toString())).not.toBe('')
  await expect(page).toHaveURL(/\/$/)

  // With Ctrl or Command it is a new tab, as a link would be.
  const tab = context.waitForEvent('page')
  await text.click({ modifiers: ['ControlOrMeta'] })
  await expect(await tab).toHaveURL(/\/@bob\/11$/)
  await expect(page).toHaveURL(/\/$/)

  await text.click()
  await expect(page).toHaveURL(/\/@bob\/11$/)
})

test('tapping the open tab goes to the top, and tapping it again does not stop it', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({
    json: r.request().url().includes('max_id') ? [] : Array.from({ length: 40 }, (_, i) => post(String(1000 - i), `home ${i}.`)),
  }))
  await page.goto('/')
  await expect(page.getByText('home 0.')).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await expect(page.getByText('home 0.')).not.toBeInViewport()
  const tab = page.locator('.tab-bar').getByRole('link', { name: 'Home', exact: true })
  // Every place the page is drawn at on its way.
  await page.evaluate(() => {
    const w = window as unknown as { drawn: number[] }
    w.drawn = []
    const look = () => {
      w.drawn.push(scrollY)
      requestAnimationFrame(look)
    }
    look()
  })
  await tab.tap()
  // A finger put down on the tab again, and not lifted.
  await tab.evaluate(async (el) => {
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame)
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  })
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  await expect(page.getByText('home 0.')).toBeInViewport()
  // Over the posts between rather than in one jump, and without creeping up the
  // last of the way. Counted in frames, as a slow machine only draws fewer.
  const drawn = await page.evaluate(() => (window as unknown as { drawn: number[] }).drawn)
  const moving = drawn.filter((y, i) => y > 0 && y < drawn[0] && y !== drawn[i - 1])
  expect(moving.length).toBeGreaterThan(3)
  expect(moving.filter((y) => y < 100).length).toBeLessThan(12)
})

test('an app’s Home button does not take a page still moving back to where it was', async ({ page }) => {
  await signIn(page)
  await page.addInitScript(() => {
    Object.assign(window, { eunhaHost: { drawsNavigation: true, onState: () => {} } })
  })
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({
    json: r.request().url().includes('max_id') ? [] : Array.from({ length: 40 }, (_, i) => post(String(1000 - i), `home ${i}.`)),
  }))
  await page.goto('/')
  await expect(page.getByText('home 0.')).toBeVisible()
  // A flick towards the top goes on as the button is tapped, which is not on
  // the page and so does not hold it.
  const drawn = await page.evaluate(async () => {
    const frame = () => new Promise(requestAnimationFrame)
    window.scrollTo(0, 2000)
    await frame()
    await frame()
    window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail: `${location.origin}/` }))
    window.scrollTo(0, 1700)
    const drawn = [scrollY]
    while (scrollY > 0 && drawn.length < 300) {
      await frame()
      drawn.push(scrollY)
    }
    return drawn
  })
  expect(drawn[0]).toBe(1700)
  expect(drawn.at(-1)).toBe(0)
  expect(drawn.length).toBeGreaterThan(4)
  expect(drawn).toEqual([...drawn].sort((a, b) => b - a))
})
