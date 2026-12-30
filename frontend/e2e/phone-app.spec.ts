import { expect, test, type Page } from '@playwright/test'

import { openedAccounts } from './drawer.ts'

// What makes the web client quick and steady on a phone, in a browser or in an
// app's web view: the last home timeline at once, a list that could not load
// asked for again, files that go up each by itself, and what an app that shows
// the web client can say to it.

const person = (id: string, acct: string) => ({
  id, username: acct, acct, display_name: acct, note: '', url: `https://example.invalid/@${acct}`,
  uri: `https://example.invalid/users/${acct}`, avatar: '', avatar_static: '', header: '', header_static: '',
  followers_count: 0, following_count: 9, statuses_count: 0, created_at: '2026-01-01T00:00:00.000Z',
  last_status_at: null, emojis: [], fields: [], locked: false, bot: false, group: false,
})
const bob = person('2', 'bob')
const post = (id: string, text: string) => ({
  id, uri: `https://example.invalid/s/${id}`, url: `https://example.invalid/@bob/${id}`, created_at: new Date().toISOString(),
  account: bob, content: `<p>${text}</p>`, visibility: 'public', sensitive: false, spoiler_text: '',
  media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  reblog: null, poll: null, card: null, language: 'en', in_reply_to_id: null, in_reply_to_account_id: null, edited_at: null,
})

async function signIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...person('1', 'alice'), source: { privacy: 'public' } } }),
  )
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
}

test('the home timeline opens on its last posts while the newest are fetched', async ({ page }) => {
  await signIn(page)
  let release = () => {}
  let hold = false
  let posts = [post('10', 'from last time')]
  await page.route('**/api/v1/timelines/home**', async (r) => {
    if (hold) await new Promise<void>((resolve) => { release = resolve })
    await r.fulfill({ json: posts })
  })
  await page.goto('/')
  await expect(page.getByText('from last time')).toBeVisible()

  hold = true
  posts = [post('11', 'brand new'), ...posts]
  await page.reload()
  await expect(page.getByText('from last time')).toBeVisible()
  await expect(page.getByText('brand new')).toHaveCount(0)
  hold = false
  release()
  await expect(page.getByText('brand new')).toBeVisible()
})

test('switching accounts does not open on the timeline of the one left', async ({ page }) => {
  // Signed in once, for the switch to last as the page loads again.
  await page.addInitScript(() => {
    if (localStorage.getItem('eunha:accounts')) return
    localStorage.setItem('eunha:accounts', JSON.stringify([
      { token: 'alice-token', account: { id: '1', acct: 'alice', displayName: 'Alice' } },
      { token: 'carol-token', account: { id: '3', acct: 'carol', displayName: 'Carol' } },
    ]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => {
    const me = r.request().headers().authorization === 'Bearer carol-token' ? person('3', 'carol') : person('1', 'alice')
    return r.fulfill({ json: { ...me, source: { privacy: 'public' } } })
  })
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/v1/timelines/home**', async (r) => {
    if (r.request().headers().authorization !== 'Bearer carol-token') return r.fulfill({ json: [post('10', 'for alice')] })
    await held
    await r.fulfill({ json: [post('11', 'for carol')] })
  })
  await page.goto('/')
  await expect(page.getByText('for alice')).toBeVisible()

  await page.getByRole('button', { name: 'Account menu' }).click()
  const asked = page.waitForRequest((r) =>
    r.url().includes('/api/v1/timelines/home') && r.headers().authorization === 'Bearer carol-token')
  await page.getByRole('menuitem', { name: /@carol/ }).click()
  await asked
  // Alice's posts are still kept, as hers alone.
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('eunha:last-home') ?? '{}'))
  expect(Object.keys(kept)).toEqual(['1'])
  await expect(page.getByText('for alice')).toHaveCount(0)
  release()
  await expect(page.getByText('for carol')).toBeVisible()
})

test('signing out forgets the last home timeline', async ({ page }) => {
  await signIn(page)
  // The page signs in again as it loads after, for this test's own reasons.
  let answers = true
  await page.route('**/api/v1/timelines/home**', (r) => (answers ? r.fulfill({ json: [post('10', 'for followers')] }) : r.abort()))
  await page.route('**/account/logout', (r) => r.fulfill({ status: 200 }))
  await page.goto('/')
  await expect(page.getByText('for followers')).toBeVisible()
  const kept = () => page.evaluate(() => localStorage.getItem('eunha:last-home'))
  expect(await kept()).toContain('for followers')
  answers = false

  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('menuitem', { name: /^Sign out/ }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: /^Sign out/ }).click()
  // Signing out loads the page again, and reading its storage meanwhile
  // throws, which `expect.poll` would not try again after.
  await expect(async () => expect(await kept()).toBeNull()).toPass({ timeout: 5000 })
})

