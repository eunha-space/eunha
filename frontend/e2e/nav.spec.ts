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

// A member's local and federated timelines are tabs over the timeline, not
// rows in the rail, whose Home stays lit on each of them.
test('signed in, the live feeds are tabs under Home and not rows in the rail', async ({ page }) => {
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

  const home = rail.getByRole('link', { name: 'Home' })
  const tabs = page.getByRole('navigation', { name: 'Timelines' })
  for (const [name, path] of [['This server', /\/local$/], ['Other servers', /\/public$/]] as const) {
    await expect(rail.getByRole('link', { name })).toHaveCount(0)
    await tabs.getByRole('link', { name }).click()
    await expect(page).toHaveURL(path)
    await expect(home).toHaveClass(/bg-muted /)
  }
  await page.goto('/bookmarks')
  await expect(home).not.toHaveClass(/bg-muted /)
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
    const tabs = page.getByRole('navigation', { name: 'Timelines' })
    await expect(tabs.getByRole('link')).toHaveText(shown ? ['Following', 'This server', 'Other servers'] : ['Following'])
  })
}

// In limited federation mode the instance keeps to itself, so nobody is
// offered the federated feed, whatever `remote_live_feed_access` says: not
// in the timeline's tabs, the rail, the phone menu or the palette, and `/public`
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
  const tabs = page.getByRole('navigation', { name: 'Timelines' })
  await expect(tabs.getByRole('link')).toHaveText(['Following', 'This server'])
  await expect(rail.getByRole('link', { name: 'Other servers' })).toHaveCount(0)

  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('dialog').getByRole('combobox').fill('Other servers')
  await expect(page.getByRole('option', { name: 'Other servers', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')

  await page.goto('/public')
  await expect(page).toHaveURL(/\/$/)
  expect(asked.some((url) => /timelines\/public(?!\?.*local=true)/.test(url))).toBe(false)

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(rail.getByRole('link', { name: 'Home' })).toBeVisible()
  await expect(rail.getByRole('link', { name: 'Other servers' })).toHaveCount(0)

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.locator('header.mobile-header').getByRole('button', { name: 'Open menu' }).click()
  const drawer = page.locator('[data-mobile="true"][data-slot="sidebar"]')
  await expect(drawer.getByRole('link', { name: 'Home' })).toBeVisible()
  await expect(drawer.getByRole('link', { name: 'Other servers' })).toHaveCount(0)
  // Nor the timeline's tabs.
  await page.keyboard.press('Escape')
  await expect(tabs.getByRole('link')).toHaveText(['Following', 'This server'])
})

// Signed in, the rail lists where you go most, then New post, then the feeds
// at every window size, with no More menu and no rules between them: Search
// is a button beside the server's name, the pages that manage lists and
// hashtags are links by the Feeds heading, and About is in the account menu.
// Scheduled posts follows New post only while one waits.
test('signed in, the rail leads with your places and lists your feeds', async ({ page }) => {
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
  await page.route('**/api/v1/lists', (r) => r.fulfill({ json: [{ id: '7', title: 'Friends' }] }))
  await page.route('**/api/v1/followed_tags**', (r) => r.fulfill({ json: [{ name: 'rust', url: '' }] }))
  await liveFeedAccess(page, 'public')
  await page.goto('/')

  const rail = page.locator('aside.sidebar-frame')
  await expect(rail.getByRole('navigation').getByRole('link')).toHaveText([
    'Home', 'Explore', 'Notifications', 'Messages', 'Saved', 'Profile', 'Friends', '#rust',
  ])
  await expect(rail.getByRole('link', { name: 'Profile' })).toHaveAttribute('href', '/@alice')
  await expect(rail.getByRole('link', { name: 'Search' })).toHaveAttribute('href', '/search')
  await expect(rail.locator('[data-slot="separator"], .border-t')).toHaveCount(0)
  await rail.getByRole('button', { name: 'Account menu' }).click()
  await expect(page.getByRole('menuitem')).toHaveText(['Add account', 'Settings', 'About', 'Sign out @alice'])
  // Escape pressed as the menu is still opening is lost.
  await expect(page.getByRole('menu')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menuitem')).toHaveCount(0)
  await expect(rail.getByRole('link', { name: 'Scheduled posts' })).toHaveCount(0)

  // Short, tall and wide, beside the right sidebar, the feeds stay. In a
  // short window the rail scrolls, and the account stays at its foot.
  const feed = rail.getByRole('group', { name: 'Feeds' }).getByRole('link', { name: 'Friends' })
  for (const [width, height] of [[1024, 560], [1024, 1300], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    await expect(feed).toBeVisible()
    await expect(rail.getByRole('button', { name: 'Account menu' })).toBeInViewport()
  }
  await feed.click()
  await expect(page).toHaveURL(/\/lists\/7$/)
  // Open, its row keeps the ground without the pill's rounding.
  await expect(feed).toHaveClass(/bg-muted /)
  await expect(feed).toHaveClass(/rounded-none/)

  scheduled = [{ id: '1', scheduled_at: '2030-01-01T00:00:00Z', params: { text: 'later' }, media_attachments: [] }]
  await page.evaluate(() => window.dispatchEvent(new Event('eunha:scheduled-changed')))
  await expect(rail.getByRole('link', { name: 'Scheduled posts' })).toBeVisible()
})

// A member with no lists or followed hashtags has no Feeds, and is not shown
// its heading while the answer is on its way either (`empty-feeds-hidden`).
test('Feeds does not show before it is known to hold anything', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/v1/lists', async (r) => {
    await held
    await r.fulfill({ json: [] })
  })
  await page.route('**/api/v1/followed_tags**', (r) => r.fulfill({ json: [] }))
  await liveFeedAccess(page, 'public')
  const asked = page.waitForRequest('**/api/v1/lists')
  await page.goto('/')
  await asked

  const rail = page.locator('aside.sidebar-frame')
  await expect(rail.getByRole('link', { name: 'Home' })).toBeVisible()
  await expect(rail.getByRole('group', { name: 'Feeds' })).toHaveCount(0)
  const answered = page.waitForResponse('**/api/v1/lists')
  release()
  await answered
  await expect(rail.getByRole('group', { name: 'Feeds' })).toHaveCount(0)
})

// With the `trends` setting off and nobody in the directory there is nothing
// for Explore to show, so, as in Mastodon's rail, Search takes its place, and no button beside the
// server's name repeats it.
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
    'Home', 'Search', 'Notifications', 'Messages', 'Saved', 'Profile',
  ])
  await expect(rail.getByRole('link', { name: 'Search' })).toHaveCount(1)
})

// The directory's people are something to explore without trends, and on a
// phone, with no right sidebar, the tab bar is the way to them.
for (const [where, width] of [['rail', 1280], ['tab bar', 390]] as const) {
  test(`with trends off, people in the directory keep Explore in the ${where}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
      localStorage.setItem('eunha:active-account', '1')
    })
    await page.route((url) => url.pathname === '/', async (r) => {
      const response = await r.fetch()
      const body = (await response.text()).replace(
        '</head>',
        '<meta name="trends-enabled" content="false" /><meta name="directory-has-people" content="true" /></head>',
      )
      await r.fulfill({ response, body })
    })
    await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
    await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
      id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '',
      source: { privacy: 'public' },
    } }))
    await page.goto('/')

    await expect(
      page.getByRole('navigation').getByRole('link', { name: 'Explore', exact: true }).filter({ visible: true }),
    ).toHaveCount(1)
  })
}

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

// The account card is one button: it opens the menu, and Settings is there.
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
