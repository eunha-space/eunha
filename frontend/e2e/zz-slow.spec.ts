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

test('trace', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/accounts/search**', (r) => r.fulfill({ json: [account('2', 'bob', 'Bob')] }))
  await page.goto('/')
  await page.evaluate(() => {
    const w = window as unknown as { log: string[] }; w.log = []
    let last = ''
    const r = (q: string) => { const b = document.querySelector(q)?.getBoundingClientRect(); return b ? `${b.top.toFixed(1)}+${b.height.toFixed(1)}` : '-' }
    const step = () => {
      const p = document.querySelector<HTMLElement>('.suggestions-popup')
      const up = p?.parentElement
      const now = `Y ${scrollY}/${document.documentElement.scrollHeight - innerHeight} val ${JSON.stringify(document.querySelector('textarea')?.value)} dialog ${r('[role=dialog]:not(.suggestions-popup)')} ta ${r('textarea')} popup ${r('.suggestions-popup')} side ${p?.dataset.side} attrs ${p?.getAttributeNames().filter((n) => n.startsWith('data-')).join(',')} positioner ${up?.style.transform || up?.style.top} img ${r('[role=option] img')} src ${document.querySelector('[role=option] img')?.getAttribute('src')} anims ${document.getAnimations().map((a) => `${(a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty}@${Number(a.currentTime).toFixed(0)}${a.playState[0]}`).slice(0, 6)}`
      if (now !== last) { last = now; w.log.push(`${performance.now().toFixed(0)} ${now}`) }
      requestAnimationFrame(step)
    }
    step()
    window.addEventListener('pointermove', (e) => w.log.push(`${performance.now().toFixed(0)} MOVE ${e.clientX},${e.clientY}`), true)
  })
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('textbox').pressSequentially('hi @bo')
  const option = page.getByRole('option', { name: /Bob/ })
  await expect(option.locator('img')).toHaveAttribute('src', '/media/bob.png')
  await option.locator('img').hover()
  const ok = await expect(option.locator('img')).toHaveAttribute('src', '/media/bob.gif', { timeout: 1500 }).then(() => true, () => false)
  const log = await page.evaluate(() => (window as unknown as { log: string[] }).log)
  console.log(`TRACE ${ok}\n` + log.join('\n'))
})