test('a timeline that could not load is asked for again', async ({ page }) => {
  await signIn(page)
  let down = true
  await page.route('**/api/v1/timelines/home**', (r) =>
    down ? r.abort() : r.fulfill({ json: [post('10', 'there it is')] }),
  )
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
  down = false
  // Back on a network, it needs no press.
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.getByText('there it is')).toBeVisible()
})

test('one file that fails leaves the others, and can be sent again', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  let fails = true
  await page.route('**/api/v2/media', (r) => {
    const body = r.request().postDataBuffer()?.toString('latin1') ?? ''
    const name = /filename="([^"]+)"/.exec(body)?.[1] ?? ''
    if (name === 'one.png' && fails) return r.abort()
    return r.fulfill({ json: {
      id: name, type: 'image', url: `https://example.invalid/${name}`, preview_url: `https://example.invalid/${name}`,
      remote_url: null, meta: null, description: null, blurhash: null,
    } })
  })
  let sent: string[] = []
  await page.route('**/api/v1/statuses', (r) => {
    sent = r.request().postDataJSON().media_ids
    return r.fulfill({ json: post('20', 'posted') })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  const png = (name: string) => ({ name, mimeType: 'image/png', buffer: Buffer.from('png') })
  await page.locator('input[type=file]').setInputFiles([png('one.png'), png('two.png')])

  const captions = page.getByPlaceholder('Describe for the visually impaired')
  await expect(captions).toHaveCount(1)
  // The post would go without the one that failed.
  const submit = page.getByRole('button', { name: 'Post', exact: true })
  await expect(submit).toBeDisabled()
  fails = false
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(captions).toHaveCount(2)
  await submit.click()
  // In the order they were chosen.
  await expect.poll(() => sent).toEqual(['one.png', 'two.png'])
})

test('an app opens a page in the web client already there', async ({ page }) => {
  await page.route('**/api/v1/notifications**', (r) => r.fulfill({ json: [] }))
  await signIn(page)
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: [post('10', 'at home')] }))
  await page.goto('/')
  await expect(page.getByText('at home')).toBeVisible()
  await page.evaluate(() => { (window as unknown as { same: boolean }).same = true })
  // Over the page, the composer closes on the way.
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'New post' })).toBeVisible()

  const open = (address: string) => page.evaluate((detail) => {
    const event = new CustomEvent('eunha:open', { cancelable: true, detail })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }, address)
  const origin = new URL(page.url()).origin
  expect(await open(`${origin}/notifications`)).toBe(true)
  await expect(page).toHaveURL(/\/notifications$/)
  await expect(page.getByRole('heading', { name: 'New post' })).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { same?: boolean }).same)).toBe(true)
  // The server's own pages, and other sites', are for the app to load.
  expect(await open(`${origin}/auth/sign_in`)).toBe(false)
  expect(await open('https://example.invalid/@bob/10')).toBe(false)
})

test('an app that manages accounts has no Add account or Sign out in the web client', async ({ page }) => {
  await signIn(page)
  await page.addInitScript(() => { window.eunhaHost = { managesAccounts: true } })
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.goto('/')
  await page.getByRole('button', { name: 'Account menu' }).click()
  await expect(page.getByRole('menuitem', { name: 'Settings' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Add account' })).toHaveCount(0)
  await expect(page.getByRole('menuitem', { name: /^Sign out/ })).toHaveCount(0)
})

// An app with tabs and a New post button of its own, which keeps what it is
// told as `told`.
async function openInApp(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 })
  await signIn(page)
  await page.addInitScript(() => {
    const told: unknown[] = []
    Object.assign(window, { told })
    window.eunhaHost = { drawsNavigation: true, onState: (state) => told.push(state) }
  })
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [post('10', 'at home')] }))
  await page.route('**/api/v1/notifications?**', (r) => r.fulfill({ json: [] }))
  await page.goto('/')
  await expect(page.getByText('at home')).toBeVisible()
}
const lastTold = (page: Page) =>
  page.evaluate(() => (window as unknown as { told: { path: string; composes: string; overlay: boolean; drawer: boolean; goesBack: boolean }[] }).told.at(-1))
