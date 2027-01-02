import { expect, test, type Page } from '@playwright/test'

import { streaming } from './streaming.ts'

// What comes in while a timeline is open: posts that arrive go in above what is
// on screen, wherever the reader is, for them to scroll up to or to be taken to
// by a button, and posts sent while the connection was down are fetched once it
// is back.
const account = (id: string, name: string) => ({
  id, username: name, acct: name, display_name: name, note: '',
  url: `https://example.invalid/@${name}`, uri: `https://example.invalid/users/${name}`,
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
})
const post = (id: number, by = account('2', 'bob')) => ({
  id: String(id), account: by, content: `<p>post ${id}.</p>`, created_at: '2026-01-01T00:00:00Z',
  in_reply_to_id: null, in_reply_to_account_id: null,
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: `https://example.invalid/${id}`, url: `https://example.invalid/@bob/${id}`,
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
  media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
})
type Post = ReturnType<typeof post>

// A server holding `posts`, newest first, and its user stream.
async function serve(page: Page, posts: Post[]) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '9', acct: 'me' } }]))
    localStorage.setItem('eunha:active-account', '9')
  })
  await page.route('**/api/v1/timelines/home**', (r) => {
    const max = new URL(r.request().url()).searchParams.get('max_id')
    return r.fulfill({ json: posts.filter((p) => !max || Number(p.id) < Number(max)).slice(0, 20) })
  })
  const streams = await streaming(page)
  await page.goto('/')
  if (posts.length) await expect(page.locator('[data-post]').first()).toBeVisible()
  await streams.ready('user')
  return {
    ready: () => streams.ready('user'),
    send: (event: string, payload: unknown) => streams.send('user', event, payload),
    drop: streams.drop,
  }
}
const many = (from: number, count: number) => Array.from({ length: count }, (_, i) => post(from - i))
const text = (page: Page, id: number) => page.getByText(`post ${id}.`, { exact: true })
// Whether the reader sees it: the bars at the top cover what has gone up under
// them.
const inSight = (page: Page, id: number) => text(page, id).last().evaluate((el) => {
  const { left, top, width, height } = el.getBoundingClientRect()
  const at = document.elementFromPoint(left + width / 2, top + height / 2)
  return !!at && el.contains(at)
})
const button = (page: Page) => page.getByRole('button', { name: /^Show .*new posts?$/ })
async function scrollDown(page: Page) {
  await page.mouse.move(600, 400)
  await page.mouse.wheel(0, 900)
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(400)
}

test('posts arriving at the top go in above it, behind a button', async ({ page }) => {
  const server = await serve(page, many(120, 20))
  server.send('update', post(121))
  await expect(button(page)).toHaveText(/Show 1 new post$/)
  await expect(button(page)).toBeInViewport({ ratio: 1 })
  await expect(text(page, 121)).toHaveCount(1)
  expect(await inSight(page, 121)).toBe(false)
  await expect(text(page, 120)).toBeInViewport()
  await button(page).click()
  await expect(text(page, 121)).toBeInViewport()
  await expect(button(page)).toHaveCount(0)
})

test('a post arriving on an empty timeline is drawn at once', async ({ page }) => {
  const server = await serve(page, [])
  server.send('update', post(121))
  await expect(text(page, 121)).toBeVisible()
  await expect(button(page)).toHaveCount(0)
})

test('loading the timeline anew leaves nothing behind the button', async ({ page }) => {
  const posts = many(120, 20)
  const server = await serve(page, posts)
  // More than the first page holds.
  for (const p of many(145, 25).reverse()) {
    posts.unshift(p)
    server.send('update', p)
  }
  await expect(button(page)).toHaveText(/Show 25 new posts$/)
  await page.keyboard.press('.')
  await expect(text(page, 145)).toBeVisible()
  await expect(button(page)).toHaveCount(0)
})

test('posts arriving further down wait behind a button', async ({ page }) => {
  const server = await serve(page, many(120, 20))
  await scrollDown(page)
  const seen = text(page, 112)
  const before = (await seen.boundingBox())!.y
  server.send('update', post(121))
  await expect(button(page)).toHaveText(/Show 1 new post$/)
  // Comes down from above the window.
  await expect(button(page)).toHaveCSS('animation-name', 'motion-drop-in')
  await expect(button(page)).toBeInViewport({ ratio: 1 })
  server.send('update', post(122, account('3', 'carol')))
  server.send('update', post(123))
  await expect(button(page)).toHaveText(/Show 3 new posts$/)
  await expect(button(page).locator('[data-slot="avatar"]')).toHaveCount(2)
  await expect(text(page, 123)).toHaveCount(1)
  expect(await inSight(page, 123)).toBe(false)
  expect((await seen.boundingBox())!.y).toBe(before)
  // One taken back before it was seen is not counted.
  server.send('delete', '122')
  await expect(button(page)).toHaveText(/Show 2 new posts$/)

  await button(page).click()
  await expect(text(page, 123)).toBeInViewport()
  await expect(text(page, 121)).toBeVisible()
  await expect(text(page, 122)).toHaveCount(0)
  await expect(button(page)).toHaveCount(0)
})

