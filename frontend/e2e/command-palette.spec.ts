import { test, expect, type Page } from '@playwright/test'

// The Cmd K palette (the `web-command-palette` divergence): pages to go to,
// and for a member, people, hashtags and posts found as they type.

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
  await page.route('**/api/v1/timelines/home**', (r) => r.fulfill({ json: [] }))
}

const bob = {
  id: '2', username: 'bob', acct: 'bob', display_name: 'Bob Builder', avatar: '', avatar_static: '',
  url: 'https://example.com/@bob', emojis: [], fields: [],
}
const post = {
  id: '30', uri: 'https://example.com/s/30', url: 'https://example.com/@bob/30', created_at: new Date().toISOString(),
  account: bob, content: '<p>bob builds a shed</p>', visibility: 'public', sensitive: false, spoiler_text: '',
  media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  reblog: null, poll: null, card: null, language: 'en', favourited: false, bookmarked: false,
}

async function searching(page: Page) {
  await page.route('**/api/v2/search**', (r) => {
    const type = new URL(r.request().url()).searchParams.get('type')
    const empty = { accounts: [], hashtags: [], statuses: [] }
    if (type === 'accounts') return r.fulfill({ json: { ...empty, accounts: [bob] } })
    if (type === 'hashtags') return r.fulfill({ json: { ...empty, hashtags: [{ name: 'bobcats', url: '', history: [] }] } })
    return r.fulfill({ json: { ...empty, statuses: [post] } })
  })
}

test('Cmd K opens the palette, and typing a page name goes there', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await signIn(page)
  await page.route('**/api/v2/search**', (r) => r.fulfill({ json: { accounts: [], hashtags: [], statuses: [] } }))
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Notifications' }).first()).toBeVisible()

  await page.keyboard.press('ControlOrMeta+k')
  const box = page.getByRole('dialog').getByRole('combobox')
  await expect(box).toBeFocused()
  await box.fill('notif')
  await expect(page.getByRole('option', { name: 'Search for “notif”' })).toHaveAttribute('aria-selected', 'true')
  const notifications = page.getByRole('option', { name: 'Notifications' })
  await expect(notifications).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await expect(notifications).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/notifications$/)
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // Escape closes it, and Cmd K again toggles it shut.
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByRole('dialog').getByRole('combobox')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('the palette lists people, hashtags and posts, and the arrows pick one', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await signIn(page)
  await searching(page)
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Notifications' }).first()).toBeVisible()

  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('dialog').getByRole('combobox').fill('bob')
  const person = page.getByRole('option', { name: /Bob Builder/ })
  const tag = page.getByRole('option', { name: 'bobcats' })
  const found = page.getByRole('option', { name: /bob builds a shed/ })
  await expect(person).toBeVisible()
  await expect(tag).toBeVisible()
  await expect(found).toBeVisible()
  // Searching for the words is the first row, and stays selected as results
  // come in.
  const words = page.getByRole('option', { name: 'Search for “bob”' })
  await expect(page.getByRole('option').first()).toHaveAccessibleName('Search for “bob”')
  await expect(words).toHaveAttribute('aria-selected', 'true')
  // Only the selected row is shaded; cmdk marks the others
  // data-selected="false", which must not count as selected.
  const shade = (o: typeof tag) => o.evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(await shade(tag)).toBe('rgba(0, 0, 0, 0)')
  expect(await shade(words)).not.toBe('rgba(0, 0, 0, 0)')

  await page.keyboard.press('ArrowDown')
  await expect(person).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowDown')
  await expect(tag).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/tags\/bobcats$/)

  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('dialog').getByRole('combobox').fill('bob')
  await expect(words).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/search\?q=bob$/)
})

// Quicker than it fades out, which a slower machine makes likelier.
test('the palette opened again at once takes what is typed', async ({ page }) => {
  await signIn(page)
  await searching(page)
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Notifications' }).first()).toBeVisible()
  const box = page.getByRole('dialog').getByRole('combobox')

  await page.keyboard.press('ControlOrMeta+k')
  await expect(box).toBeFocused()
  await page.keyboard.type('bob')
  await expect(box).toHaveValue('bob')
  await page.keyboard.press('Escape')
  await page.keyboard.press('ControlOrMeta+k')
  await expect(box).toHaveValue('')
  await expect(box).toBeFocused()
  await page.keyboard.type('shed')
  await expect(box).toHaveValue('shed')
})

test('signed out, the palette only goes to pages', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  let searched = false
  await page.route('**/api/v2/search**', (r) => {
    searched = true
    return r.fulfill({ json: { accounts: [], hashtags: [], statuses: [] } })
  })
  await page.goto('/about')
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('dialog').getByRole('combobox').fill('about')
  await expect(page.getByRole('option', { name: 'About' })).toBeVisible()
  await expect(page.getByRole('option', { name: /Search for/ })).toHaveCount(0)
  await page.getByRole('dialog').getByRole('combobox').fill('zzz')
  await expect(page.getByText('Nothing found.')).toBeVisible()
  expect(searched).toBe(false)
})
