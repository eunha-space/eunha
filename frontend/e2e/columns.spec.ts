import { expect, test } from '@playwright/test'

const me = {
  id: '1',
  username: 'alice',
  acct: 'alice',
  display_name: 'Alice',
  avatar: '',
  source: { privacy: 'public' },
}

async function signedIn(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: me }))
  await page.route('**/api/v1/notifications/unread_count**', (r) =>
    r.fulfill({ json: { count: 0 } }),
  )
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
}

// The columns are drawn before the code that moves them is here, and the Add
// button comes with it.
const columnsReady = (page: import('@playwright/test').Page) =>
  expect(page.getByRole('button', { name: 'Add a timeline' })).toBeVisible()

// Picking a column up and carrying it somewhere. Two moves rather than one:
// the press has to travel a few pixels before it counts as a drag at all —
// that is what leaves the title its click — and only what follows is carried
// over anything.
async function dragColumn(
  page: import('@playwright/test').Page,
  from: number,
  to: number,
) {
  await columnsReady(page)
  const bar = (await page.locator('.advanced-pane > header').nth(from).boundingBox())!
  const target = (await page.locator('.advanced-pane').nth(to).boundingBox())!
  await page.mouse.move(bar.x + 40, bar.y + 3)
  await page.mouse.down()
  await page.mouse.move(bar.x + 60, bar.y + 3)
  await page.mouse.move(target.x + target.width / 2, bar.y + 3)
  await page.mouse.up()
}

// The nav says Home; the timeline's tab says what the feed is. Both are
// deliberate, and the accessible label stays "Home" so the two never disagree
// for a screen reader.
const currentTab = (page: import('@playwright/test').Page, name: string) =>
  page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name, exact: true })

test('the home column is headed Following', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')

  await expect(currentTab(page, 'Following')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('region', { name: 'Home' })).toBeVisible()
  // And the rail still calls it Home.
  await expect(page.locator('aside').getByRole('link', { name: 'Home' })).toBeVisible()
})

test('local and federated columns are headed by their feed', async ({ page }) => {
  await signedIn(page)
  await page.goto('/local')
  await expect(currentTab(page, 'localhost')).toHaveAttribute('aria-current', 'page')

  await page.goto('/public')
  await expect(currentTab(page, 'Elsewhere')).toHaveAttribute('aria-current', 'page')
})

// Elsewhere is the federated feed without this server's own posts, which
// the site's own feed already shows.
test('the Elsewhere feed asks only for remote posts', async ({ page }) => {
  await signedIn(page)
  const asked: URL[] = []
  await page.route('**/api/v1/timelines/public**', (route) => {
    asked.push(new URL(route.request().url()))
    return route.fulfill({ json: [] })
  })
  await page.goto('/public')
  await expect.poll(() => asked.length).toBeGreaterThan(0)
  expect(asked[0].searchParams.get('remote')).toBe('true')
  expect(asked[0].searchParams.has('local')).toBe(false)
})

// Following has the posts of the people a member follows, so the other two
// feeds leave them out, in what they load and in what they stream.
for (const [path, stream] of [['/local', 'public:local'], ['/public', 'public:remote']]) {
  test(`${path} is asked for without the posts of people followed`, async ({ page }) => {
    await signedIn(page)
    const asked: URL[] = []
    await page.route('**/api/v1/timelines/public**', (route) => {
      asked.push(new URL(route.request().url()))
      return route.fulfill({ json: [] })
    })
    const streamed: string[] = []
    await page.routeWebSocket(/\/api\/v1\/streaming/, (ws) => {
      ws.onMessage((message) => {
        const { type, stream } = JSON.parse(String(message))
        if (type === 'subscribe' && new URL(ws.url()).searchParams.get('exclude_following') === 'true') streamed.push(stream)
      })
    })
    await page.goto(path)
    await expect(page.getByText('Nothing here from people you don’t follow yet.')).toBeVisible()
    expect(asked[0].searchParams.get('exclude_following')).toBe('true')
    await expect.poll(() => streamed).toContain(stream)
  })
}