test("the timelines' tabs stay in sight further down, and the button clear of them", async ({ page }) => {
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    title: 'Example', domain: 'example.invalid', registrations: { enabled: false },
    configuration: { timelines_access: { live_feeds: { local: 'public', remote: 'public' } } },
  } }))
  await page.route('**/api/v1/timelines/public**', (r) => r.fulfill({ json: many(220, 20) }))
  const server = await serve(page, many(120, 20))
  await scrollDown(page)
  const local = page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name: 'localhost' })
  await expect(local).toBeInViewport({ ratio: 1 })
  server.send('update', post(121))
  // Clicks fail where something else covers what is clicked.
  await button(page).click({ trial: true })
  await local.click()
  await expect(text(page, 220)).toBeInViewport()
})

// Every place the window stops on its way, from now on.
async function watchScroll(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { stops: number[] }
    w.stops = []
    addEventListener('scroll', () => w.stops.push(Math.round(scrollY)), { passive: true })
  })
  return () => page.evaluate(() => (window as unknown as { stops: number[] }).stops)
}

test('the button glides back up to the top, quickly, as X does', async ({ page }) => {
  const server = await serve(page, many(120, 20))
  await scrollDown(page)
  server.send('update', post(121))
  await expect(button(page)).toBeVisible()
  const stops = await watchScroll(page)
  await button(page).click()
  await expect(text(page, 121)).toBeInViewport()
  await expect.poll(async () => (await stops()).at(-1)).toBe(0)
  // Through the posts between, not in one jump.
  expect((await stops()).filter((y) => y > 0).length).toBeGreaterThan(2)
})

test('the button jumps straight to the top for less motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const server = await serve(page, many(120, 20))
  await scrollDown(page)
  server.send('update', post(121))
  await expect(button(page)).toBeVisible()
  await expect(text(page, 121)).toHaveCount(1)
  const stops = await watchScroll(page)
  await button(page).click()
  await expect(text(page, 121)).toBeInViewport()
  expect((await stops()).filter((y) => y > 0)).toEqual([])
})

test('scrolling up runs into the posts that came', async ({ page }) => {
  const server = await serve(page, many(120, 20))
  await scrollDown(page)
  server.send('update', post(121))
  server.send('update', post(122))
  await expect(button(page)).toHaveText(/Show 2 new posts$/)
  await expect(text(page, 122)).toHaveCount(1)
  await page.mouse.wheel(0, -200)
  await expect(button(page)).toHaveText(/Show 2 new posts$/)
  await page.mouse.wheel(0, -3000)
  await expect(text(page, 122)).toBeInViewport()
  await expect(text(page, 121)).toHaveCount(1)
  await expect(button(page)).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0)
  // One that comes once the reader is there leaves them where they are, with
  // it to scroll up to.
  server.send('update', post(123))
  await expect(button(page)).toHaveText(/Show 1 new post$/)
  await expect(text(page, 123)).toHaveCount(1)
  expect(await inSight(page, 123)).toBe(false)
  await expect(text(page, 122)).toBeInViewport()
  await page.mouse.wheel(0, -3000)
  await expect(text(page, 123)).toBeInViewport()
  await expect(button(page)).toHaveCount(0)
})

test('the button counts fewer as the reader scrolls up past them', async ({ page }) => {
  const server = await serve(page, many(120, 20))
  for (let id = 121; id <= 150; id++) server.send('update', post(id))
  await expect(button(page)).toHaveText(/Show 30 new posts$/)
  await expect(text(page, 150)).toHaveCount(1, { timeout: 15_000 })
  await page.mouse.move(600, 400)
  await page.mouse.wheel(0, -900)
  await expect(button(page)).toHaveText(/Show (1\d|2\d) new posts$/)
  // The newest first, whole and in order, once at the top.
  await page.mouse.wheel(0, -9000)
  await expect(button(page)).toHaveCount(0)
  expect(await page.locator('[data-post]').evaluateAll((all) => all.slice(0, 32).map((el) => Number(/post (\d+)\./.exec(el.textContent!)![1]))))
    .toEqual(Array.from({ length: 32 }, (_, i) => 150 - i))
})