const compose = (page: Page, text?: string) =>
  page.evaluate((text) => {
    const event = new CustomEvent('eunha:compose', { cancelable: true, detail: text === undefined ? null : { text } })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }, text)

test('an app that draws the navigation has no tab bar or New post in the page', async ({ page }) => {
  await openInApp(page)
  await expect(page.locator('.tab-bar')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'New post', exact: true })).toHaveCount(0)

  // The places the tab bar had are in the drawer.
  await page.getByRole('banner').getByRole('button').first().click()
  const drawer = page.getByRole('dialog')
  for (const name of ['Home', 'Notifications', 'Messages']) {
    await expect(drawer.getByRole('link', { name })).toBeVisible()
  }
  await drawer.getByRole('link', { name: 'Notifications' }).click()
  await expect(page).toHaveURL(/\/notifications$/)
})

// Its web view does not know, for what is gone to before the page is touched.
test('an app is told while Back is the page\'s', async ({ page }) => {
  await openInApp(page)
  const goesBack = async () => (await lastTold(page))?.goesBack
  const back = () => page.evaluate(() => history.back())
  await expect.poll(goesBack).toBe(false)
  await compose(page)
  await page.locator('.compose-panel textarea').first().fill('words')
  await expect.poll(goesBack).toBe(true)
  await back()
  const question = page.getByRole('alertdialog')
  await expect(question).toBeVisible()
  expect(await goesBack()).toBe(true)
  await back()
  await expect(question).toHaveCount(0)
  expect(await goesBack()).toBe(true)
  await back()
  await question.getByRole('button', { name: 'Discard' }).click()
  await expect.poll(goesBack).toBe(false)

  const open = (path: string) =>
    page.evaluate((detail) => window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail })), path)
  await open('/settings')
  await expect.poll(goesBack).toBe(true)
  await back()
  await expect.poll(async () => (await lastTold(page))?.path).toBe('/')
  await expect.poll(goesBack).toBe(false)
  // A tab's page is not gone back from.
  await open('/notifications')
  await expect.poll(async () => (await lastTold(page))?.path).toBe('/notifications')
  await expect.poll(goesBack).toBe(false)
})

test('a phone without such an app keeps its tab bar and New post', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await signIn(page)
  await page.addInitScript(() => { window.eunhaHost = { managesAccounts: true } })
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.goto('/')
  await expect(page.locator('.tab-bar')).toBeVisible()
  await expect(page.getByRole('button', { name: 'New post', exact: true })).toBeVisible()
})

test('an app starts a post, with words of its own', async ({ page }) => {
  await openInApp(page)
  expect(await compose(page, 'https://alice.example/ is new')).toBe(true)
  await expect(page.getByRole('heading', { name: 'New post' })).toBeVisible()
  const box = page.locator('.compose-panel textarea').first()
  await expect(box).toHaveValue('https://alice.example/ is new')

  // Asked again, what is being written stays.
  await box.fill('my own words')
  expect(await compose(page)).toBe(true)
  await expect(box).toHaveValue('my own words')
})

// An iPhone raises its keyboard only for a focus given while the app's call is
// being handled.
test('the post an app starts has the focus by the time the app is answered', async ({ page }) => {
  await openInApp(page)
  const focused = await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('eunha:compose', { cancelable: true }))
    return document.activeElement?.matches('.compose-panel textarea')
  })
  expect(focused).toBe(true)
})

test('on Messages, an app starts a message, with the focus on whom it is to', async ({ page }) => {
  await openInApp(page)
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail: '/messages' })))
  await expect(page).toHaveURL(/\/messages$/)
  await expect(page.getByText('No messages yet.')).toBeVisible()
  expect((await lastTold(page))?.composes).toBe('message')
  const focused = await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('eunha:compose', { cancelable: true, detail: {} }))
    return document.activeElement?.getAttribute('aria-label')
  })
  expect(focused).toBe('Recipients')
  await expect(page.getByRole('heading', { name: 'New message' })).toBeVisible()
})

test('on Messages, words an app gives still start a post', async ({ page }) => {
  await openInApp(page)
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail: '/messages' })))
  await expect(page).toHaveURL(/\/messages$/)
  expect(await compose(page, 'https://alice.example/ is new')).toBe(true)
  await expect(page.getByRole('heading', { name: 'New post' })).toBeVisible()
})

