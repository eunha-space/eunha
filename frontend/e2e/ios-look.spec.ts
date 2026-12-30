import { expect, test } from '@playwright/test'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
const names = ['Bob', 'Carol', 'Dan', 'Erin', 'Frank']
const person = (i: number) => ({
  id: String(3 + i % 5), username: names[i % 5].toLowerCase(), acct: names[i % 5].toLowerCase(), display_name: names[i % 5], note: '', url: 'https://example.invalid/@bob',
  uri: 'https://example.invalid/users/bob', avatar: '', avatar_static: '', header: '', header_static: '',
  followers_count: 0, following_count: 0, statuses_count: 0, created_at: '2026-01-01T00:00:00.000Z',
  last_status_at: null, emojis: [], fields: [], locked: false, bot: false, group: false,
})
const post = (i: number) => ({
  id: String(1000 - i), account: person(i), content: `<p>A made-up post, number ${i + 1}.</p>`, created_at: '2026-12-30T00:00:00.000Z',
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: `https://example.invalid/s/${i}`, url: `https://example.invalid/@bob/${i}`,
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
  media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
})
const posts = Array.from({ length: 20 }, (_, i) => post(i))
for (const [size, viewport] of [['phone', { width: 390, height: 844 }], ['wide', { width: 1200, height: 800 }]] as const)
  for (const theme of ['light', 'dark'] as const)
    test.describe(`${size} ${theme}`, () => {
      test.use({ viewport, colorScheme: theme, deviceScaleFactor: 2, ...(size === 'phone' ? { hasTouch: true, userAgent: IPHONE } : {}) })
      for (const [name, path] of [['notifications', '/notifications'], ['home', '/'], ['saved', '/bookmarks'], ['explore', '/explore/posts'], ['search', '/search?q=hi'], ['followers', '/@bob/followers']])
        test(name, async ({ page }) => {
          await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: theme })
          await page.addInitScript(() => {
            localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
            localStorage.setItem('eunha:active-account', '1')
          })
          await page.route('**/api/**', (r) => r.fulfill({ json: [] }))
          await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: { ...person(0), id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', source: { privacy: 'public' } } }))
          await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: person(0) }))
          await page.route('**/api/v1/accounts/3/followers**', (r) => r.fulfill({ json: [1, 2, 3].map(person) }))
          await page.route('**/api/v2/search**', (r) => r.fulfill({ json: { accounts: [], statuses: posts, hashtags: [] } }))
          await page.route('**/api/v1/markers', (r) => r.fulfill({ json: {} }))
          for (const at of ['timelines/home', 'bookmarks', 'trends/statuses']) await page.route(`**/api/v1/${at}**`, (r) => r.fulfill({ json: posts }))
          await page.route('**/api/v1/notifications**', (r) => r.fulfill({ json: posts.map((status, i) => ({ id: String(2000 - i), type: 'mention', created_at: status.created_at, account: status.account, status })) }))
          await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
          await page.route('**/api/v2/instance', () => {})
          if (name === 'saved') await page.route('**/api/v1/favourites**', () => {}), await page.route('**/api/v1/bookmarks**', () => {})
          if (name === 'followers') await page.route('**/api/v1/accounts/3/followers**', () => {})
          await page.goto(path)
          await expect(page.getByRole('progressbar', { name: 'Loading' })).toBeVisible()
          await page.waitForTimeout(1500)
          await page.screenshot({ path: `look/${size}-${theme}-${name}.jpg`, type: 'jpeg', quality: 85, clip: { x: 0, y: 0, width: viewport.width, height: 330 } })
          await page.evaluate(() => window.scrollTo(0, 500))
          await page.waitForTimeout(300)
          await page.screenshot({ path: `look/${size}-${theme}-${name}-down.jpg`, type: 'jpeg', quality: 85, clip: { x: 0, y: 0, width: viewport.width, height: 330 } })
        })
    })
