import { expect, test, type Page } from '@playwright/test'

// `/api/v2/instance` with the live feed access settings in
// `configuration.timelines_access`, and eunha's
// `configuration.limited_federation`.
async function liveFeedAccess(page: Page, remote: string, local = 'public', limited = false) {
  await page.route('**/api/v2/instance', (r) => r.fulfill({
    json: {
      domain: 'community.example',
      title: 'Community',
      icon: [],
      registrations: { enabled: false },
      configuration: {
        translation: { enabled: false },
        timelines_access: { live_feeds: { local, remote } },
        limited_federation: limited,
      },
    },
  }))
}

test('the sidebar retains the server’s name while instance details refresh after navigation', async ({ page }) => {
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({
    json: {
      domain: 'community.example', title: 'Community', icon: [], registrations: { enabled: false },
      configuration: { timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
    },
  }))
  await page.clock.install()
  await page.goto('/')
  const name = page.locator('aside.sidebar-frame').getByText('Community', { exact: true })
  await expect(name).toBeVisible()

  // Hold the refresh open: a remounted sidebar must render its cached name
  // before the request finishes, including when that request fails.
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/v2/instance', async (r) => {
    await held
    await r.abort()
  })
  // The instance is asked for again once a minute has passed.
  await page.clock.fastForward(61_000)
  const refresh = page.waitForRequest('**/api/v2/instance')
  await page.locator('aside.sidebar-frame').getByRole('link', { name: 'This server' }).click()
  await refresh
  await expect(page).toHaveURL(/\/local$/)
  await expect(name).toBeVisible()
  release()
  await expect(name).toBeVisible()
})

// The home and local timelines used to be a tab strip inside the column. They are rows
// in the rail now, which is the whole point of the change — so the test is
// that they navigate from there, and that the strip is gone.
test('the rail carries the timelines, and no tab strip remains', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({
      json: {
        id: '1',
        acct: 'alice',
        username: 'alice',
        display_name: 'Alice',
        avatar: '',
        source: { privacy: 'public' },
      },
    }),
  )
  await page.route('**/api/v1/notifications/unread_count**', (r) =>
    r.fulfill({ json: { count: 0 } }),
  )
  await liveFeedAccess(page, 'authenticated')

  await page.goto('/')
  const rail = page.locator('aside')
  for (const label of ['Home', 'Messages', 'Saved']) {
    await expect(rail.getByRole('link', { name: label })).toBeVisible()
  }

  // The timelines other than home are in More.
  const more = rail.getByRole('button', { name: 'More places' })
  await more.click()
  await page.getByRole('menuitem', { name: 'This server' }).click()
  await expect(page).toHaveURL(/\/local$/)
  await more.click()
  await page.getByRole('menuitem', { name: 'Other servers' }).click()
  await expect(page).toHaveURL(/\/public$/)
})

// Signed out, "/" *is* the local timeline, so that row has to own both paths
// or a visitor lands on a page with nothing lit.
test('signed out, the local row owns the root path', async ({ page }) => {
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await liveFeedAccess(page, 'public')
  await page.goto('/')

  await expect(page.locator('aside').getByRole('link', { name: 'Other servers' })).toBeVisible()
  const local = page.locator('aside').getByRole('link', { name: 'This server' })
  await expect(local).toHaveClass(/bg-muted/)
  // And there is still a way to change the theme without an account menu.
  await expect(page.getByRole('group', { name: 'Theme' })).toBeVisible()
})

// Mastodon's navigation offers a live feed only to whoever may read it:
// `authenticated` keeps the federated timeline from visitors.
test('signed out, the federated row follows remote_live_feed_access', async ({ page }) => {
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await liveFeedAccess(page, 'authenticated')
  await page.goto('/')

  const rail = page.locator('aside')
  await expect(rail.getByRole('link', { name: 'This server' })).toBeVisible()
  await expect(rail.getByRole('link', { name: 'Other servers' })).toHaveCount(0)
})

// A visitor who opens `/public` anyway lands on the front page, and asks for
// nothing beyond the local timeline on the way.
test('signed out, /public goes to / unless remote_live_feed_access is public', async ({ page }) => {
  const asked: string[] = []
  await page.route('**/api/v1/timelines/**', (r) => {
    asked.push(r.request().url())
    return r.fulfill({ json: [] })
  })
  await liveFeedAccess(page, 'authenticated')
  await page.goto('/public')
  await expect(page).toHaveURL(/\/$/)
  expect(asked.every((url) => url.includes('local=true'))).toBe(true)

  await liveFeedAccess(page, 'public')
  await page.goto('/public')
  await expect(
    page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name: 'Other servers' }),
  ).toHaveAttribute('aria-current', 'page')
  await expect(page).toHaveURL(/\/public$/)
})