test("on someone's profile, an app starts a post that mentions them", async ({ page }) => {
  await openInApp(page)
  await page.route('**/api/v1/accounts/lookup**', (r) => {
    const acct = new URL(r.request().url()).searchParams.get('acct')
    return r.fulfill({ json: acct === 'alice' ? person('1', 'alice') : bob })
  })
  await page.route('**/api/v1/accounts/*/statuses**', (r) => r.fulfill({ json: [] }))
  let blocking = false
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [{
    id: '2', following: false, showing_reblogs: true, notifying: false, followed_by: false, blocking,
    blocked_by: false, muting: false, muting_notifications: false, requested: false, requested_by: false,
    domain_blocking: false, endorsed: false, note: '',
  }] }))
  const box = page.locator('.compose-panel textarea').first()

  for (const path of ['/@bob', '/@bob/media']) {
    await page.goto(path)
    await expect(page.getByRole('button', { name: 'Follow', exact: true })).toBeVisible()
    await expect.poll(async () => (await lastTold(page))?.composes).toBe('mention')
    const focused = await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('eunha:compose', { cancelable: true, detail: {} }))
      return document.activeElement?.matches('.compose-panel textarea')
    })
    expect(focused).toBe(true)
    await expect(box).toHaveValue('@bob ')
  }

  // Words of the app's own are all there is.
  await page.goto('/@bob')
  await expect(page.getByRole('button', { name: 'Follow', exact: true })).toBeVisible()
  await compose(page, 'my own')
  await expect(box).toHaveValue('my own')

  // Nobody is mentioned on one's own profile, or on that of someone blocked.
  await page.goto('/@alice')
  await expect(page.getByRole('button', { name: 'Edit profile' })).toBeVisible()
  expect((await lastTold(page))?.composes).toBe('post')
  await compose(page)
  await expect(box).toHaveValue('')
  blocking = true
  await page.goto('/@bob')
  await expect(page.getByText(/^Blocked — /)).toBeVisible()
  expect((await lastTold(page))?.composes).toBe('post')
  await compose(page)
  await expect(box).toHaveValue('')
})

// With an iPhone's keyboard up, the page moved under the window and took it along.
test('a finger on the post being written moves neither it nor the page', async ({ page }) => {
  await openInApp(page)
  await compose(page)
  const box = page.locator('.compose-panel textarea').first()
  await expect(box).toBeVisible()
  /** Whether the page is kept from moving for a finger that goes up from the box. */
  const kept = () =>
    box.evaluate((el) => {
      const send = (type: string, y: number) => {
        const event = new TouchEvent(type, {
          bubbles: true, cancelable: true,
          touches: [new Touch({ identifier: 1, target: el, clientX: 200, clientY: y })],
        })
        el.dispatchEvent(event)
        return event.defaultPrevented
      }
      send('touchstart', 200)
      return send('touchmove', 150)
    })
  expect(await kept()).toBe(true)
  // A post longer than the window scrolls in it.
  await box.fill('a line\n'.repeat(80))
  await box.evaluate((el) => {
    for (let at: Element | null = el; at; at = at.parentElement) at.scrollTop = 0
  })
  expect(await kept()).toBe(false)
  // Closed, the page is a finger's again.
  await box.fill('')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(box).toHaveCount(0)
  expect(
    await page.evaluate(() => {
      const target = document.body
      const event = new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: [new Touch({ identifier: 1, target, clientX: 9, clientY: 9 })] })
      target.dispatchEvent(event)
      return event.defaultPrevented
    }),
  ).toBe(false)
})

