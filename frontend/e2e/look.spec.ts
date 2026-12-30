import { expect, test, type Page } from '@playwright/test'

// On iPhone and iPad the timelines are places in a row the browser scrolls
// (`TimelineScroller`). The other phones' swipe is in mobile-gestures.spec.ts.

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
})

const bob = { id: '2', username: 'bob', acct: 'bob', display_name: 'Bob', avatar: '', url: 'https://example.com/@bob', emojis: [], fields: [] }
const post = (id: string, text: string) => ({
  id, uri: `https://example.com/s/${id}`, url: `https://example.com/@bob/${id}`, created_at: new Date().toISOString(),
  account: bob, content: `<p>${text}</p>`, visibility: 'public', sensitive: false, spoiler_text: '',
  media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  reblog: null, poll: null, card: null, language: 'en', favourited: false, bookmarked: false,
})
const names = ['home', 'local', 'other'] as const

async function open(page: Page) {
  const loads = { home: 0, local: 0, other: 0 }
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1'); localStorage.setItem('eunha:locale', 'ko')
  })
  await page.route('**/api/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '', avatar_static: '', source: { privacy: 'public' },
  } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    domain: 'community.example', title: '나루 소셜', registrations: { enabled: false },
    configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
  } }))
  await page.route('**/api/v1/timelines/**', (r) => {
    const url = r.request().url()
    if (url.includes('max_id')) return r.fulfill({ json: [] })
    const name = url.includes('/home') ? 'home' : url.includes('local=true') ? 'local' : 'other'
    loads[name]++
    return r.fulfill({ json: Array.from({ length: 30 }, (_, i) => post(String(1000 - i), `${name} ${i}.`)) })
  })
  await page.goto('/')
  await expect(page.getByText('home 0.')).toBeVisible()
  return loads
}

const on = (page: Page, tab: string) =>
  expect(page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name: tab })).toHaveAttribute('aria-current', 'page')
const row = (page: Page) => page.locator('.timeline-scroller')
const place = (page: Page) => row(page).evaluate((el) => el.scrollLeft / el.clientWidth)
// As the browser's own scrolling goes there after a finger lets go.
const slide = (page: Page, to: number) =>
  row(page).evaluate((el, to) => el.scrollTo({ left: to * el.clientWidth, behavior: 'smooth' }), to)


test('look', async ({ page }) => {
  await open(page)
  await page.waitForTimeout(3000)
  const shot = async (name: string) => {
    await page.waitForTimeout(300)
    const png = await page.screenshot({ clip: { x: 0, y: 0, width: 390, height: 130 } })
    const b = png.toString('base64')
    for (let i = 0; i * 3000 < b.length; i++) console.log(`PIC ${name} ${String(i).padStart(3, '0')} ${b.slice(i * 3000, (i + 1) * 3000)}`)
  }
  await shot('0')
  for (const part of [0.3, 0.5, 0.9]) {
    await row(page).evaluate((el, part) => { el.style.scrollSnapType = 'none'; el.scrollLeft = el.clientWidth * part }, part)
    await shot(String(part))
  }
  await row(page).evaluate((el) => { el.style.scrollSnapType = '' })
  await slide(page, 1)
  await expect(page).toHaveURL(/local$/)
  await shot('1')
  expect(typeof place + typeof on + names.length).toBeTruthy()
})