// The advanced layout is off unless asked for, which is the whole point of
// gating it — the default stays one column.
test('the advanced layout is opt-in and remembers its panes', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await expect(page.locator('.advanced-pane')).toHaveCount(0)

  await page.goto('/settings/preferences/appearance')
  await page.getByRole('switch', { name: 'Advanced layout' }).click()

  await page.goto('/')
  await expect(page.locator('.advanced-pane')).toHaveCount(3)

  // Closing one sticks across a reload, because it is stored, not just state.
  await page.getByRole('button', { name: 'Close localhost' }).click()
  await expect(page.locator('.advanced-pane')).toHaveCount(2)
  await page.reload()
  await expect(page.locator('.advanced-pane')).toHaveCount(2)

  // Only what is missing is offered back.
  await page.getByRole('button', { name: 'Add a timeline' }).click()
  await expect(page.getByRole('menuitem')).toContainText(['localhost'])
})

// In limited federation mode the federated feed is offered nowhere, so the
// advanced layout neither offers it as a column nor shows one stored earlier.
test('in limited federation mode, the advanced layout has no federated column', async ({ page }) => {
  await signedIn(page)
  await page.addInitScript(() => {
    localStorage.setItem('eunha:panes', 'on')
    localStorage.setItem('eunha:panes:list', JSON.stringify(['home', 'public']))
  })
  await page.route('**/api/v2/instance', (r) => r.fulfill({
    json: {
      domain: 'community.example', title: 'Community', icon: [], registrations: { enabled: false },
      configuration: { timelines_access: { live_feeds: { local: 'public', remote: 'public' } }, limited_federation: true },
    },
  }))
  await page.goto('/')

  await expect(page.locator('.advanced-pane')).toHaveCount(1)
  await page.getByRole('button', { name: 'Add a timeline' }).click()
  await expect(page.getByRole('menuitem')).toHaveText(['Notifications', 'localhost', 'Messages'])
})

// It opens on the two panes a second column is *for* — the feed and what is
// addressed to you — plus one more to choose.
test('the advanced layout opens on timeline, notifications and one more', async ({
  page,
}) => {
  await signedIn(page)
  await page.goto('/settings/preferences/appearance')
  await page.getByRole('switch', { name: 'Advanced layout' }).click()
  await page.goto('/')
  await columnsReady(page)

  const titles = page.locator('.advanced-pane > header button').first()
  await expect(titles).toHaveText('Following')
  await expect(page.locator('.advanced-pane')).toHaveCount(3)
  await expect(
    page
      .locator('.advanced-pane')
      .nth(1)
      .getByRole('button', { name: 'Notifications', exact: true }),
  ).toBeVisible()
})

// The rail's default `left` follows a centred reading column, which this
// layout does not have — unpinned, it lands on top of the first pane on any
// wide screen. Checked at a width where the old positioning overlapped by
// 200px.
test('the rail does not overlap the first pane on a wide screen', async ({ page }) => {
  await signedIn(page)
  await page.goto('/settings/preferences/appearance')
  await page.getByRole('switch', { name: 'Advanced layout' }).click()

  for (const width of [1280, 1600, 2200]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/')
    await columnsReady(page)
    const rail = await page.locator('aside.sidebar-frame').boundingBox()
    const panes = await page.locator('.advanced-frame').boundingBox()
    expect(rail, `rail missing at ${width}`).not.toBeNull()
    expect(panes, `panes missing at ${width}`).not.toBeNull()
    expect(rail!.x + rail!.width, `overlap at ${width}px`).toBeLessThanOrEqual(panes!.x)
  }
})

// A layout showing nothing is not a state worth being able to reach, so the
// last pane's close button goes dead rather than emptying the frame.
test('the last pane cannot be closed', async ({ page }) => {
  await signedIn(page)
  await page.goto('/settings/preferences/appearance')
  await page.getByRole('switch', { name: 'Advanced layout' }).click()
  await page.goto('/')
  await columnsReady(page)

  await page.getByRole('button', { name: 'Close localhost' }).click()
  await page.getByRole('button', { name: 'Close Notifications' }).click()
  await expect(page.locator('.advanced-pane')).toHaveCount(1)

  const close = page.getByRole('button', { name: 'Close Following' })
  await expect(close).toBeDisabled()
  await close.click({ force: true })
  await expect(page.locator('.advanced-pane')).toHaveCount(1)
})

