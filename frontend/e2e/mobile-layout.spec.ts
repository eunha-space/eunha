import { expect, test } from '@playwright/test'

import { openedAccounts } from './drawer.ts'

// Phone-sized. Nothing here needs a backend: the layout is chosen from
// localStorage before the first request, and every feed below will fail to
// load — which is not what any of this asserts.
const signedInWithAdvancedOn = async (page: import('@playwright/test').Page) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'e2e-layout-only', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    localStorage.setItem('eunha:panes', 'on')
  })
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test('the advanced layout gives way to the single column', async ({ page }) => {
    await signedInWithAdvancedOn(page)
    await page.goto('/')

    // Not merely hidden: a row of 24rem panes has no reading of a 375px screen
    // worth rendering, and three panes would each mount a feed of their own.
    await expect(page.locator('.page-frame')).toBeVisible()
    await expect(page.locator('.advanced-pane')).toHaveCount(0)
    await expect(page.locator('.advanced-frame')).toHaveCount(0)
  })

  test('the timeline does not scroll sideways', async ({ page }) => {
    await page.goto('/local')
    await expect(page.locator('.page-frame')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })

  // The menu button used to be half off the screen on a column page, because
  // `TopBar` is mounted outside the frame there and inside it on a
  // `.page-frame` page. Both are checked: the fix is a shared margin, so one
  // passing says nothing about the other.
  for (const path of ['/local', '/about'] as const) {
    test(`the menu button is wholly on screen (${path})`, async ({ page }) => {
      await page.goto(path)
      await expect(page.locator('header.mobile-header').getByRole('button').first()).toBeInViewport({ ratio: 1 })
    })
  }

  // Below `md` the header is the only way to the menu, and it used to scroll
  // away with the page: far down a timeline, that meant scrolling all the way
  // back up. Both mountings again — `/local` puts
  // `TopBar` inside the frame, `/share` outside it.
  for (const path of ['/local', '/share'] as const) {
    test(`the header stays on screen far down the page (${path})`, async ({ page }) => {
      await signedInWithAdvancedOn(page)
      await page.goto(path)
      const header = page.locator('header.mobile-header')
      await expect(header).toBeVisible()

      // No backend, so no posts: make the page long enough to scroll.
      await page.evaluate(() => {
        const filler = document.createElement('div')
        filler.style.height = '5000px'
        document.querySelector('header.mobile-header')!.parentElement!.append(filler)
        window.scrollTo({ top: 4000, behavior: 'instant' })
      })
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(3000)

      await expect(header).toBeInViewport({ ratio: 1 })

      await header.getByRole('button', { name: 'Open menu' }).click()
      await expect(page.locator('[data-mobile="true"][data-slot="sidebar"]')).toBeVisible()
    })
  }
})

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('the advanced layout is still the advanced layout', async ({ page }) => {
    await signedInWithAdvancedOn(page)
    await page.goto('/')
    await expect(page.locator('.advanced-frame')).toBeVisible()
    await expect(page.locator('.advanced-pane')).toHaveCount(3)
    await expect(page.locator('.page-frame')).toHaveCount(0)
  })

  test('the single column has no phone header', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('eunha:panes', 'off'))
    await page.goto('/local')
    await expect(page.locator('.page-frame')).toBeVisible()
    await expect(page.locator('header.mobile-header')).toBeHidden()
  })
})