test('no more go in than the reader is near, however many come', async ({ page }) => {
  const server = await serve(page, many(120, 20))
  for (let id = 121; id <= 200; id++) server.send('update', post(id))
  await expect(button(page)).toHaveText(/Show 80 new posts$/)
  await expect(text(page, 160)).toHaveCount(1, { timeout: 15_000 })
  await page.waitForTimeout(500)
  await expect(text(page, 190)).toHaveCount(0)
  await expect(text(page, 120)).toBeInViewport()
  // The rest are there as they get to those.
  await page.mouse.move(600, 400)
  for (let i = 0; i < 12 && (await button(page).count()); i++) {
    await page.mouse.wheel(0, -9000)
    await page.waitForTimeout(1500)
  }
  await expect(text(page, 200)).toBeInViewport()
  await expect(button(page)).toHaveCount(0)
})

test('what the reader is looking at stays as a reply to it comes', async ({ page }) => {
  const server = await serve(page, many(120, 20))
  const reply = { ...post(121), in_reply_to_id: '120', in_reply_to_account_id: '2' }
  await page.route((url) => url.pathname === '/api/v1/statuses', (r) =>
    r.fulfill({ json: [{ ...reply, above: { posts: [post(120)], skipped: [] } }] }))
  const seen = text(page, 120).last()
  const before = (await seen.boundingBox())!.y
  server.send('update', reply)
  await expect(text(page, 121)).toHaveCount(1)
  // Once, with the reply under it, which is seen and so not waiting.
  await expect(text(page, 120)).toHaveCount(1)
  await expect(seen).toBeInViewport()
  await expect(text(page, 121)).toBeInViewport()
  expect(Math.abs((await seen.boundingBox())!.y - before)).toBeLessThan(2)
  await expect(button(page)).toHaveCount(0)
})

test('a conversation further down stays while it is read, and is listed once after', async ({ page }) => {
  const server = await serve(page, many(120, 20))
  await scrollDown(page)
  const at = await page.evaluate(() => {
    const bar = Math.max(...[...document.querySelectorAll('.timeline-tabs, .page-header-sticky, .mobile-header')].map((el) => el.getBoundingClientRect().bottom), 0)
    return [...document.querySelectorAll('[data-row]')].find((row) => row.getBoundingClientRect().bottom > bar)!.getAttribute('data-row')
  })
  const read = Number(at)
  const reply = { ...post(121), in_reply_to_id: at, in_reply_to_account_id: '2' }
  await page.route((url) => url.pathname === '/api/v1/statuses', (r) =>
    r.fulfill({ json: [{ ...reply, above: { posts: [post(read)], skipped: [] } }] }))
  server.send('update', reply)
  await expect(text(page, 121)).toHaveCount(1)
  await expect(text(page, read)).toHaveCount(2)
  await button(page).click()
  await expect(text(page, 121)).toBeInViewport()
  await expect(text(page, read)).toHaveCount(1)
})

test('posts wait under a page’s title until asked for', async ({ page }) => {
  await page.route('**/api/v1/timelines/tag/**', (r) => r.fulfill({ json: many(120, 20) }))
  await serve(page, many(120, 20))
  const streams = await streaming(page)
  await page.goto('/tags/cats')
  await expect(text(page, 120)).toBeVisible()
  await streams.ready('hashtag')
  const title = page.getByRole('heading', { name: '#cats' })
  streams.send('hashtag', 'update', post(121), ['hashtag', 'cats'])
  await expect(button(page)).toHaveText(/Show 1 new post$/)
  await page.waitForTimeout(500)
  await expect(title).toBeInViewport()
  await expect(text(page, 121)).toHaveCount(0)
  // Scrolling up at the top is asking.
  const box = (await text(page, 119).boundingBox())!
  await page.mouse.move(box.x + 5, box.y + 5)
  await page.mouse.wheel(0, -100)
  await expect(text(page, 121)).toBeInViewport()
  await expect(title).toBeInViewport()
  await expect(button(page)).toHaveCount(0)
})

