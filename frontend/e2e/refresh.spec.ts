import { test, expect, type Page } from '@playwright/test'

// Clicking the rail's row for the page already open reloads it, with a thin
// bar while the requests are out.

async function signIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', avatar: '', source: { privacy: 'public' } } }),
  )
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/notifications**', (r) => r.fulfill({ json: [] }))
}

const bob = { id: '2', username: 'bob', acct: 'bob', display_name: 'Bob', avatar: '', url: 'https://example.com/@bob', emojis: [], fields: [] }
const post = {
  id: '10', uri: 'https://example.com/s/10', url: 'https://example.com/@bob/10', created_at: new Date().toISOString(),
  account: bob, content: '<p>still here</p>', visibility: 'public', sensitive: false, spoiler_text: '',
  media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  reblog: null, poll: null, card: null, language: 'en',
}

test('clicking Home on Home reloads the timeline in place with a bar', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  await signIn(page)
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
  let calls = 0
  let hold = false
  let release: () => void = () => {}
  await page.route('**/api/v1/timelines/home**', async (r) => {
    calls++
    if (hold) await new Promise<void>((resolve) => { release = resolve })
    await r.fulfill({ json: [post] })
  })
  await page.goto('/')
  await expect.poll(() => calls).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')
  const before = calls
  hold = true
  // The post on screen stays, the same element, while the timeline reloads:
  // nothing blanks or is drawn again.
  const shown = await page.getByText('still here').elementHandle()
  const bar = page.getByRole('progressbar', { name: 'Refreshing' })
  await expect(bar).toHaveCount(0)

  const header = page.getByRole('navigation', { name: 'Timelines' })
  // `TopBar` draws the tabs inside a wrapper with no box of its own.
  const next = header.locator('xpath=../following-sibling::*[1]')
  const headerBox = await header.boundingBox()
  const nextBox = await next.boundingBox()
  await page.locator('.sidebar-frame').getByRole('link', { name: 'Home', exact: true }).click()
  await expect.poll(() => calls).toBeGreaterThan(before)
  await expect(bar).toBeVisible()
  // In the gap between the heading and the timeline, so neither moves.
  await expect(header.getByRole('progressbar', { name: 'Refreshing' })).toBeVisible()
  await expect(bar).toHaveCount(1)
  expect(await header.boundingBox()).toEqual(headerBox)
  expect((await next.boundingBox())?.y).toBe(nextBox?.y)
  expect(await shown!.evaluate((el) => el.isConnected)).toBe(true)
  await expect(page.getByText('still here')).toBeVisible()
  // Once the timeline is in, the bar runs on to the end and fades rather than
  // vanishing mid-sweep; it is no longer announced as refreshing meanwhile.
  // The fade lasts a quarter of a second, which a retrying expect can miss
  // between two looks, so the page itself watches for it.
  await header.evaluate((el) => {
    const w = window as unknown as { sawFading?: boolean }
    w.sawFading = false
    new MutationObserver((_, observer) => {
      if (!el.querySelector('.refresh-bar-edge[data-finishing]')) return
      w.sawFading = true
      observer.disconnect()
    }).observe(el, { subtree: true, childList: true, attributes: true })
  })
  // The next page, which may be asked for before the bar has gone, is not held.
  hold = false
  release()
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { sawFading?: boolean }).sawFading))
    .toBe(true)
  const fading = header.locator('.refresh-bar-edge[data-finishing]')
  await expect(bar).toHaveCount(0)
  await expect(fading).toHaveCount(0)
  await expect(page).toHaveURL(/\/$/)
})

// The timeline's own tab does what the rail's row does, on each timeline.
for (const { path, name, feed } of [
  { path: '/', name: 'Following', feed: 'home' },
  { path: '/local', name: 'localhost', feed: 'public' },
  { path: '/public', name: 'Elsewhere', feed: 'public' },
]) {
  test(`clicking ${name} on ${name} fetches its new posts with a bar`, async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 900 })
    await signIn(page)
    await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
    let posts = [post]
    await page.route(`**/api/v1/timelines/${feed}**`, (r) => r.fulfill({ json: posts }))
    await page.goto(path)
    await expect(page.getByText('still here')).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expect(page.getByRole('progressbar')).toHaveCount(0)
    const shown = await page.getByText('still here').elementHandle()
    posts = [{ ...post, id: '11', uri: 'https://example.com/s/11', content: '<p>brand new</p>' }, post]
    const tabs = page.getByRole('navigation', { name: 'Timelines' })
    await tabs.getByRole('link', { name, exact: true }).click()
    await expect(tabs.getByRole('progressbar', { name: 'Refreshing' })).toBeVisible()
    await expect(page.getByText('brand new')).toBeVisible()
    expect(await shown!.evaluate((el) => el.isConnected)).toBe(true)
    await expect(page.getByRole('progressbar')).toHaveCount(0)
    await expect(page).toHaveURL((url) => url.pathname === path)
  })
}