// And `local_live_feed_access` does the same for the local row.
test('signed out, the local row follows local_live_feed_access', async ({ page }) => {
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await liveFeedAccess(page, 'public', 'authenticated')
  await page.goto('/explore')

  const rail = page.locator('aside')
  await expect(rail.getByRole('link', { name: 'Other servers' })).toBeVisible()
  await expect(rail.getByRole('link', { name: 'This server' })).toHaveCount(0)
})

// With the feeds `disabled`, Mastodon's client shows them to a role whose
// permissions carry `view_feeds` (0x100000) and reads that bit alone, so
// `administrator` by itself does not.
for (const [role, permissions, shown] of [
  ['view_feeds', String(0x100000), true],
  ['administrator', '1', false],
  ['no', '0', false],
] as const) {
  test(`with live feeds disabled, a ${role} role ${shown ? 'sees' : 'does not see'} them`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
      localStorage.setItem('eunha:active-account', '1')
    })
    await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
    await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
      id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '',
      source: { privacy: 'public' }, role: { id: '2', name: 'Role', permissions },
    } }))
    await liveFeedAccess(page, 'disabled', 'disabled')
    await page.goto('/')

    const rail = page.locator('aside')
    await expect(rail.getByRole('link', { name: 'Home' })).toBeVisible()
    await rail.getByRole('button', { name: 'More places' }).click()
    await expect(page.getByRole('menuitem', { name: 'Lists' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'This server' })).toHaveCount(shown ? 1 : 0)
    await expect(page.getByRole('menuitem', { name: 'Other servers' })).toHaveCount(shown ? 1 : 0)
  })
}

// In limited federation mode the instance keeps to itself, so nobody is
// offered the federated feed, whatever `remote_live_feed_access` says: not
// in More, the wide sidebar, the phone menu or the palette, and `/public`
// goes home (`federated-row-hidden-in-limited-federation`).
test('in limited federation mode, the federated feed is offered nowhere', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  const asked: string[] = []
  await page.route('**/api/v1/timelines/**', (r) => {
    asked.push(r.request().url())
    return r.fulfill({ json: [] })
  })
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v2/search**', (r) => r.fulfill({ json: { accounts: [], hashtags: [], statuses: [] } }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '',
    source: { privacy: 'public' },
  } }))
  await liveFeedAccess(page, 'public', 'public', true)
  await page.goto('/')

  const rail = page.locator('aside.sidebar-frame')
  await rail.getByRole('button', { name: 'More places' }).click()
  await expect(page.getByRole('menuitem')).toHaveText(['Search', 'This server', 'Lists', 'Hashtags'])
  await page.keyboard.press('Escape')

  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('dialog').getByRole('combobox').fill('Other servers')
  await expect(page.getByRole('option', { name: 'Other servers', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')

  await page.goto('/public')
  await expect(page).toHaveURL(/\/$/)
  expect(asked.some((url) => /timelines\/public(?!\?.*local=true)/.test(url))).toBe(false)

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const sidebar = page.getByRole('complementary', { name: 'Sidebar' })
  await expect(sidebar.getByRole('link', { name: 'This server' })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Other servers' })).toHaveCount(0)

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.locator('header.mobile-header').getByRole('button', { name: 'Open menu' }).click()
  const drawer = page.locator('[data-mobile="true"][data-slot="sidebar"]')
  await expect(drawer.getByRole('link', { name: 'Search' })).toBeVisible()
  await expect(drawer.getByRole('link', { name: 'Other servers' })).toHaveCount(0)
  // Nor the timeline's tabs.
  await page.keyboard.press('Escape')
  const tabs = page.getByRole('navigation', { name: 'Timelines' })
  await expect(tabs.getByRole('link')).toHaveText(['Following', 'This server'])
})

// Signed in, the rail lists where you go most, then More with the other
// places, then New post; Scheduled posts follows only while one waits.
test('signed in, the rail leads with your places and folds the feeds into More', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '',
    source: { privacy: 'public' },
  } }))
  let scheduled: unknown[] = []
  await page.route('**/api/v1/scheduled_statuses**', (r) => r.fulfill({ json: scheduled }))
  await liveFeedAccess(page, 'public')
  await page.goto('/')

  const rail = page.locator('aside.sidebar-frame')
  await expect(rail.getByRole('navigation').getByRole('link')).toHaveText([
    'Home', 'Explore', 'Notifications', 'Messages', 'Saved', 'Profile', 'About',
  ])
  await expect(rail.getByRole('link', { name: 'Profile' })).toHaveAttribute('href', '/@alice')
  await rail.getByRole('button', { name: 'More places' }).click()
  await expect(page.getByRole('menuitem')).toHaveText(['Search', 'This server', 'Other servers', 'Lists', 'Hashtags'])
  await page.keyboard.press('Escape')
  await expect(rail.getByRole('link', { name: 'Scheduled posts' })).toHaveCount(0)

  // A tall window has room for the two feeds, and only the rest are folded.
  await page.setViewportSize({ width: 1024, height: 1300 })
  const feed = rail.getByRole('link', { name: 'Other servers' })
  await expect(feed).toBeVisible()
  await expect(rail.getByRole('navigation').getByRole('link')).toHaveText([
    'Home', 'Explore', 'Notifications', 'Messages', 'Saved', 'Profile', 'About', 'This server', 'Other servers',
  ])
  await rail.getByRole('button', { name: 'More places' }).click()
  await expect(page.getByRole('menuitem')).toHaveText(['Search', 'Lists', 'Hashtags'])
  // Escape pressed as the menu is still opening is lost.
  await expect(page.getByRole('menu')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menuitem')).toHaveCount(0)
  await feed.click()
  await expect(page).toHaveURL(/\/public$/)
  await expect(feed).toHaveClass(/bg-muted /)
  // Wide as well, the right sidebar has them.
  await page.setViewportSize({ width: 1440, height: 1300 })
  await expect(feed).toBeHidden()
  await page.setViewportSize({ width: 1280, height: 720 })
  await expect(feed).toHaveCount(0)

  scheduled = [{ id: '1', scheduled_at: '2030-01-01T00:00:00Z', params: { text: 'later' }, media_attachments: [] }]
  await page.evaluate(() => window.dispatchEvent(new Event('eunha:scheduled-changed')))
  await expect(rail.getByRole('link', { name: 'Scheduled posts' })).toBeVisible()
})

