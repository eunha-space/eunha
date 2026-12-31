import { expect, test, type Page } from '@playwright/test'

// Avatars hold still unless GIFs auto-play or the pointer is over them, as
// Mastodon's `Avatar` does: your own in the rail, the composer's suggestions,
// the invite tree and the moderation pages too. Every request is stubbed.
const account = (id: string, acct: string, name: string) => ({
  id, username: acct, acct, display_name: name, note: '',
  url: `https://example.invalid/@${acct}`, uri: `https://example.invalid/users/${acct}`,
  avatar: `/media/${acct}.gif`, avatar_static: `/media/${acct}.png`,
  header: '', header_static: '', followers_count: 0, following_count: 0, statuses_count: 0,
  created_at: '2026-01-01T00:00:00.000Z', last_status_at: null, emojis: [], fields: [],
  locked: false, bot: false, group: false,
})
const me = account('1', 'alice', 'Alice')

async function signIn(page: Page, permissions = 0, cached: Record<string, unknown> = { id: '1', acct: 'alice' }) {
  const requested: string[] = []
  await page.addInitScript((saved) => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: saved }]))
    localStorage.setItem('eunha:active-account', '1')
  }, cached)
  await page.route('**/media/**', (r) => {
    requested.push(new URL(r.request().url()).pathname)
    return r.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#287da8" /></svg>',
    })
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    ...me, source: { privacy: 'public' }, role: { id: '3', name: 'Admin', permissions: String(permissions) },
  } }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/announcements**', (r) => r.fulfill({ json: [] }))
  return requested
}

test('FIXED one @mention suggestions show still avatars', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/accounts/search**', (r) => r.fulfill({ json: [account('2', 'bob', 'Bob')] }))
  await page.goto('/')
  await page.evaluate(() => {
    const w = window as unknown as { log: string[] }; w.log = []
    const at = () => { const p = document.querySelector('.suggestions-popup'); return p ? `popup ${p.getBoundingClientRect().top.toFixed(1)} anim ${p.getAnimations().map((a) => Number(a.currentTime).toFixed(0))}` : 'none' }
    for (const k of ['pointermove', 'pointerover', 'pointerout']) window.addEventListener(k, (e) => {
      const el = e.target as HTMLElement
      w.log.push(`${performance.now().toFixed(0)} ${k} ${(e as PointerEvent).clientX},${(e as PointerEvent).clientY} ${el.tagName}.${el.dataset?.slot ?? ''} ${at()}`)
    }, true)
  })
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('textbox').pressSequentially('hi @bo')
  const option = page.getByRole('option', { name: /Bob/ })
  await expect(option.locator('img')).toHaveAttribute('src', '/media/bob.png')
  // The list slides in, and would leave a pointer put there before it has.
  await expect.poll(() => page.locator('.suggestions-popup').evaluate((el) => el.getAnimations().length)).toBe(0)
  await option.locator('img').hover()
  await expect(option.locator('img')).toHaveAttribute('src', '/media/bob.gif', { timeout: 2000 }).catch(async (e) => { throw new Error((await page.evaluate(() => (window as unknown as { log: string[] }).log)).slice(-14).join('\n') + e.message.slice(0, 200)) })
})

test('BEFORE one @mention suggestions show still avatars', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/accounts/search**', (r) => r.fulfill({ json: [account('2', 'bob', 'Bob')] }))
  await page.goto('/')
  await page.evaluate(() => {
    const w = window as unknown as { log: string[] }; w.log = []
    const at = () => { const p = document.querySelector('.suggestions-popup'); return p ? `popup ${p.getBoundingClientRect().top.toFixed(1)} anim ${p.getAnimations().map((a) => Number(a.currentTime).toFixed(0))}` : 'none' }
    for (const k of ['pointermove', 'pointerover', 'pointerout']) window.addEventListener(k, (e) => {
      const el = e.target as HTMLElement
      w.log.push(`${performance.now().toFixed(0)} ${k} ${(e as PointerEvent).clientX},${(e as PointerEvent).clientY} ${el.tagName}.${el.dataset?.slot ?? ''} ${at()}`)
    }, true)
  })
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('textbox').pressSequentially('hi @bo')
  const option = page.getByRole('option', { name: /Bob/ })
  await expect(option.locator('img')).toHaveAttribute('src', '/media/bob.png')
  await option.locator('img').hover()
  await expect(option.locator('img')).toHaveAttribute('src', '/media/bob.gif', { timeout: 2000 }).catch(async (e) => { throw new Error((await page.evaluate(() => (window as unknown as { log: string[] }).log)).slice(-14).join('\n') + e.message.slice(0, 200)) })
})