// The order of the columns is the reader's, not ours. Dragging a bar is how a
// pointer says so.
test('a column can be dragged into a new place, and it sticks', async ({ page }) => {
  await signedIn(page)
  await page.goto('/settings/preferences/appearance')
  await page.getByRole('switch', { name: 'Advanced layout' }).click()
  await page.goto('/')
  await columnsReady(page)

  const titles = page.locator('.advanced-pane > header > button')
  await expect(titles).toHaveText(['Following', 'Notifications', 'localhost'])

  // Local, from the far end, onto Following at the near one.
  await dragColumn(page, 2, 0)
  await expect(titles).toHaveText(['localhost', 'Following', 'Notifications'])

  // Stored, not just state: an order that forgets itself on reload is not an
  // order anybody would arrange.
  await page.reload()
  await expect(titles).toHaveText(['localhost', 'Following', 'Notifications'])

  // And the whole row in one pass, which is the case that would land short of
  // where it was dropped if the order were settled from the last thing the
  // pointer happened to be over.
  await dragColumn(page, 0, 2)
  await expect(titles).toHaveText(['Following', 'Notifications', 'localhost'])
})

// The bar is the grip, all of it: the title, the space either side of it, the
// padding above and below. Only the controls at the end are not, because
// pressing Close is not a way to start moving a column.
test('the whole bar is the grip, except the close button', async ({ page }) => {
  await signedIn(page)
  await page.goto('/settings/preferences/appearance')
  await page.getByRole('switch', { name: 'Advanced layout' }).click()
  await page.goto('/')
  await columnsReady(page)

  const titles = page.locator('.advanced-pane > header > button')

  // `dragColumn` presses the bar 3px from its top edge, above the title and
  // clear of every control in it.
  await dragColumn(page, 0, 1)
  await expect(titles).toHaveText(['Notifications', 'Following', 'localhost'])

  // The close button moves nothing — nor does the refused drag leave a click
  // behind that closes the column.
  const close = page.getByRole('button', { name: 'Close Notifications' })
  const cb = (await close.boundingBox())!
  await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2)
  await page.mouse.down()
  await page.mouse.move(cb.x + 100, cb.y)
  await page.mouse.move(cb.x + 200, cb.y)
  await page.mouse.up()
  await expect(titles).toHaveText(['Notifications', 'Following', 'localhost'])
  await expect(page.locator('.advanced-pane')).toHaveCount(3)
})

// The bar says it can be picked up by the cursor it shows, and the title is
// the widest part of it. A button carries a cursor of its own, so left alone
// the grip looks like it stops at the padding around the words.
test('the whole bar shows a cursor that says it can be dragged', async ({ page }) => {
  await signedIn(page)
  await page.goto('/settings/preferences/appearance')
  await page.getByRole('switch', { name: 'Advanced layout' }).click()
  await page.goto('/')
  await columnsReady(page)
  await expect(page.locator('.advanced-pane').first()).toBeVisible()

  const cursors = await page.evaluate(() => {
    const bar = document.querySelector('.advanced-pane > header')!
    const buttons = bar.querySelectorAll('button')
    return {
      bar: getComputedStyle(bar).cursor,
      title: getComputedStyle(buttons[0]).cursor,
      close: getComputedStyle(buttons[1]).cursor,
    }
  })
  expect(cursors.bar).toBe('grab')
  expect(cursors.title).toBe('grab')
  // And the close button does not claim to be a grip, because it is not one.
  expect(cursors.close).not.toBe('grab')
})

// The bar being a handle must not cost the title its click: pressing on the
// handle is where a drag begins, and a press that never moves is still a
// click that glides the column's list back to the top.
test('the title still scrolls its column to the top', async ({ page }) => {
  await signedIn(page)
  await page.goto('/settings/preferences/appearance')
  await page.getByRole('switch', { name: 'Advanced layout' }).click()
  await page.goto('/')
  await columnsReady(page)

  const list = page.locator('.advanced-pane').first().locator(':scope > .overflow-y-auto')
  await list.evaluate((el) => {
    const filler = document.createElement('div')
    filler.style.height = '5000px'
    el.append(filler)
    el.scrollTop = 2000
  })
  await page.locator('.advanced-pane > header > button').first().click()
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  await expect(page.locator('.advanced-pane > header > button')).toHaveText([
    'Following',
    'Notifications',
    'localhost',
  ])
})

