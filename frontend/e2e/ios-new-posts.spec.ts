import { deflateSync, crc32 } from 'node:zlib'
import { expect, test, type Page } from '@playwright/test'

import { streaming } from './streaming.ts'

// What a reader sees as new posts come in, and between pressing the button for
// them and reading them, frame by frame, in both engines: nothing moves as they
// go in above, the posts are there, whole, before the page reaches them, and
// nothing changes once it has. What the button does besides is in
// new-posts.spec.ts.

test.use({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  hasTouch: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
})

const account = (id: string, name: string, avatar = '') => ({
  id, username: name, acct: name, display_name: name, note: '',
  url: `https://example.invalid/@${name}`, uri: `https://example.invalid/users/${name}`,
  avatar, avatar_static: avatar, header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
})
type Post = Record<string, unknown> & { id: string }
const post = (id: number, more: Record<string, unknown> = {}): Post => ({
  id: String(id), account: account('2', 'bob'), content: `<p>post ${id}.</p>`, created_at: '2026-01-01T00:00:00Z',
  in_reply_to_id: null, in_reply_to_account_id: null,
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: `https://example.invalid/${id}`, url: `https://example.invalid/@bob/${id}`,
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
  media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null, ...more,
})
const many = (from: number, count: number) => Array.from({ length: count }, (_, i) => post(from - i))

const by = (id: number) => account(String(id), `writer${id}`, `/media/avatar-${id}.png`)
const picture = (id: number) => ({
  id: `m${id}`, type: 'image', url: `/media/large-${id}.png`, preview_url: `/media/small-${id}.png`, remote_url: null,
  description: null, blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj',
  meta: { original: { width: 1200, height: 800, aspect: 1.5 }, small: { width: 480, height: 320, aspect: 1.5 } },
})
const card = (id: number) => ({
  url: `https://example.invalid/page/${id}`, title: `Page ${id}`, description: 'What it is about', type: 'link', author_name: '',
  author_url: '', provider_name: 'Example', provider_url: '', html: '', width: 1200, height: 630,
  image: `/media/card-${id}.png`, embed_url: '', blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj', language: 'en', published_at: null, authors: [],
})
// One of each kind: with a picture, with a link's preview, a boost of another
// with a picture, and plain.
const varied = (id: number): Post => {
  const kinds = [
    () => post(id, { account: by(id), media_attachments: [picture(id)] }),
    () => post(id, { account: by(id), card: card(id) }),
    () => post(id, { account: by(id), content: '', reblog: post(id + 5000, {
      account: by(id + 5000), content: `<p>post ${id}.</p>`, media_attachments: [picture(id + 5000)],
    }) }),
    () => post(id, { account: by(id) }),
  ]
  return kinds[id % kinds.length]()
}

/** What the picture of the post `varied(id)` is numbered, if it has one. */
const pictureOf = (id: number) => (id % 4 === 3 ? [] : [String(id % 4 === 2 ? id + 5000 : id)])
// As many posts as have theirs loaded ahead (`useStatusStreaming`).
const IN_VIEW = 9

// A picture of one colour, of its own size, so that it takes as long to draw as
// a photo does.
function png(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const size = Buffer.alloc(4)
    size.writeUInt32BE(data.length)
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 2, 0, 0, 0], 8)
  const line = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x80)])
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => line)))
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}
const files = { avatar: png(96, 96), small: png(480, 320), large: png(1200, 800), card: png(1200, 630) }

type Stream = 'user' | 'public:local' | 'hashtag'

async function serve(page: Page, posts: Post[], { path = '/', stream = 'user' as Stream, wait = 0 } = {}) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '9', acct: 'me' } }]))
    localStorage.setItem('eunha:active-account', '9')
  })
  await page.route('**/api/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
    ...account('9', 'me'), source: { privacy: 'public' },
  } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    title: 'Example', domain: 'example.invalid', registrations: { enabled: false },
    configuration: { timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
  } }))
  await page.route('**/api/v1/timelines/**', (r) => {
    const max = new URL(r.request().url()).searchParams.get('max_id')
    return r.fulfill({ json: posts.filter((p) => !max || Number(p.id) < Number(max)).slice(0, 20) })
  })
  const pictures = new Set<string>()
  page.on('requestfinished', (request) => {
    const it = /\/media\/(?:small|large|card)-(\d+)\.png$/.exec(request.url())
    if (it) pictures.add(it[1])
  })
  await page.route('**/media/**', async (r) => {
    const kind = /\/media\/(\w+)-/.exec(r.request().url())![1] as keyof typeof files
    if (wait && kind !== 'avatar') await new Promise((resolve) => setTimeout(resolve, wait))
    // Kept, as servers have it, so what was loaded ahead is not asked for again.
    return r.fulfill({ contentType: 'image/png', body: files[kind], headers: { 'cache-control': 'max-age=3600' } })
  })
  const streams = await streaming(page)
  await page.goto(path)
  await expect(page.locator('[data-post]').first()).toBeVisible()
  await streams.ready(stream)
  return {
    /** Waits until the pictures of the newest of `count` posts, up to `newest`,
     *  are there. They load while the button is up, not all at once, and posts
     *  asked for before then wait for theirs only a moment. */
    loaded: (newest: number, count: number) => {
      const ids = Array.from({ length: Math.min(count, IN_VIEW) }, (_, i) => newest - i).flatMap(pictureOf)
      return expect.poll(() => ids.filter((id) => !pictures.has(id)), { timeout: 15_000 }).toEqual([])
    },
    send: (event: string, payload: unknown) =>
      streams.send(stream, event, payload, stream === 'hashtag' ? ['hashtag', 'cats'] : [stream]),
    drop: streams.drop,
  }
}