test('scrolling back to the top after a long time away loads the timeline anew', async ({ page }) => {
  const posts = many(120, 20)
  const server = await serve(page, posts)
  await scrollDown(page)
  posts.unshift(...many(400, 280))
  await server.drop()
  await expect(button(page)).toHaveText(/Show new posts$/, { timeout: 20_000 })
  await page.mouse.wheel(0, -3000)
  await expect(text(page, 400)).toBeInViewport()
  await expect(text(page, 120)).toHaveCount(0)
  await expect(button(page)).toHaveCount(0)
})

test('posts sent while the connection was down are fetched', async ({ page }) => {
  const posts = many(120, 20)
  const server = await serve(page, posts)
  posts.unshift(...many(145, 25))
  await server.drop()
  await server.ready()
  await expect(button(page)).toHaveText(/Show 25 new posts$/, { timeout: 10_000 })
  await button(page).click()
  await expect(text(page, 145)).toBeVisible()
  // All of them, over two pages, with nothing left out or drawn twice.
  await expect(text(page, 121)).toHaveCount(1)
  await expect(text(page, 125)).toHaveCount(1)
  await expect(text(page, 120)).toHaveCount(1)
  await expect(button(page)).toHaveCount(0)
  // And the new connection carries on.
  server.send('update', post(146))
  await button(page).click()
  await expect(text(page, 146)).toBeVisible()
})

test('after a long time away the timeline is loaded anew', async ({ page }) => {
  const posts = many(120, 20)
  const server = await serve(page, posts)
  await scrollDown(page)
  posts.unshift(...many(400, 280))
  await server.drop()
  await expect(button(page)).toHaveText(/Show new posts$/, { timeout: 20_000 })
  await button(page).click()
  await expect(text(page, 400)).toBeVisible()
  await expect(text(page, 120)).toHaveCount(0)
})

test('a timeline gone back to fetches what came meanwhile', async ({ page }) => {
  const posts = many(120, 20)
  await serve(page, posts)
  await scrollDown(page)
  await page.locator('aside').getByRole('link', { name: 'Saved' }).click()
  // Home is drawn until Saved has loaded; its stream ends when it goes.
  await expect(page.locator('[data-post]')).toHaveCount(0)
  posts.unshift(post(121))
  await page.goBack()
  await expect(button(page)).toHaveText(/Show 1 new post$/, { timeout: 10_000 })
})

test('posts not got to are still counted on a timeline gone back to', async ({ page }) => {
  const posts = many(120, 20)
  const server = await serve(page, posts)
  await scrollDown(page)
  posts.unshift(post(122), post(121))
  server.send('update', post(121))
  server.send('update', post(122))
  await expect(button(page)).toHaveText(/Show 2 new posts$/)
  await expect(text(page, 122)).toHaveCount(1)
  await page.locator('aside').getByRole('link', { name: 'Saved' }).click()
  await expect(page.locator('[data-post]')).toHaveCount(0)
  await page.goBack()
  await expect(button(page)).toHaveText(/Show 2 new posts$/)
  await page.mouse.move(600, 400)
  await page.mouse.wheel(0, -3000)
  await expect(text(page, 122)).toBeInViewport()
  await expect(button(page)).toHaveCount(0)
})

// The reader's own post, made in the composer, which the server answers with
// `status`. The stream says nothing of it unless the test does.
async function write(page: Page, status: Post) {
  await page.route((url) => url.pathname === '/api/v1/statuses', (r) => r.fulfill({ json: status }))
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByPlaceholder('What would you like to say?').fill('mine')
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  await expect(page.locator('.compose-panel')).toHaveCount(0)
}
const mine = account('9', 'me')

test('one’s own post is drawn without waiting for the stream', async ({ page }) => {
  const server = await serve(page, many(120, 20))
  await write(page, post(121, mine))
  await expect(page.locator('[data-post]').first()).toContainText('post 121.')
  // The stream then has nothing to add.
  server.send('update', post(121, mine))
  server.send('update', post(122))
  await expect(button(page)).toHaveText(/Show 1 new post$/)
  await button(page).click()
  await expect(text(page, 122)).toBeVisible()
  await expect(text(page, 121)).toHaveCount(1)
  // Deleted elsewhere, it is not put back.
  server.send('delete', '121')
  await expect(text(page, 121)).toHaveCount(0)
})

test('one’s own post goes in further up without a button or moving the page', async ({ page }) => {
  await serve(page, many(120, 20))
  await scrollDown(page)
  const inView = page.locator('[data-post]').filter({ hasText: 'post 112.' })
  await expect(inView).toBeInViewport()
  await write(page, post(121, mine))
  await expect(text(page, 121)).toHaveCount(1)
  await expect(button(page)).toHaveCount(0)
  await expect(inView).toBeInViewport()
})

