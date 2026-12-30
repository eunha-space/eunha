import { expect, test, type Page } from '@playwright/test'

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


const names: [string, string][] = [['oak', 'Oak'], ['willow@other.example', 'Willow'], ['maple', 'Maple'], ['juniper@trees.example', 'Juniper'], ['quince', 'Quince'], ['9lives@other.example', 'Nine'], ['ivy', 'Ivy'], ['___@other.example', 'Blank']]
const people = names.map(([a, n], i) => account(String(i + 20), a, n, UNSET))
const link = (who: typeof unset) => `<a href="${who.url}" class="u-url mention">@${who.username}</a>`
const mention = ({ id, username, acct, url, display_name, avatar_static }: typeof unset) =>
  ({ id, username, acct, url, display_name, avatar_static, emojis: [] })
const post = (id: string, who: typeof unset, content: string) => ({
  id, account: who, content, created_at: '2026-01-01T00:00:00Z', sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: `${who.uri}/statuses/${id}`, url: `${who.url}/${id}`, replies_count: 0, reblogs_count: 0, favourites_count: 0,
  edited_at: null, media_attachments: [], mentions: people.map(mention), tags: [], emojis: [], reblog: null, card: null, poll: null,
})
for (const scheme of ['light', 'dark'] as const) for (const font of ['Inter', '"JetBrains Mono"']) {
  test(`letters ${scheme} ${font}`, async ({ browser, baseURL }, info) => {
    const context = await browser.newContext({ baseURL, colorScheme: scheme, viewport: { width: 390, height: 760 }, deviceScaleFactor: 2, locale: 'en-US' })
    const page = await context.newPage()
    // The iPhone's own font is not here; Inter is nearest to it.
    await page.addInitScript((f) => {
      const add = () => {
        const style = document.createElement('style')
        style.textContent = `:root{--font-sans:${f},sans-serif}html{font-family:${f},sans-serif}`
        document.documentElement.append(style)
      }
      if (document.documentElement) add()
      else document.addEventListener('readystatechange', add, { once: true })
    }, font)
    const shot = async (name: string) => {
      await page.waitForTimeout(1500)
      const data = await page.screenshot({ type: 'jpeg', quality: 90 })
      const text = data.toString('base64')
      const id = `${info.project.name}-${font === 'Inter' ? 'sf' : 'mono'}-${scheme}-${name}`
      for (let i = 0; i * 3000 < text.length; i++) console.log(`PIC ${id} ${String(i).padStart(4, '0')} ${text.slice(i * 3000, (i + 1) * 3000)}`)
    }
    await signIn(page)
    const posts = people.slice(0, 6).map((p, i) => post(String(90 - i), p, `<p>hello ${link(people[(i + 1) % 8]!)} and ${link(people[(i + 3) % 8]!)}</p>`))
    await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: posts }))
    await page.route('**/api/v1/accounts/1/following**', (r) => r.fulfill({ json: people }))
    await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: people[1] }))
    await page.route('**/api/v1/accounts/21/**', (r) => r.fulfill({ json: [] }))
    await page.goto('/')
    await expect(page.locator('[data-post] [data-letter]').first()).toBeVisible()
    await shot('home')
    await page.goto('/@willow@other.example')
    await expect(page.locator('[data-profile-picture]')).toBeVisible()
    await shot('profile')
    await page.goto('/messages')
    await page.getByRole('button', { name: 'New', exact: true }).click()
    await expect(page.getByRole('dialog').getByRole('option').first()).toBeVisible()
    await shot('message')
  })
}