const text = (page: Page, id: number) => page.getByText(`post ${id}.`, { exact: true })
// Whether the reader sees it: the bars at the top cover what has gone up under
// them.
const inSight = (page: Page, id: number) => text(page, id).last().evaluate((el) => {
  const { left, top, width, height } = el.getBoundingClientRect()
  const at = document.elementFromPoint(left + width / 2, top + height / 2)
  return !!at && el.contains(at)
})
// Posts go in a step at a time on an iPhone, and are all there to scroll to once
// the page has stopped going down with them.
const allIn = (page: Page) => page.evaluate(async () => {
  for (let still = 0, at = scrollY; still < 30; still = scrollY === at ? still + 1 : 0, at = scrollY) {
    await new Promise(requestAnimationFrame)
  }
})
const button = (page: Page) => page.getByRole('button', { name: /^Show .*new posts?$/ })
// Further down than the first page goes, once the next has come.
const goTo = (page: Page, top: number) => expect.poll(() => page.evaluate((top) => {
  scrollTo({ top, behavior: 'instant' })
  return scrollY
}, top)).toBe(top)

// Where the button is once it has come down, as a finger finds it: a locator's
// own tap scrolls the page while the header still covers it.
async function place(page: Page) {
  await expect.poll(() => button(page).evaluate((el) => el.getAnimations().length)).toBe(0)
  const box = (await button(page).boundingBox())!
  return [box.x + box.width / 2, box.y + box.height / 2] as const
}
const press = async (page: Page) => page.touchscreen.tap(...(await place(page)))

type Frame = {
  top: number
  // Whether the newest of the posts asked for is on the page.
  there: boolean
  // The posts on screen, by their words, and how far down it each is.
  posts: Record<string, number>
  // Those on screen that are not all there: faint, or without a picture. Not
  // the pictures in Chromium, where answering requests turns off the cache, so
  // each is asked for again as it is drawn.
  partly: string[]
}

// Writes down every frame from now on.
async function watch(page: Page, newest: number) {
  const pictures = test.info().project.name === 'webkit'
  await page.evaluate(({ newest, pictures }) => {
    const w = window as unknown as { frames: Frame[] }
    w.frames = []
    const name = (el: Element) => /post \d+\./.exec(el.textContent ?? '')?.[0] ?? ''
    const look = () => {
      const posts: Frame['posts'] = {}
      const partly: string[] = []
      let there = false
      for (const el of document.querySelectorAll('[data-post]')) {
        // One of the timeline beside this one.
        if (el.closest('[inert]')) continue
        const said = name(el)
        if (said === `post ${newest}.`) there = true
        const { top, bottom } = el.getBoundingClientRect()
        if (bottom <= 0 || top >= innerHeight) continue
        posts[said] = Math.round(top)
        for (let at: Element | null = el; at && at !== document.body; at = at.parentElement) {
          if (Number(getComputedStyle(at).opacity) < 1) partly.push(`${said} faint`)
        }
        if (!pictures) continue
        for (const img of el.querySelectorAll('img')) {
          const box = img.getBoundingClientRect()
          if (box.bottom <= 0 || box.top >= innerHeight) continue
          if (!img.complete || !img.naturalWidth || Number(getComputedStyle(img).opacity) < 1) partly.push(`${said} ${img.src}`)
        }
        if (el.querySelector('[data-slot="avatar-fallback"]') && el.querySelector('[data-slot="avatar-image"]') === null && Number(said.slice(5, -1)) > 120) partly.push(`${said} no avatar`)
      }
      w.frames.push({ top: Math.round(scrollY), there, posts, partly })
      requestAnimationFrame(look)
    }
    // Each frame as the one before left it.
    requestAnimationFrame(look)
  }, { newest, pictures })
  return async () => {
    // At rest at the top for a while.
    await expect.poll(() => page.evaluate(() => {
      const { frames } = window as unknown as { frames: Frame[] }
      if (frames.length > 30 && frames.slice(-30).every((frame) => frame.top <= 0 && frame.there)) return 'at rest'
      // What it was doing instead, for a failure to say.
      const { top, there } = frames.at(-1) ?? {}
      return `frame ${frames.length}, ${top} down, ${there ? 'with' : 'without'} the posts`
    }), { timeout: 15_000 }).toBe('at rest')
    return page.evaluate(() => (window as unknown as { frames: Frame[] }).frames)
  }
}