test('starting a post closes the drawer first', async ({ page }) => {
  await openInApp(page)
  await page.getByRole('banner').getByRole('button').first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(await compose(page)).toBe(true)
  await expect(page.getByRole('heading', { name: 'New post' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('signed out, starting a post is left to the app', async ({ page }) => {
  await page.goto('/about')
  await expect(page.locator('#root > *').first()).toBeAttached()
  expect(await compose(page)).toBe(false)
})

test('an app hears the page gone to, and what covers it', async ({ page }) => {
  await openInApp(page)
  await expect.poll(() => lastTold(page)).toMatchObject({ path: '/', overlay: false, unreadNotifications: 0 })
  await compose(page)
  await expect.poll(() => lastTold(page)).toMatchObject({ path: '/', overlay: true })
  await page.goBack()
  await expect.poll(() => lastTold(page)).toMatchObject({ path: '/', overlay: false, drawer: false })
  // The drawer covers only the side, and the app's bar stays where it is.
  await page.getByRole('banner').getByRole('button').first().click()
  await expect.poll(() => lastTold(page)).toMatchObject({ path: '/', overlay: false, drawer: true })
  await page.goBack()
  await expect.poll(() => lastTold(page)).toMatchObject({ path: '/', overlay: false, drawer: false })
  await page.evaluate(() => window.dispatchEvent(
    new CustomEvent('eunha:open', { cancelable: true, detail: '/notifications' })))
  await expect.poll(() => lastTold(page)).toMatchObject({ path: '/notifications', overlay: false })
})

test('a tab of an app goes back to none of the others, and a page opened from it goes back to it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => {
    const paths: string[] = []
    Object.assign(window, {
      paths,
      eunhaHost: { drawsNavigation: true, onState: ({ path }: { path: string }) => { if (paths.at(-1) !== path) paths.push(path) } },
    })
  })
  await signIn(page)
  await page.route('**/api/v1/notifications**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/conversations**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: [post('10', 'at home')] }))
  await page.route('**/api/v1/statuses/10**', (r) => r.fulfill({ json: post('10', 'at home') }))
  await page.route('**/api/v1/statuses/10/context**', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  const open = (...paths: string[]) => page.evaluate((all) => {
    for (const path of all) {
      window.dispatchEvent(new CustomEvent('eunha:open', { cancelable: true, detail: location.origin + path }))
    }
  }, paths)
  const told = () => page.evaluate(() => (window as unknown as { paths: string[] }).paths)
  const before = () => page.evaluate(() => (history.state as { idx: number }).idx)

  await page.goto('/')
  await expect(page.getByText('at home')).toBeVisible()
  await open('/notifications')
  await expect.poll(async () => (await told()).at(-1)).toBe('/notifications')
  expect(await before()).toBe(0)

  // A page of another kind goes on top, and the way back is to the tab.
  await open('/@bob/10')
  await expect.poll(async () => (await told()).at(-1)).toBe('/@bob/10')
  await page.goBack()
  await expect(page).toHaveURL('/notifications')
  await expect.poll(async () => (await told()).at(-1)).toBe('/notifications')

  // From a page within a tab, straight to another: the first is not drawn on the way.
  await open('/@bob/10')
  await expect.poll(async () => (await told()).at(-1)).toBe('/@bob/10')
  await open('/messages')
  await expect(page).toHaveURL('/messages')
  expect(await before()).toBe(0)
  await expect.poll(told).toEqual(['/', '/notifications', '/@bob/10', '/notifications', '/@bob/10', '/messages'])

  // Two tabs in a hurry: the last one, with the post left open in it.
  await open('/@bob/10')
  await expect.poll(async () => (await told()).at(-1)).toBe('/@bob/10')
  await open('/explore', '/notifications')
  await expect(page).toHaveURL('/@bob/10')
  expect(await before()).toBe(1)
  // Asked for again, its own page.
  await open('/notifications')
  await expect(page).toHaveURL('/notifications')
  expect(await before()).toBe(0)
  await expect(page.getByRole('heading', { name: 'Notifications' }).first()).toBeVisible()
})

test.describe('on a tablet, in an app with a sidebar of its own', () => {
  test.use({ viewport: { width: 1100, height: 744 } })

  test('the page is a column with the phone’s header and drawer, and no rail', async ({ page }) => {
    await page.addInitScript(() => {
      Object.assign(window, { eunhaHost: { managesAccounts: true, drawsNavigation: true, drawsSidebar: true } })
    })
    await signIn(page)
    await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: [post('10', 'at home')] }))
    await page.goto('/')
    await expect(page.getByText('at home')).toBeVisible()
    await expect(page.locator('.sidebar-frame')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'New post', exact: true })).toHaveCount(0)
    const column = (await page.locator('.page-frame').boundingBox())!
    expect(Math.abs(column.x * 2 + column.width - 1100)).toBeLessThan(20)
    await page.getByRole('button', { name: 'Open menu' }).click()
    await expect(page.getByRole('dialog').getByRole('link', { name: 'Notifications' })).toBeVisible()
  })

  test('the page fills the width beside the app’s sidebar while that is open', async ({ page }) => {
    await page.setViewportSize({ width: 813, height: 744 })
    await page.addInitScript(() => {
      Object.assign(window, { eunhaHost: { drawsNavigation: true, drawsSidebar: true, sidebarOpen: true } })
    })
    await signIn(page)
    await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: [post('10', 'at home')] }))
    await page.goto('/')
    await expect(page.getByText('at home')).toBeVisible()
    const width = () => page.locator('.page-frame').evaluate((el) => el.getBoundingClientRect().width)
    // Without the scroll bar's gutter, which a tablet has none of.
    const room = await page.evaluate(() => document.body.getBoundingClientRect().width)
    expect(await width()).toBe(room)
    const turn = (open: boolean) =>
      page.evaluate((detail) => { window.dispatchEvent(new CustomEvent('eunha:sidebar', { detail })) }, open)
    await turn(false)
    expect(await width()).toBe(672)
    await turn(true)
    expect(await width()).toBe(room)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  })

  test('without one, the rail stays', async ({ page }) => {
    await page.addInitScript(() => { Object.assign(window, { eunhaHost: { drawsNavigation: true } }) })
    await signIn(page)
    await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: [post('10', 'at home')] }))
    await page.goto('/')
    await expect(page.locator('.sidebar-frame')).toBeVisible()
  })
})