test('one’s own post is seen under posts not got to', async ({ page }) => {
  const server = await serve(page, many(120, 20))
  server.send('update', post(121))
  await expect(text(page, 121)).toHaveCount(1)
  await write(page, post(122, mine))
  await expect(text(page, 122)).toBeInViewport()
  expect(await inSight(page, 121)).toBe(false)
  await expect(button(page)).toHaveText(/Show 1 new post$/)
})

test('one’s own post is on a timeline loaded before the server had it there', async ({ page }) => {
  await serve(page, many(120, 20))
  await page.locator('aside').getByRole('link', { name: 'Saved' }).click()
  await expect(page.locator('[data-post]')).toHaveCount(0)
  await write(page, post(121, mine))
  await page.locator('aside').getByRole('link', { name: 'Home' }).click()
  await expect(page.locator('[data-post]').first()).toContainText('post 121.')
})

// The server's answer to what is above post 121, which replies to post 50,
// let go by `answer`.
async function replyAbove(page: Page) {
  const reply = { ...post(121), in_reply_to_id: '50', in_reply_to_account_id: '3' }
  let answer = () => {}
  const gate = new Promise<void>((resolve) => { answer = resolve })
  let asked = 0
  await page.route((url) => url.pathname === '/api/v1/statuses', async (r) => {
    expect(new URL(r.request().url()).searchParams.get('with_above')).toBe('true')
    asked += 1
    await gate
    return r.fulfill({ json: [{ ...reply, above: { posts: [post(50, account('3', 'carol'))], skipped: [] } }] })
  })
  return { reply, answer: () => answer(), asked: () => asked }
}

test('a reply arriving is offered once the posts above it are here', async ({ page }) => {
  const above = await replyAbove(page)
  const server = await serve(page, many(120, 20))
  server.send('update', above.reply)
  await expect.poll(above.asked).toBe(1)
  // Posts with nothing to wait for do not wait for it.
  server.send('update', post(122))
  await button(page).click()
  await expect(text(page, 122)).toBeVisible()
  await expect(text(page, 121)).toHaveCount(0)
  await expect(button(page)).toHaveCount(0)
  above.answer()
  await button(page).click()
  await expect(page.locator('[data-post]').first()).toContainText('post 50.')
  await expect(page.locator('[data-post]').nth(1)).toContainText('post 121.')
})

test('a reply deleted while it waits is not drawn', async ({ page }) => {
  const above = await replyAbove(page)
  const server = await serve(page, many(120, 20))
  server.send('update', above.reply)
  await expect.poll(above.asked).toBe(1)
  server.send('delete', '121')
  server.send('update', post(122))
  await expect(button(page)).toHaveText(/Show 1 new post$/)
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/statuses')
  above.answer()
  await answered
  server.send('update', post(123))
  await expect(button(page)).toHaveText(/Show 2 new posts$/)
  await button(page).click()
  await expect(text(page, 123)).toBeVisible()
  await expect(text(page, 121)).toHaveCount(0)
})

test('a reply keeps the posts above it when it is edited', async ({ page }) => {
  const above = await replyAbove(page)
  above.answer()
  const server = await serve(page, many(120, 20))
  server.send('update', above.reply)
  await button(page).click()
  await expect(text(page, 50)).toBeVisible()
  server.send('status.update', { ...above.reply, content: '<p>edited.</p>' })
  await expect(page.getByText('edited.', { exact: true })).toBeVisible()
  await expect(text(page, 50)).toBeVisible()
  expect(above.asked()).toBe(1)
})

// Holds every picture under /media/ back until `answer`, and says which were
// asked for.
async function pictures(page: Page) {
  let answer = () => {}
  const gate = new Promise<void>((resolve) => { answer = resolve })
  const asked: string[] = []
  await page.route('**/media/**', async (r) => {
    const { pathname } = new URL(r.request().url())
    asked.push(pathname)
    if (pathname.includes('missing')) return r.fulfill({ status: 404 })
    await gate
    return r.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#287da8" /></svg>',
    })
  })
  return { answer: () => answer(), asked }
}
const pictured = (id: number, name = 'dave') => ({
  ...post(id, { ...account('4', name), avatar: `/media/${name}.png`, avatar_static: `/media/${name}.png` }),
  content: `<p>post ${id}.</p><p>:blob:</p>`,
  emojis: [{ shortcode: 'blob', url: '/media/blob.png', static_url: '/media/blob.png', visible_in_picker: true }],
})