// Creeping across a boundary a few pixels at a time settles on one order
// rather than swapping back and forth across it. This is what the hand-rolled
// version got wrong — it asked what was under the cursor, and a column sliding
// into its new place is drawn where it used to be for as long as the slide
// lasts — so it is worth keeping asked of whatever does the dragging.
test('creeping across a boundary settles on one order', async ({ page }) => {
  await signedIn(page)
  await page.goto('/settings/preferences/appearance')
  await page.getByRole('switch', { name: 'Advanced layout' }).click()
  await page.goto('/')
  await columnsReady(page)

  const header = page.locator('.advanced-pane > header').first()
  const hb = (await header.boundingBox())!
  const second = (await page.locator('.advanced-pane').nth(1).boundingBox())!

  await page.mouse.move(hb.x + 40, hb.y + 3)
  await page.mouse.down()
  for (let x = hb.x + 60; x < second.x + second.width - 20; x += 12) {
    await page.mouse.move(x, hb.y + 3)
  }
  await page.mouse.up()

  const titles = page.locator('.advanced-pane > header > button')
  await expect(titles).toHaveText(['Notifications', 'Following', 'localhost'])
})

// What follows the cursor is the column itself: dnd-kit lifts this very
// element and leaves a placeholder holding its place in the row, rather than
// drawing a copy. A copy would be a second live timeline for as long as the
// drag lasted.
test('the column itself is what is dragged', async ({ page }) => {
  await signedIn(page)
  await page.goto('/settings/preferences/appearance')
  await page.getByRole('switch', { name: 'Advanced layout' }).click()
  await page.goto('/')
  await columnsReady(page)

  const first = page.locator('.advanced-pane').first()
  const hb = (await first.locator('header').boundingBox())!
  const second = (await page.locator('.advanced-pane').nth(1).boundingBox())!

  await page.mouse.move(hb.x + 40, hb.y + 3)
  await page.mouse.down()
  await page.mouse.move(hb.x + 120, hb.y + 3)
  await expect(first).toHaveAttribute('data-dnd-dragging', 'true')
  await expect(page.locator('[data-dnd-placeholder]')).toHaveCount(1)

  await page.mouse.move(second.x + second.width / 2, hb.y + 3)
  await page.mouse.up()
  await expect(first).not.toHaveAttribute('data-dnd-dragging', 'true')
})

// A column that moves aside has to be seen doing it, or the row simply differs
// from one frame to the next and the reader has to work out what changed.
test('columns slide into their new places', async ({ page }) => {
  await signedIn(page)
  await page.goto('/settings/preferences/appearance')
  await page.getByRole('switch', { name: 'Advanced layout' }).click()
  await page.goto('/')
  await columnsReady(page)

  const titles = page.locator('.advanced-pane > header > button')
  const header = page.locator('.advanced-pane > header').first()
  const hb = (await header.boundingBox())!
  const second = (await page.locator('.advanced-pane').nth(1).boundingBox())!

  await page.mouse.move(hb.x + 40, hb.y + 3)
  await page.mouse.down()
  await page.mouse.move(hb.x + 120, hb.y + 3)
  await page.mouse.move(second.x + second.width / 2, hb.y + 3)

  // The one shoved aside is animating, not simply redrawn somewhere else.
  const animating = await page.evaluate(() =>
    [...document.querySelectorAll('.advanced-pane')].filter(
      (pane) => pane.getAnimations().length > 0,
    ).length,
  )
  await page.mouse.up()
  expect(animating).toBeGreaterThan(0)
  await expect(titles).toHaveText(['Notifications', 'Following', 'localhost'])
})