// With the `trends` setting off there is nothing for Explore to show, so,
// as in Mastodon's rail, Search takes its place and leaves More.
test('with trends off, Search takes the place of Explore in the rail', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  // The server writes the setting into the page; the dev server does not.
  await page.route((url) => url.pathname === '/', async (r) => {
    const response = await r.fetch()
    const body = (await response.text()).replace('</head>', '<meta name="trends-enabled" content="false" /></head>')
    await r.fulfill({ response, body })
  })
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '',
    source: { privacy: 'public' },
  } }))
  await liveFeedAccess(page, 'public')
  await page.goto('/')

  const rail = page.locator('aside.sidebar-frame')
  await expect(rail.getByRole('navigation').getByRole('link')).toHaveText([
    'Home', 'Search', 'Notifications', 'Messages', 'Saved', 'Profile', 'About',
  ])
  await rail.getByRole('button', { name: 'More places' }).click()
  await expect(page.getByRole('menuitem')).toHaveText(['This server', 'Other servers', 'Lists', 'Hashtags'])
})

// Search is a member's: signed out, with nothing to explore, the rail offers
// neither Explore nor Search in its place, and the wide sidebar has no
// search box.
test('signed out, an empty Explore leaves no Search in its place', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route((url) => url.pathname === '/', async (r) => {
    const response = await r.fetch()
    const body = (await response.text()).replace('</head>', '<meta name="trends-enabled" content="false" /></head>')
    await r.fulfill({ response, body })
  })
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/trends/**', (r) => r.fulfill({ json: [] }))
  await liveFeedAccess(page, 'public')
  await page.goto('/')

  const rail = page.locator('aside.sidebar-frame')
  await expect(rail.getByRole('navigation').getByRole('link')).toHaveText(['This server', 'Other servers', 'About'])
  await expect(page.getByRole('complementary', { name: 'Sidebar' })).toBeVisible()
  await expect(page.getByRole('search')).toHaveCount(0)
})

// The account card is one button: it opens the menu, and Profile is there.
test('the account card opens its menu instead of the profile', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '',
    source: { privacy: 'public' },
  } }))
  await page.goto('/local')
  await page.locator('aside').getByText('@alice').click()
  await expect(page.getByRole('menuitem', { name: 'Settings' })).toBeVisible()
  await expect(page).toHaveURL(/\/local$/)
})