// The current tab has a bar of its own, of the same colour: were the two in the
// same place, neither could be told from the other.
for (const { width, height } of [{ width: 390, height: 844 }, { width: 1200, height: 900 }]) {
  for (const path of ['/', '/notifications', '/bookmarks', '/explore/posts', '/search?q=hi', '/@bob/followers']) {
    test(`the bar keeps off the current tab's own on ${path} at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      // What the page itself asks for is never answered, so that the bar stays.
      await page.route('**/api/**', () => {})
      await signIn(page)
      await page.goto(path)
      const bar = page.getByRole('progressbar', { name: 'Loading' })
      await expect(bar).toBeVisible()
      const row = page.getByRole('navigation').filter({ has: bar })
      const current = row.locator('[aria-current="page"]')
      await expect(current).toBeVisible()
      // The bar is over the tab's name, and the tab's own under it.
      const barBox = (await bar.boundingBox())!
      const name = await current.evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!)
        return range.getBoundingClientRect().top
      })
      expect(barBox.y + barBox.height).toBeLessThanOrEqual(name)
      expect(barBox.y).toBeGreaterThanOrEqual(0)
    })
  }
}

// A page with no feed is drawn again from scratch, and its header with it: the
// bar is on that header's line, not along the top of the window.
test('a page of its own reloads with the bar on its header', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  const instance = {
    domain: 'example.invalid', title: 'Example', version: '0.2.0 (compatible; Mastodon 4.7.3)',
    source_url: 'https://github.com/limeburst/eunha', description: 'A place.', usage: { users: { active_month: 4 } },
    languages: ['en'], configuration: {}, registrations: { enabled: false, approval_required: false },
    contact: { email: 'admin@example.invalid', account: null }, rules: [], api_versions: {},
  }
  let hold = false
  let release: () => void = () => {}
  await page.route('**/api/v2/instance', async (r) => {
    if (hold) await new Promise<void>((resolve) => { release = resolve })
    await r.fulfill({ json: instance })
  })
  await page.goto('/about')
  await expect(page.getByText('A place.')).toBeVisible()
  await page.waitForLoadState('networkidle')
  hold = true
  await page.locator('.sidebar-frame').getByRole('navigation').getByRole('link', { name: 'About', exact: true }).click()
  const header = page.getByRole('heading', { name: 'About', level: 1 }).locator('..')
  await expect(header.getByRole('progressbar', { name: 'Refreshing' })).toBeVisible()
  await expect(page.locator('.refresh-bar')).toHaveCount(0)
  release()
  await expect(page.getByText('A place.')).toBeVisible()
  await expect(page.getByRole('progressbar', { name: 'Refreshing' })).toHaveCount(0)
})

test('a row for another page just goes there', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  await signIn(page)
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.goto('/')
  await page.locator('.sidebar-frame').getByRole('link', { name: 'Notifications', exact: true }).click()
  await expect(page).toHaveURL(/\/notifications$/)
  await expect(page.getByRole('progressbar', { name: 'Refreshing' })).toHaveCount(0)
})

// The post menu opens only once it knows its rows, so none arrives late and
// pushes the others down.
test('the post menu opens with all its rows at once', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  await signIn(page)
  const bob = { id: '2', username: 'bob', acct: 'bob', display_name: 'Bob', avatar: '', url: 'https://example.com/@bob', emojis: [], fields: [] }
  const status = {
    id: '10', uri: 'https://example.com/s/10', url: 'https://example.com/@bob/10', created_at: new Date().toISOString(),
    account: bob, content: '<p>hi</p>', visibility: 'public', sensitive: false, spoiler_text: '',
    media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
    reblog: null, poll: null, card: null, language: 'en',
  }
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: [status] }))
  let release: () => void = () => {}
  await page.route('**/api/v1/accounts/relationships**', async (r) => {
    await new Promise<void>((resolve) => { release = resolve })
    await r.fulfill({ json: [{ id: '2', following: true, showing_reblogs: true, muting: false, blocking: false, requested: false, note: '' }] })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'More', exact: true }).first().click()
  // Waiting on the relationship: no menu yet.
  await page.waitForTimeout(200)
  await expect(page.getByRole('menu')).toHaveCount(0)
  release()
  const boosts = page.getByRole('menuitem', { name: 'Turn off reposts for @bob', exact: true })
  const mute = page.getByRole('menuitem', { name: 'Mute @bob', exact: true })
  await expect(boosts).toBeVisible()
  await expect(mute).toBeVisible()
  // Both rows were there as soon as the menu showed; once its open animation
  // settles, nothing moves.
  await page.waitForTimeout(400)
  const last = await page.getByRole('menuitem').last().boundingBox()
  await page.waitForTimeout(300)
  expect(await page.getByRole('menuitem').last().boundingBox()).toEqual(last)
})

// Opening a page shows the same bar while it loads, the first page of a visit
// included, announced as loading rather than refreshing.
test('a page opened for the first time shows the bar while it loads', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  const instance = {
    domain: 'example.invalid', title: 'Example', version: '0.2.0 (compatible; Mastodon 4.7.3)',
    source_url: 'https://github.com/limeburst/eunha', description: 'A place.', usage: { users: { active_month: 4 } },
    languages: ['en'], configuration: {}, registrations: { enabled: false, approval_required: false },
    contact: { email: 'admin@example.invalid', account: null }, rules: [], api_versions: {},
  }
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/v2/instance', async (r) => {
    await held
    await r.fulfill({ json: instance })
  })
  await page.goto('/about')
  const bar = page.getByRole('progressbar', { name: 'Loading' })
  await expect(bar).toBeVisible()
  release()
  await expect(page.getByText('A place.')).toBeVisible()
  await expect(bar).toHaveCount(0)
  await expect(page.locator('.refresh-bar, .refresh-bar-edge')).toHaveCount(0)
})

// Going from page to page shows what the client holds, so no bar says it is
// reloading, however long the new page's requests take.
test('opening another page shows no bar', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  await signIn(page)
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: [post] }))
  await page.goto('/')
  await expect(page.getByText('still here')).toBeVisible()
  // The first load's own bar has come and gone, not still to come.
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/v1/bookmarks**', async (r) => {
    await held
    await r.fulfill({ json: [] })
  })
  await page.locator('.sidebar-frame').getByRole('link', { name: 'Saved' }).click()
  await expect(page).toHaveURL(/\/bookmarks$/)
  await page.waitForTimeout(300)
  await expect(page.locator('.refresh-bar, .refresh-bar-edge')).toHaveCount(0)
  release()
})

// Home is all three of its timelines: its button goes to the top of the one
// open, wherever the button is, and not back to the first.
for (const [timeline, word] of [['/local', 'here'], ['/public', 'elsewhere']]) {
  for (const [where, size] of [['rail', { width: 1200, height: 900 }], ['tab bar', { width: 390, height: 844 }], ['drawer', { width: 390, height: 844 }]] as const) {
    test(`Home in the ${where} goes to the top of ${timeline} from down it`, async ({ page }) => {
      await page.setViewportSize(size)
      await signIn(page)
      await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
      await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: [post] }))
      let newest = 101
      // The timelines beside the page's are drawn too on a phone, each with its own words.
      await page.route('**/api/v1/timelines/public**', (r) => {
        const query = new URL(r.request().url()).searchParams
        const its = query.get('local') === 'true' ? 'here' : 'elsewhere'
        const from = Number(query.get('max_id') ?? newest)
        return r.fulfill({ json: Array.from({ length: 20 }, (_, i) => {
          const id = String(from - 1 - i)
          return { ...post, id, uri: `https://example.com/s/${id}`, url: `https://example.com/@bob/${id}`, content: `<p>${its} ${id}.</p>` }
        }) })
      })
      await page.goto(timeline)
      await expect(page.getByText(`${word} 100.`)).toBeVisible()
      await page.getByText(`${word} 85.`).scrollIntoViewIfNeeded()
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100)

      newest = 102
      const home = { name: 'Home', exact: true }
      if (where === 'rail') await page.locator('.sidebar-frame').getByRole('link', home).click()
      else if (where === 'tab bar') await page.locator('.tab-bar').getByRole('link', home).click()
      else {
        await page.getByRole('button', { name: 'Open menu' }).click()
        await page.locator('[data-slot="sidebar"][data-mobile="true"]').getByRole('link', home).click()
      }
      await expect(page.getByText(`${word} 101.`)).toBeVisible()
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
      await expect(page).toHaveURL(timeline)

      // The first timeline is still its own tab's.
      await page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name: 'Following' }).click()
      await expect(page).toHaveURL('/')
      await expect(page.getByText('still here')).toBeVisible()
    })
  }
}