// The frame in which what was on screen is first not where it was, but for a
// pixel's rounding.
const firstMoved = (frames: Frame[]) => {
  const was = Object.entries(frames[0].posts)
  return frames.findIndex(({ posts }) => {
    const left = was.filter(([said]) => said in posts)
    return !left.length || left.some(([said, top]) => Math.abs(posts[said] - top) > 2)
  })
}

/** Nothing on screen moves before the posts are in, it is still once the page
 *  is at the top with them, and shows no post in part. */
function expectStill(frames: Frame[]) {
  const moved = firstMoved(frames)
  expect(moved < 0 || frames[moved].there, 'moved before the posts were there').toBe(true)
  const arrived = frames.findIndex((f) => f.there && f.top <= 0)
  const end = frames[arrived].posts
  expect(Object.keys(end).length).toBeGreaterThan(1)
  for (const frame of frames.slice(arrived)) expect(frame.posts, 'changed after it arrived').toEqual(end)
  expect(frames.filter((f) => f.partly.length).map((f) => f.partly)[0] ?? [], 'drawn in part').toEqual([])
}

for (const [far, top] of [['the top', 0], ['a little way down', 300], ['far down', 1500]] as const) {
  for (const count of [1, 4, 60]) {
    test(`${count} new from ${far} ${count > 1 ? 'are' : 'is'} there before the page is`, async ({ page }) => {
      const server = await serve(page, many(120, 60))
      await goTo(page, top)
      for (let id = 121; id <= 120 + count; id++) server.send('update', varied(id))
      await expect(button(page)).toHaveText(count === 1 ? /Show 1 new post$/ : new RegExp(`Show ${count} new posts$`))
      await server.loaded(120 + count, count)
      const frames = await watch(page, 120 + count)
      await press(page)
      const seen = await frames()
      expectStill(seen)
      // Up through the posts, not in one jump.
      expect(new Set(seen.filter((f) => f.there).map((f) => f.top)).size).toBeGreaterThan(2)
      await expect(button(page)).toHaveCount(0)
    })
  }
}

test('they are there at once for less motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const server = await serve(page, many(120, 60))
  await goTo(page, 1500)
  for (let id = 121; id <= 124; id++) server.send('update', varied(id))
  await expect(button(page)).toHaveText(/Show 4 new posts$/)
  await server.loaded(124, 4)
  const frames = await watch(page, 124)
  await press(page)
  const seen = await frames()
  expectStill(seen)
  expect(seen.slice(firstMoved(seen)).filter((f) => f.top > 0)).toEqual([])
})

test('pictures that are slow to come do not hold the posts up', async ({ page }) => {
  const server = await serve(page, many(120, 60), { wait: 2500 })
  await goTo(page, 600)
  for (let id = 121; id <= 124; id++) server.send('update', varied(id))
  await expect(button(page)).toHaveText(/Show 4 new posts$/)
  const frames = await watch(page, 124)
  await press(page)
  const seen = await frames()
  // Still in place before the page goes up to them, though not yet whole.
  expect(seen[firstMoved(seen)].there).toBe(true)
  await expect(text(page, 124)).toBeInViewport()
  await expect(button(page)).toHaveCount(0)
})

test('a reader who goes on reading is not taken away from it', async ({ page }) => {
  const server = await serve(page, many(120, 60), { wait: 2500 })
  await goTo(page, 300)
  server.send('update', post(121, { account: by(121), media_attachments: [picture(121)] }))
  await expect(button(page)).toHaveText(/Show 1 new post$/)
  // Together, as the posts wait only a moment for their pictures.
  await button(page).evaluate((el) => {
    (el as HTMLElement).click()
    scrollTo({ top: 900, behavior: 'instant' })
  })
  await expect(button(page)).not.toHaveAttribute('aria-busy')
  expect(await page.evaluate(() => scrollY)).toBe(900)
  await expect(text(page, 121)).toHaveCount(0)
  await expect(button(page)).toHaveText(/Show 1 new post$/)
  // Asked for again, it is there.
  await press(page)
  await expect(text(page, 121)).toBeInViewport()
})

