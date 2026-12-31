import { expect, test, type Page } from '@playwright/test'
import { finger } from './row-finger.ts'

// The timeline a finger brings in is whole as it comes: its posts and their
// pictures are there from the first frame, not placeholders that give way to
// them (`useBeside`). In both engines, on iPhone's row of timelines; the other
// phones' is at the end.

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const account = (name: string) => ({
  id: name, username: name, acct: name, display_name: name, note: '', url: `https://example.invalid/@${name}`,
  uri: `https://example.invalid/users/${name}`, avatar: `/media/avatar-${name}.svg`, avatar_static: `/media/avatar-${name}.svg`,
  header: '', header_static: '', emojis: [], fields: [], followers_count: 0, following_count: 9, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', last_status_at: null, locked: false, bot: false, group: false,
})
const media = (type: 'image' | 'gifv', name: string) => ({
  id: `m-${name}`, type, url: type === 'image' ? `/media/${name}.svg` : `/media/${name}.mp4`, preview_url: `/media/${name}.svg`,
  remote_url: null, description: null, blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj', meta: { small: { width: 480, height: 320, aspect: 1.5 } },
})
// Every other post has a picture, the third of each feed a GIF, and the fourth
// a picture that is hidden.
const post = (feed: string, n: number) => {
  const name = `${feed}-${n}`
  return {
    id: String(n), account: account(name), content: `<p>${feed} ${n}.</p>`, created_at: '2026-01-01T00:00:00Z',
    in_reply_to_id: null, in_reply_to_account_id: null, sensitive: n === 997, spoiler_text: '', visibility: 'public', language: 'en',
    uri: `https://example.invalid/${name}`, url: `https://example.invalid/s/${name}`, replies_count: 0, reblogs_count: 0,
    favourites_count: 0, edited_at: null, mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
    media_attachments: n === 998 ? [media('gifv', `gif-${name}`)] : n === 997 ? [media('image', `hidden-${name}`)] : n % 2 ? [] : [media('image', `photo-${name}`)],
  }
}

async function open(page: Page, path = '/') {
  const newest: Record<string, number> = { home: 1000, local: 1000, other: 1000 }
  const loads: Record<string, number> = { home: 0, local: 0, other: 0, all: 0, mentions: 0 }
  const pictures: string[] = []
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '9', acct: 'me' } }]))
    localStorage.setItem('eunha:active-account', '9')
  })
  await page.route('**/api/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: { ...account('me'), id: '9', source: { privacy: 'public' } } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    title: 'Example', domain: 'example.invalid', registrations: { enabled: false },
    configuration: { timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
  } }))
  const feedOf = (feed: string, url: string) => {
    if (new URL(url).searchParams.has('max_id')) return []
    loads[feed]++
    return Array.from({ length: 20 }, (_, i) => post(feed, (newest[feed] ?? 1000) - i))
  }
  await page.route('**/api/v1/timelines/**', (r) => {
    const url = r.request().url()
    return r.fulfill({ json: feedOf(url.includes('/home') ? 'home' : url.includes('local=true') ? 'local' : 'other', url) })
  })
  await page.route('**/api/v1/notifications?**', (r) => {
    const url = r.request().url()
    const feed = new URL(url).searchParams.has('types[]') ? 'mentions' : 'all'
    return r.fulfill({ json: feedOf(feed, url).map((status) => ({
      id: status.id, type: 'mention', created_at: status.created_at, account: status.account, status,
    })) })
  })
  await page.route('**/media/**', async (r) => {
    const name = new URL(r.request().url()).pathname.replace('/media/', '')
    if (!name.endsWith('.svg')) return r.fulfill({ status: 404 })
    pictures.push(name)
    // Long enough to be seen without.
    await new Promise((resolve) => setTimeout(resolve, 150))
    return r.fulfill({
      contentType: 'image/svg+xml', headers: { 'cache-control': 'max-age=3600' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320"><rect width="480" height="320" fill="teal"/></svg>',
    })
  })
  await page.goto(path)
  await expect(page.locator('[data-post]').first()).toBeVisible()
  return { newest, loads, pictures }
}

// The next timelines are there, with the pictures they will be seen with.
async function ready(page: Page, ...feeds: string[]) {
  for (const feed of feeds) {
    const rest = page.locator('.timeline-rest').filter({ hasText: `${feed} 1000.` })
    await expect(rest).toHaveCount(1, { timeout: 15_000 })
    await expect.poll(() => rest.evaluate((el, src) => {
      const picture = el.querySelector<HTMLImageElement>(`img[src="${src}"]`)
      return !!picture?.complete && picture.naturalWidth > 0
    }, `/media/photo-${feed}-1000.svg`)).toBe(true)
  }
}

const row = (page: Page) => page.locator('.timeline-scroller')
const slide = (page: Page, to: number) =>
  row(page).evaluate((el, to) => el.scrollTo({ left: to * el.clientWidth, behavior: 'smooth' }), to)