test('a post asked for is drawn with its avatar and emoji', async ({ page }) => {
  const { answer, asked } = await pictures(page)
  // The button waits for the avatar, so only the emoji is kept back.
  await page.route('**/media/dave.png', (r) => r.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" />',
  }))
  const server = await serve(page, many(120, 20))
  server.send('update', pictured(121))
  // The one after it has nothing to wait for but its turn.
  server.send('update', post(122))
  await expect(button(page)).toHaveText(/Show 2 new posts$/)
  // It loads before it is asked for, and does not go in without.
  await expect.poll(() => asked).toContain('/media/blob.png')
  await expect(text(page, 121)).toHaveCount(0)
  await expect(text(page, 122)).toHaveCount(0)
  // What is in the post the moment it is on the page.
  await page.evaluate(() => {
    const w = window as unknown as { whole?: boolean }
    new MutationObserver(() => {
      const card = [...document.querySelectorAll('[data-post]')].find((p) => p.textContent?.includes('post 121.'))
      if (card) w.whole ??= !!card.querySelector('[data-slot="avatar-image"]') && !!card.querySelector('.custom-emoji')
    }).observe(document.body, { childList: true, subtree: true })
  })
  const loaded = page.waitForResponse('**/media/blob.png')
  answer()
  await (await loaded).finished()
  await button(page).click()
  await expect(text(page, 121)).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { whole?: boolean }).whole)).toBe(true)
  await expect(page.locator('[data-post]').first()).toContainText('post 122.')
  await expect(page.locator('[data-post]').nth(1)).toContainText('post 121.')
})

test('a post asked for does not wait long for pictures that do not come', async ({ page }) => {
  const { asked } = await pictures(page)
  const server = await serve(page, many(120, 20))
  server.send('update', pictured(121, 'missing'))
  await button(page).click()
  await expect.poll(() => asked).toContain('/media/blob.png')
  // Its avatar is gone and its emoji never answers. Sooner than a picture is
  // given up on, which takes three seconds.
  await expect(text(page, 121)).toBeVisible({ timeout: 2000 })
})

test('a post’s hidden media is not fetched as it arrives', async ({ page }) => {
  const { answer, asked } = await pictures(page)
  answer()
  const server = await serve(page, many(120, 20))
  server.send('update', {
    ...pictured(121),
    sensitive: true,
    media_attachments: [{
      id: '1', type: 'image', url: '/media/secret.png', preview_url: '/media/secret-small.png', remote_url: null,
      description: null, blurhash: null, meta: {},
    }],
  })
  await button(page).click()
  await expect(text(page, 121)).toBeVisible()
  expect(asked.filter((path) => path.includes('secret'))).toEqual([])
})

test('posts held back load their pictures before they are asked for', async ({ page }) => {
  const { answer, asked } = await pictures(page)
  const server = await serve(page, many(120, 20))
  await scrollDown(page)
  server.send('update', { ...pictured(121), account: account('5', 'erin') })
  await expect(button(page)).toHaveText(/Show 1 new post$/)
  await expect.poll(() => asked).toContain('/media/blob.png')
  // The page stays where it is until they are asked for.
  await expect(text(page, 121)).toHaveCount(0)
  answer()
  await expect(text(page, 121)).toHaveCount(1)
  expect(await inSight(page, 121)).toBe(false)
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(400)
  await button(page).click()
  await expect(text(page, 121)).toBeInViewport()
  await expect(page.locator('[data-post]').first()).toContainText('post 121.')
})

test('the button comes with its avatars loaded', async ({ page }) => {
  const { answer, asked } = await pictures(page)
  const server = await serve(page, many(120, 20))
  await scrollDown(page)
  server.send('update', pictured(121))
  // Only what the button shows is fetched.
  await expect.poll(() => asked).toEqual(['/media/dave.png'])
  await page.waitForTimeout(200)
  await expect(button(page)).toHaveCount(0)
  await page.evaluate(() => {
    const w = window as unknown as { whole?: boolean }
    new MutationObserver(() => {
      const avatar = document.querySelector('.motion-drop-in [data-slot="avatar"]')
      if (avatar) w.whole ??= !!avatar.querySelector('[data-slot="avatar-image"]')
    }).observe(document.body, { childList: true, subtree: true })
  })
  answer()
  await expect(button(page)).toHaveText(/Show 1 new post$/)
  expect(await page.evaluate(() => (window as unknown as { whole?: boolean }).whole)).toBe(true)
})