// Escape abandons a drag in progress, and the row goes back to the order it
// was picked up from. Letting go anywhere else keeps what is on screen: the
// columns move aside as the pointer passes, so what you see when you release
// is what you get, whether or not you release over the row.
test('escape abandons a drag; letting go keeps what is shown', async ({ page }) => {
  await signedIn(page)
  await page.goto('/settings/preferences/appearance')
  await page.getByRole('switch', { name: 'Advanced layout' }).click()
  await page.goto('/')
  await columnsReady(page)

  const titles = page.locator('.advanced-pane > header > button')
  const hb = (await page.locator('.advanced-pane > header').first().boundingBox())!
  const last = (await page.locator('.advanced-pane').nth(2).boundingBox())!

  await page.mouse.move(hb.x + 40, hb.y + 3)
  await page.mouse.down()
  await page.mouse.move(hb.x + 60, hb.y + 3)
  await page.mouse.move(last.x + last.width / 2, hb.y + 3)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(titles).toHaveText(['Following', 'Notifications', 'localhost'])

  // Released below the row rather than on it, having passed over the third
  // column: the order it was left in is the order it keeps.
  await page.mouse.move(hb.x + 40, hb.y + 3)
  await page.mouse.down()
  await page.mouse.move(hb.x + 60, hb.y + 3)
  await page.mouse.move(last.x + last.width / 2, hb.y + 3)
  await page.mouse.move(last.x + last.width / 2, last.y + last.height + 60)
  await page.mouse.up()
  await expect(titles).toHaveText(['Notifications', 'localhost', 'Following'])
  await page.reload()
  await expect(titles).toHaveText(['Notifications', 'localhost', 'Following'])
})

// Dragging is the only move a mouse offers and the one nothing else can make,
// so the bar is a handle for the keyboard too: pick the column up, move it,
// put it down — the pattern the library announces to screen readers, rather
// than one of our own.
test('a column can be moved with the keyboard', async ({ page }) => {
  await signedIn(page)
  await page.goto('/settings/preferences/appearance')
  await page.getByRole('switch', { name: 'Advanced layout' }).click()
  await page.goto('/')
  await columnsReady(page)

  const titles = page.locator('.advanced-pane > header > button')
  await page.locator('.advanced-pane > header').first().focus()
  await page.keyboard.press('Space')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Space')
  await expect(titles).toHaveText(['Notifications', 'Following', 'localhost'])

  // And Escape puts it back rather than leaving it where it had got to.
  await page.locator('.advanced-pane > header').nth(1).focus()
  await page.keyboard.press('Space')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Escape')
  await expect(titles).toHaveText(['Notifications', 'Following', 'localhost'])
})

// The right sidebar sits beside one reading column; the advanced layout's
// columns fill that room, so it keeps out of their way.
test('the advanced layout leaves the right sidebar out', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await signedIn(page)
  await page.goto('/')
  await expect(page.locator('.right-sidebar')).toBeVisible()
  await page.goto('/settings/preferences/appearance')
  await page.getByRole('switch', { name: 'Advanced layout' }).click()
  await page.goto('/')
  await columnsReady(page)
  await expect(page.locator('.advanced-pane')).toHaveCount(3)
  await expect(page.locator('.right-sidebar')).toBeHidden()
})

// The layout's code comes in a file of its own. Until it is here the columns
// stand where they will be, and the loading bar is on their headers rather than
// across a reading column this layout does not have.
test('the first loading bar is on the columns while their code is fetched', async ({ page }) => {
  await signedIn(page)
  await page.addInitScript(() => localStorage.setItem('eunha:panes', 'on'))
  // Held, so the page is still loading when the bar is looked for.
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/v1/accounts/verify_credentials**', async (r) => {
    await held
    await r.fulfill({ json: me })
  })
  let arrive: () => void = () => {}
  const code = new Promise<void>((resolve) => { arrive = resolve })
  await page.route(/\/advanced-layout[.-]/, async (r) => {
    await code
    await r.continue()
  })
  await page.goto('/')

  const add = page.getByRole('button', { name: 'Add a timeline' })
  const bars = page.locator('.advanced-pane > header').getByRole('progressbar', { name: 'Loading' })
  await expect(bars).toHaveCount(3)
  await expect(add).toHaveCount(0)
  await expect(page.locator('.refresh-bar')).toHaveCount(0)

  arrive()
  await expect(add).toBeVisible()
  await expect(bars).toHaveCount(3)
  await expect(page.locator('.refresh-bar')).toHaveCount(0)

  release()
  await expect(page.getByRole('progressbar')).toHaveCount(0)
})
