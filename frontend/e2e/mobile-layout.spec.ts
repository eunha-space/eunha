import { expect, test } from '@playwright/test'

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

  test('the timeline runs edge to edge', async ({ page }) => {
    await page.goto('/local')
    const frame = page.locator('.page-frame')
    await expect(frame).toBeVisible()

    // The card's border landed on the bezel and its corners clipped content
    // for nothing, so below `md` there is no card.
    await expect(frame).toHaveCSS('border-top-width', '0px')
    await expect(frame).toHaveCSS('border-left-width', '0px')
    await expect(frame).toHaveCSS('border-top-left-radius', '0px')

    const width = await page.evaluate(() => ({
      frame: document.querySelector('.page-frame')!.getBoundingClientRect().width,
      viewport: window.innerWidth,
      scroll: document.documentElement.scrollWidth,
    }))
    expect(width.frame).toBe(width.viewport)
    // Full bleed and no sideways scroll are two different things, and the
    // second is the one a stray margin breaks.
    expect(width.scroll).toBe(width.viewport)
  })

  // The menu button used to sit at -4px on a column page — half of it off the
  // screen — because `TopBar` is mounted outside the frame there and inside it
  // on a `.page-frame` page. Both are checked: the fix is a shared margin, so
  // one passing says nothing about the other.
  for (const [path, contentSelector] of [
    ['/local', '.page-frame h1'],
    ['/about', '.page-frame h1'],
  ] as const) {
    test(`the menu button sits on the content margin (${path})`, async ({ page }) => {
      await page.goto(path)
      const header = page.locator('header.mobile-header')
      await expect(header).toBeVisible()

      const left = await page.evaluate((selector) => {
        const trigger = document.querySelector('header.mobile-header button')!
        const content = document.querySelector(selector)
        return {
          trigger: trigger.getBoundingClientRect().left,
          content: content ? content.getBoundingClientRect().left : null,
          headerLeft: document
            .querySelector('header.mobile-header')!
            .getBoundingClientRect().left,
          headerWidth: document
            .querySelector('header.mobile-header')!
            .getBoundingClientRect().width,
          viewport: window.innerWidth,
        }
      }, contentSelector)

      expect(left.trigger).toBe(12)
      if (left.content !== null) expect(left.content).toBe(left.trigger)
      // The bar itself still reaches both edges, so its rule spans the screen.
      expect(left.headerLeft).toBe(0)
      expect(left.headerWidth).toBe(left.viewport)
    })
  }

  // Below `md` the header is the only way to the menu and to New post, and it
  // used to scroll away with the page: far down a timeline, both meant
  // scrolling all the way back up. Both mountings again — `/local` puts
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

      const box = await header.boundingBox()
      expect(box?.y).toBe(0)
      await expect(header.getByRole('button', { name: 'New post', exact: true })).toBeInViewport()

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

  // The column is drawn as /explore is: ruled on both sides, not a card.
  test('the single column is ruled on both sides', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('eunha:panes', 'off'))
    await page.goto('/local')
    const frame = page.locator('.page-frame')
    await expect(frame).toHaveCSS('border-left-width', '1px')
    await expect(frame).toHaveCSS('border-right-width', '1px')
    await expect(page.locator('header.mobile-header')).toBeHidden()
  })
})

// The phone's navigation, after a round of user testing: the avatar opens a
// drawer that hides nothing behind More, with its sections ruled apart and no
// Lists or Hashtags for a member who has none; the timelines switch from tabs
// in the top bar; the back gesture closes the drawer.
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
    } }))
    await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
      domain: 'community.example', title: 'Community', registrations: { enabled: false },
      icon: [{ src: '/icons/android-chrome-96x96.png', size: '96x96' }],
      configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
    } }))
  }

  test('the avatar opens the drawer, and the icon is in the middle', async ({ page }) => {
    await signedIn(page, [], [])
    await page.goto('/')
    const header = page.locator('header.mobile-header')
    const icon = header.getByRole('link', { name: 'Community' })
    await expect(icon).toBeVisible()
    const box = (await icon.boundingBox())!
    expect(Math.abs(box.x + box.width / 2 - 195)).toBeLessThan(2)

    await expect(header.getByRole('navigation', { name: 'Timelines' }).getByRole('link')).toHaveText([
      'Following', 'This server', 'All servers',
    ])

    await header.getByRole('button', { name: 'Open menu' }).click()
    const drawer = page.locator('[data-mobile="true"][data-slot="sidebar"]')
    await expect(drawer.getByRole('link', { name: 'This server' })).toBeVisible()
    await expect(drawer.getByRole('link', { name: 'All servers' })).toBeVisible()
    await expect(drawer.getByRole('button', { name: 'More places' })).toHaveCount(0)
    await expect(drawer.getByRole('link', { name: 'Lists' })).toHaveCount(0)
    await expect(drawer.getByRole('link', { name: 'Hashtags' })).toHaveCount(0)

    await page.goBack()
    await expect(drawer).toHaveCount(0)
    await expect(page).toHaveURL(/\/$/)
  })

  test('the drawer names each list and followed hashtag', async ({ page }) => {
    await signedIn(page, [{ id: '7', title: 'Friends' }], [{ name: 'rust', url: '' }])
    await page.goto('/')
    await page.locator('header.mobile-header').getByRole('button', { name: 'Open menu' }).click()
    const drawer = page.locator('[data-mobile="true"][data-slot="sidebar"]')
    await expect(drawer.getByRole('link', { name: 'Friends' })).toHaveAttribute('href', '/lists/7')
    await expect(drawer.getByRole('link', { name: '#rust' })).toHaveAttribute('href', '/tags/rust')

    // Going where a row leads takes the drawer's place in the history: back
    // from there is the page the drawer was opened on.
    await drawer.getByRole('link', { name: 'Friends' }).click()
    await expect(page).toHaveURL(/\/lists\/7$/)
    await page.goBack()
    await expect(page).toHaveURL(/\/$/)
    await expect(drawer).toHaveCount(0)
  })
})