// The phone's navigation, after a round of user testing: the avatar opens a
// drawer that hides nothing behind More, opens with the member's own places,
// lists each list and followed hashtag, and has no rules between its
// sections; the timelines switch from tabs in the top bar;
// the back gesture closes the drawer.
test.describe('the phone navigation', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  const signedIn = async (page: import('@playwright/test').Page, lists: unknown[], tags: unknown[]) => {
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
      localStorage.setItem('eunha:active-account', '1')
    })
    await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/v1/lists', (r) => r.fulfill({ json: lists }))
    await page.route('**/api/v1/followed_tags**', (r) => r.fulfill({ json: tags }))
    await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
      id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '/icons/android-chrome-96x96.png',
      avatar_static: '/icons/android-chrome-96x96.png', source: { privacy: 'public' },
      following_count: 12, followers_count: 1,
    } }))
    await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
      domain: 'community.example', title: 'Community', registrations: { enabled: false },
      icon: [{ src: '/icons/android-chrome-96x96.png', size: '96x96' }],
      configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
    } }))
  }

  test('the avatar opens the drawer', async ({ page }) => {
    await signedIn(page, [], [])
    await page.goto('/')
    const header = page.locator('header.mobile-header')
    const icon = header.getByRole('link', { name: 'Community' })
    await expect(icon).toBeVisible()

    await expect(header.getByRole('navigation', { name: 'Timelines' }).getByRole('link')).toHaveText([
      'Following', 'This server', 'Other servers',
    ])

    await header.getByRole('button', { name: 'Open menu' }).click()
    const drawer = page.locator('[data-mobile="true"][data-slot="sidebar"]')
    // The live feeds are tabs over the timeline, with no rows here.
    await expect(page.locator('nav.tab-bar a')).toHaveCount(5)
    await expect(drawer.getByRole('link', { name: 'Search' })).toBeVisible()
    for (const name of ['This server', 'Other servers']) {
      await expect(drawer.getByRole('link', { name, exact: true }), name).toHaveCount(0)
    }
    await expect(drawer.getByRole('link', { name: 'Lists' })).toHaveCount(0)
    await expect(drawer.getByRole('link', { name: 'Hashtags' })).toHaveCount(0)

    await page.goBack()
    await expect(drawer).toHaveCount(0)
    await expect(page).toHaveURL(/\/$/)
  })

  test('New post floats above the tab bar, and the header holds only the avatar and icon', async ({ page }) => {
    await signedIn(page, [], [])
    await page.goto('/')
    const header = page.locator('header.mobile-header')
    await expect(header.getByRole('button', { name: 'Open menu' })).toBeVisible()
    await expect(header.getByRole('button', { name: 'Search' })).toHaveCount(0)
    await expect(header.getByRole('button', { name: 'New post' })).toHaveCount(0)

    const fab = page.locator('.compose-fab')
    await expect(fab).toHaveAccessibleName('New post')
    const button = (await fab.boundingBox())!
    const tabBar = (await page.locator('nav.tab-bar').boundingBox())!
    expect(button.y + button.height).toBeLessThan(tabBar.y)

    await fab.click()
    await expect(page.getByRole('heading', { name: 'New post' })).toBeVisible()
  })

  test('the drawer opens with the member, and keeps only the theme and language at its foot', async ({ page }) => {
    await signedIn(page, [], [])
    await page.goto('/')
    await page.locator('header.mobile-header').getByRole('button', { name: 'Open menu' }).click()
    const drawer = page.locator('[data-mobile="true"][data-slot="sidebar"]')
    const top = drawer.locator('[data-slot="sidebar-header"]')
    // The member, as one wide button that opens the accounts: no small
    // arrow beside a link to the profile, which is a row below.
    const member = top.getByRole('button', { name: 'Account menu' })
    await expect(member).toContainText('Alice')
    // Who they follow and who follows them.
    const counts = top.getByRole('link')
    await expect(counts).toHaveText(['12 following', '1 follower'])
    await expect(counts.first()).toHaveAttribute('href', '/@alice/following')
    await expect(counts.last()).toHaveAttribute('href', '/@alice/followers')
    // `@username`, as the rail's card shows it.
    await expect(top).toContainText('@alice')
    await expect(top).not.toContainText('@alice@')
    // The theme and the language are at the foot for a member too, one tap
    // away, as they are for a visitor, and nothing else is: About is the
    // server's, with the accounts.
    const foot = drawer.locator('[data-slot="sidebar-footer"]')
    await expect(foot.getByRole('group', { name: 'Theme' })).toBeVisible()
    await expect(foot.getByRole('button', { name: 'Language' })).toHaveText('English')
    await expect(foot.getByRole('link')).toHaveCount(0)
    // The places in one run, with no rules between them, and no feeds while
    // there are none. Explore and Notifications are the tab bar's alone.
    const places = drawer.locator('[data-slot="sidebar-content"]')
    await expect(places.getByRole('link')).toHaveText([
      'Profile', 'Home', 'Search', 'Messages', 'Saved',
    ])
    await expect(drawer.getByRole('separator')).toHaveCount(0)
    // Signing out is only among the accounts; signed in to one account,
    // there is no signing out of all of them.
    await expect(drawer.getByRole('button', { name: /Sign out/ })).toHaveCount(0)
    await top.getByRole('button', { name: 'Account menu' }).click()
    await openedAccounts(drawer)
    await expect(drawer.getByRole('button', { name: 'Sign out of all accounts' })).toHaveCount(0)
    await drawer.getByRole('button', { name: 'Sign out', exact: true }).click()
    // The drawer closes, and only the question is open over the page.
    await expect(drawer).toHaveCount(0)
    await expect(page.getByRole('alertdialog')).toContainText('Sign out @alice?')
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
  })

  // The accounts open in the drawer itself, not in a menu over it or a panel
  // in its place, with what the rail's account menu holds besides (Settings,
  // About), which the drawer has nowhere else.
  test('the account button opens the accounts over the places, and closes them', async ({ page }) => {
    await signedIn(page, [], [])
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([
        { token: 'test-token', account: { id: '1', acct: 'alice', displayName: 'Alice', avatar: '' } },
        { token: 'other-token', account: { id: '2', acct: 'dal', displayName: 'Dal', avatar: '' } },
      ]))
    })
    await page.goto('/')
    await page.locator('header.mobile-header').getByRole('button', { name: 'Open menu' }).click()
    const drawer = page.locator('[data-mobile="true"][data-slot="sidebar"]')
    const toggle = drawer.getByRole('button', { name: 'Account menu' })
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await toggle.click()

    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(drawer).toContainText('@alice')
    await expect(drawer).not.toContainText('@community.example')
    const accounts = drawer.getByRole('group', { name: 'Account menu' })
    // The account in use leads, ticked, then the others to switch to.
    await expect(accounts.locator('.current-account')).toContainText('Alice @alice')
    await expect(accounts.getByRole('button')).toHaveText([
      /Dal @dal$/, 'Add account', 'Sign out', 'Sign out of all accounts',
    ])
    await expect(accounts.getByRole('link')).toHaveText(['Settings', 'About'])
    // Nothing is there twice.
    await expect(drawer.getByRole('link', { name: 'Settings' })).toHaveCount(1)
    await expect(drawer.getByRole('link', { name: 'About' })).toHaveCount(1)

    // They close as they opened, rather than vanishing.
    const heights = await toggle.evaluate(async (button) => {
      const panel = document.querySelector('.drawer-accounts')!
      const seen = [panel.getBoundingClientRect().height]
      ;(button as HTMLElement).click()
      while (panel.isConnected && seen.length < 200) {
        await new Promise(requestAnimationFrame)
        if (panel.isConnected) seen.push(panel.getBoundingClientRect().height)
      }
      return seen
    })
    expect(heights.some((h) => h > 0 && h < heights[0])).toBe(true)
    await expect(accounts).toHaveCount(0)

    // Opened afresh, the drawer has them closed.
    await toggle.click()
    await page.keyboard.press('Escape')
    await expect(drawer).toHaveCount(0)
    await page.locator('header.mobile-header').getByRole('button', { name: 'Open menu' }).click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await toggle.click()
    await drawer.getByRole('link', { name: 'Settings' }).click()
    await expect(page).toHaveURL(/\/settings/)
    await expect(drawer).toHaveCount(0)
  })

  // Newer browsers return a promise from `scrollIntoView`, which an effect
  // must not hand to React as its cleanup.
  test('the accounts close where scrolling returns a promise', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await signedIn(page, [], [])
    await page.addInitScript(() => {
      const scroll = Element.prototype.scrollIntoView
      Element.prototype.scrollIntoView = function (options) {
        scroll.call(this, options)
        return Promise.resolve() as unknown as void
      }
    })
    await page.goto('/')
    await page.locator('header.mobile-header').getByRole('button', { name: 'Open menu' }).click()
    const drawer = page.locator('[data-mobile="true"][data-slot="sidebar"]')
    const toggle = drawer.getByRole('button', { name: 'Account menu' })
    const accounts = drawer.getByRole('group', { name: 'Account menu' })
    await toggle.click()
    await expect(accounts).toBeVisible()
    await toggle.click()
    await expect(accounts).toHaveCount(0)
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(errors).toEqual([])
  })

  test('theme and language are in Settings', async ({ page }) => {
    await signedIn(page, [], [])
    await page.route('**/api/eunha/v1/preferences', (r) => r.fulfill({ json: {} }))
    await page.goto('/settings/preferences/appearance')
    await expect(page.getByRole('group', { name: 'Theme' })).toBeVisible()
    await page.getByRole('group', { name: 'Language' }).getByText('한국어').click()
    await expect(page.locator('html')).toHaveAttribute('lang', 'ko')
    await expect(page.getByRole('group', { name: '언어' })).toBeVisible()
  })

  test('a visitor, with no tab bar, has every place in the drawer', async ({ page }) => {
    await signedIn(page, [], [])
    await page.addInitScript(() => localStorage.clear())
    await page.goto('/')
    await page.locator('header.mobile-header').getByRole('button', { name: 'Open menu' }).click()
    const drawer = page.locator('[data-mobile="true"][data-slot="sidebar"]')
    await expect(drawer.getByRole('link', { name: 'This server' })).toBeVisible()
    await expect(drawer.getByRole('link', { name: 'Other servers' })).toBeVisible()
    await expect(drawer.getByRole('link', { name: 'About' })).toBeVisible()
    await expect(drawer.getByRole('group', { name: 'Theme' })).toBeVisible()
    // Changing the language there leaves the drawer open.
    await drawer.getByRole('button', { name: 'Language' }).click()
    await page.getByRole('menuitemradio', { name: '한국어' }).click()
    await expect(page.locator('html')).toHaveAttribute('lang', 'ko')
    await expect(drawer.getByRole('link', { name: '이 서버' })).toBeVisible()
  })

  test('the drawer names each list and followed hashtag', async ({ page }) => {
    await signedIn(page, [{ id: '7', title: 'Friends' }], [{ name: 'rust', url: '' }])
    await page.goto('/')
    await page.locator('header.mobile-header').getByRole('button', { name: 'Open menu' }).click()
    const drawer = page.locator('[data-mobile="true"][data-slot="sidebar"]')
    await expect(drawer.getByRole('link', { name: 'Friends' })).toHaveAttribute('href', '/lists/7')
    await expect(drawer.getByRole('link', { name: '#rust' })).toHaveAttribute('href', '/tags/rust')
    // And nothing else: the pages that manage them are in Settings.
    await expect(drawer.getByRole('group', { name: 'Feeds' }).getByRole('link')).toHaveText(['Friends', '#rust'])

    // Going where a row leads takes the drawer's place in the history: back
    // from there is the page the drawer was opened on.
    await drawer.getByRole('link', { name: 'Friends' }).click()
    await expect(page).toHaveURL(/\/lists\/7$/)
    await page.goBack()
    await expect(page).toHaveURL(/\/$/)
    await expect(drawer).toHaveCount(0)
  })
})

// The rail's account card shows `@username`, which fits beside the avatar,
// and so does its menu.
test.describe('the desktop account card', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('shows the username, and so does its menu', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
      localStorage.setItem('eunha:active-account', '1')
    })
    await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
      id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '', avatar_static: '',
      source: { privacy: 'public' },
    } }))
    await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
      domain: 'a-rather-long-community.example', title: 'Community', registrations: { enabled: false },
      configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
    } }))
    await page.goto('/')

    const card = page.locator('.account-card')
    await expect(card).toContainText('@alice')
    await expect(card).not.toContainText('@alice@')

    await card.click()
    const current = page.locator('.account-menu .current-account')
    await expect(current).toContainText('@alice')
    await expect(page.locator('.account-menu')).not.toContainText('a-rather-long-community.example')
  })
})
