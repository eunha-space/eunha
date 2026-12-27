import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'

// What comes in while a timeline is open: posts that arrive while the reader
// is further down wait behind a button, and posts sent while the connection
// was down are fetched once it is back.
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
  let sockets: WebSocketRoute[] = []
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '9', acct: 'me' } }]))
    localStorage.setItem('eunha:active-account', '9')
  })
  await page.route('**/api/v1/timelines/home**', (r) => {
    const max = new URL(r.request().url()).searchParams.get('max_id')
    return r.fulfill({ json: posts.filter((p) => !max || Number(p.id) < Number(max)).slice(0, 20) })
  })
  await page.routeWebSocket(/\/api\/v1\/streaming/, (ws) => {
    ws.onMessage((message) => {
      const data = JSON.parse(String(message))
      if (data.type === 'subscribe' && data.stream === 'user') sockets.push(ws)
    })
  })
  await page.goto('/')
  await expect(page.locator('[data-post]').first()).toBeVisible()
  await expect.poll(() => sockets.length).toBeGreaterThan(0)
  return {
    connected: () => sockets.length,
    send: (event: string, payload: unknown) => {
      for (const ws of sockets) {
        ws.send(JSON.stringify({ stream: ['user'], event, payload: typeof payload === 'string' ? payload : JSON.stringify(payload) }))
      }
    },
    drop: async () => {
      const old = sockets
      sockets = []
      for (const ws of old) await ws.close({ code: 1001 })
    },
  }
}
const many = (from: number, count: number) => Array.from({ length: count }, (_, i) => post(from - i))
const text = (page: Page, id: number) => page.getByText(`post ${id}.`, { exact: true })
const button = (page: Page) => page.getByRole('button', { name: /^Show .*new posts?$/ })
async function scrollDown(page: Page) {
  await page.mouse.move(600, 400)
  await page.mouse.wheel(0, 900)
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(400)
}

test('a post arriving at the top is drawn at once', async ({ page }) => {
  const server = await serve(page, many(120, 20))
  server.send('update', post(121))
  await expect(text(page, 121)).toBeVisible()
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
  await expect(text(page, 123)).toHaveCount(0)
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
  const local = page.getByRole('navigation', { name: 'Timelines' }).getByRole('link', { name: 'This server' })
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
  const stops = await watchScroll(page)
  await button(page).click()
  await expect(text(page, 121)).toBeInViewport()
  expect((await stops()).filter((y) => y > 0)).toEqual([])
})

test('scrolling back to the top shows the posts that waited', async ({ page }) => {
  const server = await serve(page, many(120, 20))
  await scrollDown(page)
  server.send('update', post(121))
  await expect(button(page)).toBeVisible()
  await page.mouse.wheel(0, -3000)
  await expect(text(page, 121)).toBeVisible()
  await expect(button(page)).toHaveCount(0)
})

test('posts sent while the connection was down are fetched', async ({ page }) => {
  const posts = many(120, 20)
  const server = await serve(page, posts)
  posts.unshift(...many(145, 25))
  await server.drop()
  await expect.poll(server.connected, { timeout: 15_000 }).toBeGreaterThan(0)
  await expect(text(page, 145)).toBeVisible({ timeout: 10_000 })
  // All of them, over two pages, with nothing left out or drawn twice.
  await expect(text(page, 121)).toHaveCount(1)
  await expect(text(page, 125)).toHaveCount(1)
  await expect(text(page, 120)).toHaveCount(1)
  // And the new connection carries on.
  server.send('update', post(146))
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

test('a reply arriving is drawn once the posts above it are here', async ({ page }) => {
  const above = await replyAbove(page)
  const server = await serve(page, many(120, 20))
  server.send('update', above.reply)
  await expect.poll(above.asked).toBe(1)
  // Posts with nothing to wait for do not wait for it.
  server.send('update', post(122))
  await expect(text(page, 122)).toBeVisible()
  await expect(text(page, 121)).toHaveCount(0)
  above.answer()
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
  await expect(text(page, 122)).toBeVisible()
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/statuses')
  above.answer()
  await answered
  server.send('update', post(123))
  await expect(text(page, 123)).toBeVisible()
  await expect(text(page, 121)).toHaveCount(0)
})

test('a reply keeps the posts above it when it is edited', async ({ page }) => {
  const above = await replyAbove(page)
  above.answer()
  const server = await serve(page, many(120, 20))
  server.send('update', above.reply)
  await expect(text(page, 50)).toBeVisible()
  server.send('status.update', { ...above.reply, content: '<p>edited.</p>' })
  await expect(page.getByText('edited.', { exact: true })).toBeVisible()
  await expect(text(page, 50)).toBeVisible()
  expect(above.asked()).toBe(1)
})