test('tapping twice neither stops the page on its way nor opens a post', async ({ page }) => {
  const server = await serve(page, many(120, 60))
  await goTo(page, 1500)
  for (let id = 121; id <= 124; id++) server.send('update', varied(id))
  await expect(button(page)).toHaveText(/Show 4 new posts$/)
  await server.loaded(124, 4)
  const frames = await watch(page, 124)
  const at = await place(page)
  await page.touchscreen.tap(...at)
  await page.touchscreen.tap(...at)
  expectStill(await frames())
  await expect(page).toHaveURL(/\/$/)
})

test('posts that come on the way up are there to scroll up to', async ({ page }) => {
  const server = await serve(page, many(120, 60))
  await goTo(page, 1500)
  for (let id = 121; id <= 124; id++) server.send('update', varied(id))
  await expect(button(page)).toHaveText(/Show 4 new posts$/)
  await server.loaded(124, 4)
  await press(page)
  server.send('update', post(125))
  await expect(button(page)).toHaveText(/Show 1 new post$/)
  await expect(text(page, 125)).toHaveCount(1)
  expect(await inSight(page, 125)).toBe(false)
  await expect(text(page, 124)).toBeInViewport()
  await allIn(page)
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }))
  await expect(text(page, 125)).toBeInViewport()
  await expect(button(page)).toHaveCount(0)
})

test('a timeline loaded anew is there before the page is', async ({ page }) => {
  const posts = many(120, 60)
  const server = await serve(page, posts)
  await goTo(page, 1000)
  posts.unshift(...Array.from({ length: 280 }, (_, i) => varied(400 - i)))
  await server.drop()
  await expect(button(page)).toHaveText(/Show new posts$/, { timeout: 20_000 })
  const frames = await watch(page, 400)
  await press(page)
  expectStill(await frames())
  await expect(text(page, 120)).toHaveCount(0)
})

for (const [name, path, stream] of [['home', '/', 'user'], ['the local timeline', '/local', 'public:local'], ['a hashtag', '/tags/cats', 'hashtag']] as const) {
  for (const [far, top] of [['the top', 0], ['far down', 1500]] as const) {
    test(`posts go in above ${far} of ${name} with nothing moving, to scroll up to`, async ({ page }) => {
      const server = await serve(page, many(120, 60), { path, stream })
      await goTo(page, top)
      const frames = await watch(page, 124)
      for (let id = 121; id <= 124; id++) server.send('update', varied(id))
      await expect(button(page)).toHaveText(/Show 4 new posts$/)
      await expect(text(page, 124)).toHaveCount(1, { timeout: 10_000 })
      await allIn(page)
      // Up by hand, as far as the page is concerned: nothing it does itself.
      const still = await page.evaluate(async () => {
        const { length } = (window as unknown as { frames: unknown[] }).frames
        while (scrollY > 0) {
          scrollBy({ top: -90, behavior: 'instant' })
          await new Promise(requestAnimationFrame)
        }
        return length
      })
      const seen = await frames()
      const moved = firstMoved(seen)
      expect(moved, 'moved as they went in').toBeGreaterThanOrEqual(still - 1)
      expectStill(seen)
      await expect(button(page)).toHaveCount(0)
    })
  }
}

// Touches are sent through Chromium's DevTools.
test('nothing goes in under a finger', { tag: '@chromium' }, async ({ page }) => {
  const server = await serve(page, many(120, 60))
  await goTo(page, 1500)
  const cdp = await page.context().newCDPSession(page)
  const finger = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 200, y }] })
  await finger('touchStart', 250)
  for (let y = 270; y <= 450; y += 20) await finger('touchMove', y)
  server.send('update', post(121))
  await expect(button(page)).toHaveText(/Show 1 new post$/)
  await page.waitForTimeout(600)
  await expect(text(page, 121)).toHaveCount(0)
  await finger('touchEnd')
  await expect(text(page, 121)).toHaveCount(1)
  expect(await inSight(page, 121)).toBe(false)
})

for (const [name, path, stream] of [['the local timeline', '/local', 'public:local'], ['a hashtag', '/tags/cats', 'hashtag']] as const) {
  test(`${name} does the same`, async ({ page }) => {
    const server = await serve(page, many(120, 60), { path, stream })
    await goTo(page, 1000)
    for (let id = 121; id <= 124; id++) server.send('update', varied(id))
    await expect(button(page)).toHaveText(/Show 4 new posts$/)
    await server.loaded(124, 4)
    const frames = await watch(page, 124)
    await press(page)
    expectStill(await frames())
  })
}
