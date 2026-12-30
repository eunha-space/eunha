import { expect, test, type Locator, type Page } from '@playwright/test'

// Someone without a picture, or whose picture does not load, is drawn as
// the first letter of their handle, never as a broken image, and a header that
// does not load is left out. Every request is stubbed.
const account = (id: string, acct: string, name: string, avatar: string) => ({
  id, username: acct.split('@')[0], acct, display_name: name, note: '',
  url: `https://example.invalid/@${acct}`, uri: `https://example.invalid/users/${acct}`,
  avatar, avatar_static: avatar, header: '', header_static: '',
  followers_count: 0, following_count: 0, statuses_count: 0,
  created_at: '2026-01-01T00:00:00.000Z', last_status_at: null, emojis: [], fields: [],
  locked: false, bot: false, group: false,
})
const UNSET = 'https://example.invalid/avatars/original/missing.png'
const GONE = 'https://example.invalid/media/gone.png'
const unset = account('2', 'oak', 'Sam', UNSET)
// Named so that the letter of the name is not that of the handle.
const gone = account('3', 'willow@other.example', 'Sage', GONE)

async function signIn(page: Page) {
  const requested: string[] = []
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('https://example.invalid/**', (r) => {
    requested.push(r.request().url())
    return r.fulfill({ status: 404, body: '' })
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    ...account('1', 'alice', 'Alice', UNSET), source: { privacy: 'public' },
  } }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/1/following**', (r) => r.fulfill({ json: [unset, gone] }))
  await page.route('**/api/v1/accounts/search**', (r) => r.fulfill({ json: [unset, gone] }))
  return requested
}

async function drawnAsLetter(within: Locator, letter: string) {
  await expect(within.locator('[data-letter]').first()).toBeVisible()
  await expect(within.locator('[data-letter]').first()).toHaveAttribute('data-letter', letter)
  await expect(within.locator('img')).toHaveCount(0)
}

test('the people suggested for a mention have a letter for a picture', async ({ page }) => {
  const requested = await signIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByPlaceholder('What would you like to say?').pressSequentially('@sa')
  await drawnAsLetter(page.getByRole('option', { name: /Sam/ }), 'O')
  await drawnAsLetter(page.getByRole('option', { name: /Sage/ }), 'W')
  // The server's default picture is not shown, so it is not asked for.
  expect(requested).not.toContain(UNSET)
})

test('the people a message can go to have a letter for a picture', async ({ page }) => {
  await signIn(page)
  await page.goto('/messages')
  await page.getByRole('button', { name: 'New', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New message' })
  await drawnAsLetter(dialog.getByRole('option', { name: /Sam/ }).locator('[data-slot="avatar"]'), 'O')
  await drawnAsLetter(dialog.getByRole('option', { name: /Sage/ }).locator('[data-slot="avatar"]'), 'W')
})

test('a post, and the people it mentions, have a letter for a picture', async ({ page }) => {
  await signIn(page)
  const link = (who: typeof unset) => `<a href="${who.url}" class="u-url mention">@${who.username}</a>`
  const mention = ({ id, username, acct, url, display_name, avatar_static }: typeof unset) =>
    ({ id, username, acct, url, display_name, avatar_static, emojis: [] })
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [{
    id: '9', account: unset, content: `<p>hello ${link(unset)} and ${link(gone)}</p>`,
    created_at: '2026-01-01T00:00:00Z', sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
    uri: `${unset.uri}/statuses/9`, url: `${unset.url}/9`, replies_count: 0, reblogs_count: 0, favourites_count: 0,
    edited_at: null, media_attachments: [], mentions: [mention(unset), mention(gone)], tags: [], emojis: [],
    reblog: null, card: null, poll: null,
  }] }))
  await page.goto('/')
  const chips = page.locator('.status-content .mention-chip')
  await expect(chips).toHaveCount(2)
  await drawnAsLetter(chips.nth(0), 'O')
  await drawnAsLetter(chips.nth(1), 'W')
  await drawnAsLetter(page.locator('[data-post] [data-slot="avatar"]').first(), 'O')
  // The letter is a picture, not part of what the chip says.
  await expect(chips).toHaveText(['@oak Sam', '@willow Sage'])
})

test('the letter is the first of the handle, past what is not a letter or digit', async ({ page }) => {
  await signIn(page)
  const people = [
    account('4', '__fern', 'One', UNSET),
    account('5', '9lives@other.example', 'Two', UNSET),
    account('6', '___@other.example', 'Three', UNSET),
  ]
  await page.route('**/api/v1/accounts/1/following**', (r) => r.fulfill({ json: people }))
  await page.goto('/messages')
  await page.getByRole('button', { name: 'New', exact: true }).click()
  const picture = (name: RegExp) =>
    page.getByRole('dialog', { name: 'New message' }).getByRole('option', { name }).locator('[data-slot="avatar"]')
  await drawnAsLetter(picture(/One/), 'F')
  await drawnAsLetter(picture(/Two/), '9')
  // With neither, it is an icon of a person.
  await expect(picture(/Three/).locator('svg')).toBeVisible()
  await expect(picture(/Three/).locator('[data-letter]')).toHaveCount(0)
})

test('no letter flashes where a picture is on its way', async ({ page }) => {
  await signIn(page)
  let answer = () => {}
  const held = new Promise<void>((resolve) => { answer = resolve })
  await page.route(GONE, async (r) => {
    await held
    await r.fulfill({ status: 404, body: '' })
  })
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: gone }))
  await page.route('**/api/v1/accounts/3/**', (r) => r.fulfill({ json: [] }))
  await page.goto('/@willow@other.example')
  const letter = page.locator('[data-profile-picture] [data-letter]')
  await expect(letter).toBeAttached()
  await expect(letter).toBeHidden()
  answer()
  await expect(letter).toBeVisible()
})

test('a profile picture that does not load does not open', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: gone }))
  await page.route('**/api/v1/accounts/3/**', (r) => r.fulfill({ json: [] }))
  await page.goto('/@willow@other.example')
  await drawnAsLetter(page.locator('[data-profile-picture]'), 'W')
  await expect(page.getByRole('button', { name: 'View profile picture' })).toHaveCount(0)
})

test('a header that does not load is left out', async ({ page }) => {
  const requested = await signIn(page)
  const header = 'https://example.invalid/media/gone-header.png'
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: { ...gone, header, header_static: header } }))
  await page.route('**/api/v1/accounts/3/**', (r) => r.fulfill({ json: [] }))
  await page.goto('/@willow@other.example')
  await expect(page.locator('[data-profile-picture]')).toBeVisible()
  await expect.poll(() => requested).toContain(header)
  await expect(page.locator(`img[src="${header}"]`)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'View header image' })).toHaveCount(0)
})
