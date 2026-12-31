import { test, type Page } from '@playwright/test'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const bob = { id: '2', username: 'bob', acct: 'bob', display_name: 'Bob', avatar: '', url: 'https://example.com/@bob', emojis: [], fields: [] }
const post = (id: string, text: string) => ({
  id, uri: `https://example.com/s/${id}`, url: `https://example.com/@bob/${id}`, created_at: new Date().toISOString(),
  account: bob, content: `<p>${text} ${'words of a post '.repeat(12)}</p>`, visibility: 'public', sensitive: false, spoiler_text: '',
  media_attachments: [{ id: `m${id}`, type: 'image', url: `/media/${id}.svg`, preview_url: `/media/${id}.svg`, remote_url: null, description: 'a picture', blurhash: null, meta: { small: { width: 480, height: 440, aspect: 480 / 440 } } }], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  reblog: null, poll: null, card: null, language: 'en', favourited: false, bookmarked: false,
})
async function open(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: { id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '', avatar_static: '', source: { privacy: 'public' } } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: { domain: 'community.example', title: 'Community', registrations: { enabled: false }, configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } } } }))
  await page.route('**/api/v1/timelines/**', (r) => {
    const url = r.request().url()
    if (url.includes('max_id')) return r.fulfill({ json: [] })
    const name = url.includes('/home') ? 'home' : url.includes('local=true') ? 'local' : 'other'
    return r.fulfill({ json: Array.from({ length: 30 }, (_, i) => post(String(1000 - i), `${name} ${i}.`)) })
  })
  await page.route('**/media/**', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="440"><rect width="480" height="440" fill="teal"/></svg>' }))
  await page.goto('/')
  await page.getByText('home 0.').waitFor()
  await page.waitForTimeout(3000)
}
const state = (page: Page) => page.evaluate(() => {
  const row = document.querySelector('.timeline-scroller')
  const pager = document.querySelector<HTMLElement>('.timeline-pager')
  const tab = [...document.querySelectorAll('[data-slot="timeline-tabs"] a')].findIndex((a) => a.hasAttribute('aria-current'))
  return { tab, at: row ? row.scrollLeft / row.clientWidth : tab, left: pager?.style.transform ?? '' }
})
for (const [name, userAgent] of [['iphone', IPHONE], ['android', ANDROID]]) test.describe(name, () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, userAgent })
  test('images', async ({ page }) => {
    test.setTimeout(200_000)
    await open(page)
    const cdp = await page.context().newCDPSession(page)
    const out: string[] = []
    for (const y of [470, 420, 300]) for (const step of [6, 20, 40]) for (const way of [1, -1]) {
      const [a, b] = way > 0 ? [340, 80] : [60, 320]
      const on = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, [a, y])
      const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', f: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: a + (b - a) * f, y: y + 4 * f }] })
      await send('touchStart', 0)
      for (let i = 1; i <= 12; i++) { await send('touchMove', i / 12); await page.waitForTimeout(step) }
      await send('touchEnd', 1)
      await page.waitForTimeout(1200)
      const s = await state(page)
      out.push(`${s.tab === (way > 0 ? 1 : 0) ? 'ok' : 'LOST'} on ${on} at ${y}, step ${step}, way ${way}: ${JSON.stringify(s)}`)
      if (s.tab !== (way > 0 ? 1 : 0)) { await page.locator('[data-slot="timeline-tabs"] a').nth(way > 0 ? 1 : 0).click(); await page.waitForTimeout(900) }
    }
    console.log(`== ${name}\n${out.join('\n')}`)
  })
})