// What is on screen and not whole, in any frame from now until the page is at
// `path`, and for a while after. Pictures only in WebKit: in Chromium,
// answering requests turns off the cache, so each is asked for as it is drawn.
async function watch(page: Page) {
  const pictures = test.info().project.name === 'webkit'
  await page.evaluate((pictures) => {
    const w = window as unknown as { partly: string[]; frames: number }
    w.partly = []
    w.frames = 0
    const seen = (el: Element) => {
      const { left, right, top, bottom, width } = el.getBoundingClientRect()
      return width > 0 && right > 1 && left < innerWidth - 1 && bottom > 0 && top < innerHeight
    }
    const look = () => {
      w.frames++
      const feed = document.querySelector('.timeline-scroller, .timeline-pager')!
      if ([...feed.querySelectorAll('[data-slot="skeleton"]')].some(seen)) w.partly.push('placeholders')
      for (const it of feed.querySelectorAll('[data-row]')) {
        if (seen(it) && Number(getComputedStyle(it).opacity) < 1) w.partly.push('a faint post')
      }
      if (pictures) for (const img of feed.querySelectorAll('img')) {
        if (seen(img) && (!img.complete || !img.naturalWidth || Number(getComputedStyle(img).opacity) < 1)) w.partly.push(img.src)
      }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  }, pictures)
  return async (path: string) => {
    await expect(page).toHaveURL(new RegExp(`${path}$`))
    await page.waitForTimeout(600)
    const { partly, frames } = await page.evaluate(() => {
      const { partly, frames } = window as unknown as { partly: string[]; frames: number }
      return { partly, frames }
    })
    expect(frames).toBeGreaterThan(5)
    return [...new Set(partly)]
  }
}

test.describe('on an iPhone', () => {
  test.use({ userAgent: IPHONE })

  test('a timeline is whole as it comes in, the first time and again', async ({ page }) => {
    const { loads } = await open(page)
    await ready(page, 'local')
    // Beside the page, not part of it.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    await expect(page.getByText('local 1000.')).not.toBeInViewport()

    for (const [to, path, next] of [[1, '/local', ['home', 'other']], [2, '/public', ['local']], [1, '/local', ['home', 'other']], [0, '/', ['local']]] as const) {
      const partly = await watch(page)
      await slide(page, to)
      expect(await partly(path)).toEqual([])
      await expect(page.locator('.timeline-peek')).toHaveCount(0)
      await ready(page, ...next)
    }
    // Being there beforehand did not have each asked for at every stop.
    expect(loads.other).toBe(1)
  })

  test('one put back is there for the next swipe', async ({ page }) => {
    const { loads } = await open(page)
    await ready(page, 'local')
    await finger(page, 'touchstart')
    await row(page).evaluate((el) => {
      el.style.scrollSnapType = 'none'
      el.scrollLeft = el.clientWidth / 3
    })
    await expect(page.locator('.timeline-peek')).toHaveCount(1)
    const partly = await watch(page)
    await row(page).evaluate((el) => { el.scrollLeft = 0 })
    await finger(page, 'touchend')
    await expect(page.locator('.timeline-peek')).toHaveCount(0)
    await row(page).evaluate((el) => { el.style.scrollSnapType = '' })
    await slide(page, 1)
    expect(await partly('/local')).toEqual([])
    expect(loads.local).toBe(1)
  })

  test('one left further down is whole where it was left', async ({ page }) => {
    await open(page)
    await page.evaluate(() => { dispatchEvent(new Event('wheel')); scrollTo(0, 900) })
    await ready(page, 'local')
    await slide(page, 1)
    await expect(page).toHaveURL(/\/local$/)
    const home = page.locator('.timeline-rest').filter({ hasText: 'home 1000.' })
    await expect(home).toHaveCount(1)
    await page.waitForTimeout(500)
    const partly = await watch(page)
    await slide(page, 0)
    expect(await partly('/')).toEqual([])
    await expect.poll(() => page.evaluate(() => Math.round(scrollY))).toBe(900)
  })

  test('what came meanwhile comes in with its pictures', async ({ page, browserName }) => {
    test.skip(browserName !== 'webkit', 'pictures are not kept where requests are answered here')
    const { newest } = await open(page)
    await ready(page, 'local')
    await slide(page, 1)
    await expect(page).toHaveURL(/\/local$/)
    await ready(page, 'home')
    newest.home = 1002
    const partly = await watch(page)
    await slide(page, 0)
    await expect(page.getByText('home 1002.')).toBeInViewport()
    expect(await partly('/')).toEqual([])
  })

  test('beside the page nothing plays, and what is hidden is not fetched', async ({ page }) => {
    const { pictures } = await open(page)
    await ready(page, 'local')
    await expect(page.locator('.timeline-rest [data-post]')).not.toHaveCount(0)
    await expect(page.locator('.timeline-rest video')).toHaveCount(0)
    await slide(page, 1)
    await expect(page).toHaveURL(/\/local$/)
    await expect(page.locator('.timeline-peek')).toHaveCount(0)
    await expect(page.locator('.timeline-place:not([data-beside]) video')).toHaveCount(1)
    expect(pictures.filter((name) => name.startsWith('hidden'))).toEqual([])
    // Nor all it has, only what will be on screen.
    expect(pictures).not.toContain('photo-other-982.svg')
  })

  test('Notifications’ tabs do the same', async ({ page }) => {
    await open(page, '/notifications')
    await ready(page, 'mentions')
    const partly = await watch(page)
    await slide(page, 1)
    expect(await partly('/notifications/mentions')).toEqual([])
  })
})

test('on another phone, a timeline is there before the finger is', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'touches are sent through Chromium’s DevTools')
  await open(page)
  await expect(page.locator('.timeline-rest').filter({ hasText: 'local 1000.' })).toHaveCount(1, { timeout: 15_000 })
  // It makes the page neither wider nor longer.
  const size = () => page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])
  const [width, height] = await size()
  expect(width).toBe(390)
  expect(height).toBeLessThan(2 * (await page.locator('.timeline-pager').evaluate((el) => el.clientHeight)))

  const partly = await watch(page)
  const cdp = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: 500 }] })
  await send('touchStart', 350)
  for (let x = 350; x >= 60; x -= 15) await send('touchMove', x)
  await send('touchEnd', 60)
  expect(await partly('/local')).toEqual([])
  await expect(page.getByText('local 1000.')).toBeInViewport()
})