test.describe('an app with several accounts', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  // Keeps what the app is asked for as `asked`.
  test.beforeEach(async ({ page }) => {
    await signIn(page)
    await page.addInitScript(() => {
      const asked: unknown[] = []
      Object.assign(window, { asked })
      window.eunhaHost = {
        managesAccounts: true,
        drawsNavigation: true,
        accounts: [
          { id: 'garden', name: 'garden', detail: '@garden@example.invalid', unread: 4 },
          { id: 'boat', name: 'boat', detail: 'No account here' },
        ],
        onSwitchAccount: (id) => asked.push(['switch', id]),
        onAddAccount: () => asked.push(['add']),
        onChooseAccount: () => asked.push(['choose']),
      }
    })
    await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [post('10', 'at home')] }))
    await page.route('**/api/v1/notifications?**', (r) => r.fulfill({ json: [] }))
    await page.goto('/')
    await expect(page.getByText('at home')).toBeVisible()
  })
  const asked = (page: Page) => page.evaluate(() => (window as unknown as { asked: unknown[] }).asked)
  const tell = (page: Page, event: string, detail?: unknown) =>
    page.evaluate(([event, detail]) => {
      window.dispatchEvent(new CustomEvent(event as string, { cancelable: true, detail }))
    }, [event, detail])

  test('the drawer switches to one of them, and closes', async ({ page }) => {
    await page.getByRole('button', { name: 'Open menu, unread notifications on another account' }).click()
    const drawer = page.getByRole('dialog')
    await drawer.getByRole('button', { name: 'Switch to garden, 4 unread' }).click()
    await expect(drawer).toHaveCount(0)
    expect(await asked(page)).toEqual([['switch', 'garden']])
  })

  test('the drawer lists them all under the name, with Add account and no Sign out', async ({ page }) => {
    await page.getByRole('banner').getByRole('button').first().click()
    const drawer = page.getByRole('dialog')
    await drawer.getByRole('button', { name: /^Account menu/ }).click()
    const accounts = await openedAccounts(drawer)
    await expect(accounts.getByText('No account here')).toBeVisible()
    await expect(accounts.getByRole('button', { name: 'Sign out' })).toHaveCount(0)
    await accounts.getByRole('button', { name: 'Add account' }).click()
    await expect(drawer).toHaveCount(0)
    expect(await asked(page)).toEqual([['add']])
  })

  test('what the app says of them later is what is shown', async ({ page }) => {
    await tell(page, 'eunha:accounts', [{ id: 'garden', name: 'garden', unread: 0 }])
    await page.getByRole('button', { name: 'Open menu', exact: true }).click()
    const drawer = page.getByRole('dialog')
    await expect(drawer.getByRole('button', { name: 'Switch to garden', exact: true })).toBeVisible()
    await expect(drawer.getByRole('button', { name: /^Switch to boat/ })).toHaveCount(0)
  })

  test('holding the picture asks for the app’s list, and opens no drawer', async ({ page }) => {
    const picture = page.getByRole('banner').getByRole('button').first()
    const box = (await picture.boundingBox())!
    const touch = await page.context().newCDPSession(page)
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await expect.poll(() => asked(page)).toEqual([['choose']])
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
})
