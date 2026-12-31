import { test, expect, type Page } from '@playwright/test'

// X's keyboard shortcuts (the `web-keyboard-shortcuts` divergence).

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
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
}

const bob = { id: '2', username: 'bob', acct: 'bob', display_name: 'Bob', note: '', avatar: '', url: 'https://example.com/@bob', emojis: [], fields: [] }
const post = (id: string, text: string) => ({
  id, uri: `https://example.com/s/${id}`, url: `https://example.com/@bob/${id}`, created_at: new Date().toISOString(),
  account: bob, content: `<p>${text}</p>`, visibility: 'public', sensitive: false, spoiler_text: '',
  media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  reblog: null, poll: null, card: null, language: 'en', favourited: false, bookmarked: false,
})
const posts = [post('11', 'first post'), post('10', 'second post')]

async function home(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await signIn(page)
  let calls = 0
  await page.route('**/api/v1/timelines/home**', (r) => {
    calls++
    return r.fulfill({ json: posts })
  })
  await page.goto('/')
  await expect(page.getByText('second post')).toBeVisible()
  return () => calls
}

const card = (page: Page, text: string) => page.locator('[data-post]').filter({ hasText: text })

test('J and K move between posts, and keys act on the selected one', async ({ page }) => {
  await home(page)
  await page.keyboard.press('j')
  await expect(card(page, 'first post')).toBeFocused()
  await page.keyboard.press('j')
  await expect(card(page, 'second post')).toBeFocused()
  await page.keyboard.press('k')
  await expect(card(page, 'first post')).toBeFocused()

  const favourited = page.waitForRequest((r) => r.method() === 'POST' && r.url().includes('/api/v1/statuses/11/favourite'))
  await page.route('**/api/v1/statuses/11/favourite', (r) => r.fulfill({ json: { ...posts[0], favourited: true, favourites_count: 1 } }))
  await page.keyboard.press('l')
  await favourited
  // Like the buttons, a post takes no new action while one is on its way.
  const bookmark = card(page, 'first post').getByRole('button', { name: 'Bookmark' })
  await expect(bookmark).toBeEnabled()

  const bookmarked = page.waitForRequest((r) => r.method() === 'POST' && r.url().includes('/api/v1/statuses/11/bookmark'))
  await page.route('**/api/v1/statuses/11/bookmark', (r) => r.fulfill({ json: { ...posts[0], bookmarked: true } }))
  await page.keyboard.press('b')
  await bookmarked
  await expect(bookmark).toBeEnabled()

  // T opens the boost menu, as the button does.
  await page.keyboard.press('t')
  await expect(page.getByRole('menuitem', { name: /Repost/ })).toBeVisible()
  await page.keyboard.press('Escape')

  // X asks before blocking.
  await card(page, 'first post').focus()
  await page.keyboard.press('x')
  await expect(page.getByRole('alertdialog', { name: 'Block @bob?' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()

  await card(page, 'first post').focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/@bob\/11$/)
})

// A home timeline several screens long, its posts numbered from the top.
async function longHome(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await signIn(page)
  const list = Array.from({ length: 30 }, (_, i) => post(String(100 - i), `post number ${i + 1}.${'<br>more'.repeat(8)}`))
  await page.route('**/api/v1/timelines/home**', (r) =>
    r.fulfill({ json: new URL(r.request().url()).searchParams.has('max_id') ? [] : list }),
  )
  await page.goto('/')
  await expect(card(page, 'post number 1.')).toBeVisible()
}

// Presses J `times` times without waiting between, as fast as they can come.
const pressJ = (page: Page, times: number) =>
  page.evaluate((times) => {
    for (let i = 0; i < times; i++) {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', bubbles: true, cancelable: true }))
    }
  }, times)

// Every place the page is drawn at from here on, a frame each.
async function watchScroll(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { stops: number[] }
    w.stops = [scrollY]
    const look = () => {
      if (w.stops.at(-1) !== scrollY) w.stops.push(scrollY)
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  return () => page.evaluate(() => (window as unknown as { stops: number[] }).stops)
}

test('J glides to the next post', async ({ page }) => {
  await longHome(page)
  await pressJ(page, 8)
  await expect(card(page, 'post number 8.')).toBeInViewport({ ratio: 1 })
  const stops = await watchScroll(page)
  await page.keyboard.press('j')
  await expect(card(page, 'post number 9.')).toBeFocused()
  await expect(card(page, 'post number 9.')).toBeInViewport({ ratio: 1 })
  // Not in one jump, and only ever down.
  const seen = await stops()
  expect(seen.length).toBeGreaterThan(2)
  expect(seen).toEqual([...seen].sort((a, b) => a - b))
})

test('J pressed again on the way goes on to the post after', async ({ page }) => {
  await longHome(page)
  await pressJ(page, 5)
  for (let i = 6; i <= 20; i++) await page.keyboard.press('j')
  await expect(card(page, 'post number 20.')).toBeFocused()
  await expect(card(page, 'post number 20.')).toBeInViewport({ ratio: 1 })
  for (let i = 19; i >= 3; i--) await page.keyboard.press('k')
  await expect(card(page, 'post number 3.')).toBeFocused()
  await expect(card(page, 'post number 3.')).toBeInViewport({ ratio: 1 })
})

test('J goes straight to the post for less motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await longHome(page)
  const stops = await watchScroll(page)
  await pressJ(page, 8)
  await expect(card(page, 'post number 8.')).toBeInViewport({ ratio: 1 })
  await expect.poll(async () => (await stops()).length).toBe(2)
})

test('N opens the composer, but not while typing', async ({ page }) => {
  await home(page)
  await page.getByRole('searchbox', { name: 'Search' }).fill('n')
  await expect(page.getByRole('heading', { name: 'New post' })).toHaveCount(0)
  await page.getByRole('searchbox', { name: 'Search' }).blur()
  await page.keyboard.press('n')
  await expect(page.getByRole('heading', { name: 'New post' })).toBeVisible()
  // Keys typed into it are text, not shortcuts.
  await page.keyboard.type('j.')
  await expect(page.getByRole('textbox')).toHaveValue('j.')
})

test('period reloads the timeline', async ({ page }) => {
  const calls = await home(page)
  await page.waitForLoadState('networkidle')
  const before = calls()
  await page.keyboard.press('.')
  await expect.poll(calls).toBeGreaterThan(before)
})

test('slash goes to search, and G jumps to a page', async ({ page }) => {
  await home(page)
  await page.keyboard.press('/')
  await expect(page.getByRole('searchbox', { name: 'Search' })).toBeFocused()
  await page.getByRole('searchbox', { name: 'Search' }).blur()

  await page.keyboard.press('g')
  await page.keyboard.press('n')
  await expect(page).toHaveURL(/\/notifications$/)
  await page.keyboard.press('g')
  await page.keyboard.press('b')
  await expect(page).toHaveURL(/\/bookmarks$/)
  await page.keyboard.press('g')
  await page.keyboard.press('l')
  await expect(page).toHaveURL(/\/favourites$/)
})

test('question mark lists the shortcuts', async ({ page }) => {
  await home(page)
  await page.keyboard.press('?')
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Load new posts')).toBeVisible()
  // Shortcuts are off while it is open.
  await page.keyboard.press('n')
  await expect(page.getByRole('heading', { name: 'New post' })).toHaveCount(0)
})

test('keys work under a Hangul input source', async ({ page }) => {
  await home(page)
  // 두벌식 puts ㅓ on J, ㅎ on G and ㅜ on N; an input method may also hold a
  // key back as Process.
  const press = (key: string, code: string, shiftKey = false) =>
    page.evaluate(
      ([key, code, shiftKey]) =>
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key, code, shiftKey, bubbles: true, cancelable: true })),
      [key, code, shiftKey] as const,
    )
  await press('ㅓ', 'KeyJ')
  await expect(card(page, 'first post')).toBeFocused()
  await press('Process', 'KeyJ')
  await expect(card(page, 'second post')).toBeFocused()
  await press('ㅎ', 'KeyG')
  await press('ㅜ', 'KeyN')
  await expect(page).toHaveURL(/\/notifications$/)
})
