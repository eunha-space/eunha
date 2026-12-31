import { expect, test, type Page } from '@playwright/test'

// On a computer, two fingers going sideways on a trackpad go from one timeline
// to the next, in the row iPhone and iPad have (`TimelineScroller`).

test.use({ viewport: { width: 1280, height: 800 } })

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
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '', avatar_static: '', source: { privacy: 'public' },
  } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    domain: 'community.example', title: 'Community', registrations: { enabled: false },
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

// Two fingers on a trackpad over the timeline, with the start and the end that
// tell the browser when to snap: a mouse's wheel has neither.
async function swipe(page: Page, by: number) {
  const cdp = await page.context().newCDPSession(page)
  const { x, width } = (await row(page).boundingBox())!
  await cdp.send('Input.synthesizeScrollGesture', {
    x: x + width / 2, y: 400, xDistance: by, yDistance: 0, speed: 1500, gestureSourceType: 'mouse',
  })
}

test('a trackpad goes to the timeline beside this one, and each is where it was left', async ({ page }) => {
  const loads = await open(page)
  // Most go by the tabs, so none is fetched until it is on its way.
  await page.waitForTimeout(2500)
  expect(loads).toEqual({ home: 1, local: 0, other: 0 })

  await page.mouse.move(640, 400)
  await page.mouse.wheel(0, 600)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(600)
  await swipe(page, -400)
  await expect(page).toHaveURL(/\/local$/)
  await on(page, 'localhost')
  await expect(page.getByText('local 0.')).toBeInViewport()
  await swipe(page, 400)
  await expect(page).toHaveURL(/\/$/)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(600)
  // Less where room is kept for a scrollbar.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
})

test('text selected past the side of a timeline does not bring in the next', async ({ page }) => {
  await open(page)
  const text = (await page.getByText('home 0.').boundingBox())!
  await page.mouse.move(text.x + 2, text.y + text.height / 2)
  await page.mouse.down()
  for (let x = 1000; x < 1270; x += 10) await page.mouse.move(x, text.y + 40)
  await page.waitForTimeout(300)
  expect(await row(page).evaluate((el) => el.scrollLeft)).toBe(0)
  await page.mouse.up()
  expect(await row(page).evaluate((el) => getComputedStyle(el).overflowX)).toBe('auto')
  await expect(page).toHaveURL(/\/$/)
})
