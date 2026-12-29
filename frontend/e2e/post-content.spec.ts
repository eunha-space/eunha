import { expect, test, type Page } from '@playwright/test'

// How much of a post's text is drawn before "Read more" (post-content.tsx):
// Mastodon's 35-line height cut, and a length cut past which the rest is not
// drawn at all, so a post of nearly the megabyte an inbox takes cannot hang a
// timeline. Every request is stubbed.
const account = {
  id: '2', username: 'bob', acct: 'bob@troll.example', display_name: 'Bob', note: '',
  url: 'https://troll.example/@bob', uri: 'https://troll.example/users/bob',
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', last_status_at: null, locked: false, bot: false, group: false,
}
const status = (id: string, content: string, changes: Record<string, unknown> = {}) => ({
  id, account, content, created_at: '2026-01-01T00:00:00Z', sensitive: false, spoiler_text: '',
  visibility: 'public', language: 'en', uri: `https://troll.example/users/bob/statuses/${id}`,
  url: `https://troll.example/@bob/${id}`, replies_count: 0, reblogs_count: 0, favourites_count: 0,
  edited_at: null, media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null,
  card: null, poll: null, ...changes,
})

// A hundred short lines: tall, but nowhere near the length cut.
const TALL = `<p>${Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('<br>')}</p>`
// About 900 kB of verses, under the inbox's megabyte, ending in a marker.
const HUGE = `<p>${'In the beginning was the Word. '.repeat(29_000)}THE END</p>`

async function signIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/markers', (r) => r.fulfill({ json: {} }))
  await page.route('**/api/v1/invites', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
}

const textLength = (page: Page) =>
  page.locator('.status-content').evaluate((el) => el.textContent?.length ?? 0)

test('a tall post in the home timeline is cut to 35 lines until it is read', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [status('10', TALL)] }))
  await page.goto('/')

  const readMore = page.getByRole('button', { name: 'Read more' })
  await expect(readMore).toBeVisible()
  await expect(readMore).toHaveAttribute('aria-expanded', 'false')
  // The lines all sit in one paragraph: the box shows 35 of its lines, and
  // the text under it runs on far past that.
  const box = page.locator('.post-content-cut')
  const line = await page.locator('.status-content').evaluate((el) => parseFloat(getComputedStyle(el).lineHeight))
  const cut = await box.evaluate((el) => ({ shown: el.getBoundingClientRect().height, whole: el.scrollHeight }))
  expect(cut.shown).toBeLessThanOrEqual(35 * line + 1)
  expect(cut.whole).toBeGreaterThan(90 * line)

  await readMore.click()
  await expect(box).toHaveCount(0)
  const opened = await page.locator('.status-content').evaluate((el) => el.getBoundingClientRect().height)
  expect(opened).toBeGreaterThan(90 * line)
  await page.getByRole('button', { name: 'Show less' }).click()
  await expect(page.getByRole('button', { name: 'Read more' })).toBeVisible()
})

test('a short post is not cut', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [status('10', '<p>Hello</p>')] }))
  await page.goto('/')
  await expect(page.getByText('Hello')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Read more' })).toHaveCount(0)
})

test('a huge post in notifications draws only its start, behind a content warning too', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications?**', (r) => r.fulfill({ json: [{
    id: '42', type: 'mention', created_at: '2026-01-01T00:00:00Z', account,
    status: status('11', HUGE, { spoiler_text: 'scripture' }),
  }] }))
  await page.goto('/notifications')

  await page.getByRole('button', { name: 'Show more' }).click()
  await expect(page.getByRole('button', { name: 'Read more' })).toBeVisible()
  expect(await textLength(page)).toBeLessThanOrEqual(5000)
  await expect(page.getByText('THE END')).toHaveCount(0)

  await page.getByRole('button', { name: 'Read more' }).click()
  await expect(page.getByText('THE END')).toHaveCount(1)
  expect(await textLength(page)).toBeGreaterThan(800_000)
})

test('the focused post of a thread is drawn whole', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v1/statuses/12', (r) => r.fulfill({ json: status('12', TALL) }))
  await page.route('**/api/v1/statuses/12/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.goto('/@bob@troll.example/12')
  await expect(page.getByText('line 100')).toBeAttached()
  await expect(page.getByRole('button', { name: 'Read more' })).toHaveCount(0)
})

test('a mention of someone on this server reads without its domain', async ({ page }) => {
  await signIn(page)
  const alice = { id: '1', username: 'alice', acct: 'alice', url: 'https://home.example/@alice' }
  const link = (text: string) => `<a href="https://home.example/@alice" class="u-url mention">${text}</a>`
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [
    status('14', `<p>${link('@alice@home.example')} and ${link('my page')}</p>`, { mentions: [alice] }),
  ] }))
  await page.goto('/')
  // Words that are no handle stay as they were written.
  await expect(page.locator('.status-content a.mention')).toHaveText(['@alice', 'my page'])
})

test('a mention shows who it is of, and its whole handle on hover', async ({ page }) => {
  await signIn(page)
  const pixel = 'https://other.example/picture.svg'
  await page.route(pixel, (r) => r.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="teal"/></svg>',
  }))
  const carol = {
    id: '3', username: 'carol', acct: 'carol@other.example', url: 'https://other.example/@carol',
    display_name: 'Carol <b>:cat:</b>', avatar_static: pixel,
    emojis: [{ shortcode: 'cat', url: pixel, static_url: pixel, visible_in_picker: true }],
  }
  const link = (text: string) => `<a href="${carol.url}" class="u-url mention">${text}</a>`
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [
    status('16', `<p>${link('@<span>carol</span>')} and ${link('her page')}</p>`, { mentions: [carol] }),
  ] }))
  await page.goto('/')

  const mentions = page.locator('.status-content a.mention')
  // A name is text, whatever is in it, but for its server's emoji.
  await expect(mentions).toHaveText(['@carol Carol <b></b>', 'her page'])
  await expect(mentions.first()).toHaveAttribute('title', 'Carol <b>:cat:</b>\n@carol@other.example')
  await expect(mentions.first()).toHaveAttribute('href', '/@carol@other.example')
  await expect(mentions.first().locator('.mention-avatar')).toBeVisible()
  await expect(mentions.first().getByAltText(':cat:')).toBeVisible()
  await expect(mentions.last().locator('img')).toHaveCount(0)
})

// A remote handle is never cut short: it takes more lines instead, and the
// time and the menu keep their places in the card.
for (const width of [320, 390, 1280]) {
  test(`a long remote handle is whole in a post's header at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await signIn(page)
    const acct = 'a_rather_long_username_for_anyone@social.a-very-long-subdomain.of-an-even-longer-domain.example'
    const long = { ...account, acct, username: acct.split('@')[0], display_name: 'Bob of the Very Long Display Name Indeed' }
    await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [status('15', '<p>hello</p>', { account: long })] }))
    await page.goto('/')

    const card = page.locator('[data-post]').first()
    const handle = card.getByText(`@${acct}`, { exact: true })
    await expect(handle).toBeVisible()
    const cut = await handle.evaluate((el) => {
      const lines = [...el.getClientRects()]
      for (let up = el.parentElement; up; up = up.parentElement) {
        const box = up.getBoundingClientRect()
        if (getComputedStyle(up).overflowX !== 'visible' && lines.some((line) => line.right > box.right + 1)) return true
      }
      return lines.some((line) => line.right > window.innerWidth)
    })
    expect(cut).toBe(false)
    await expect(card.locator('[data-post-time]')).toBeInViewport()
    await expect(card.getByRole('button', { name: 'More', exact: true })).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
}

test("a post's mentions and hashtags open here, not on the server it came from", async ({ page }) => {
  await signIn(page)
  const carol = { id: '3', username: 'carol', acct: 'carol@other.example', url: 'https://other.example/@carol' }
  const content =
    '<p><span class="h-card"><a href="https://other.example/@carol" class="u-url mention" target="_blank">@<span>carol</span></a></span> ' +
    'see <a href="https://troll.example/tags/Birds" class="mention hashtag" rel="tag" target="_blank">#<span>Birds</span></a> ' +
    'and <a href="https://example.com/x" target="_blank" rel="nofollow noopener">a link</a></p>'
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [
    status('13', content, { mentions: [carol], tags: [{ name: 'birds', url: 'https://troll.example/tags/birds' }] }),
  ] }))
  await page.route('**/api/v1/tags/**', (r) => r.fulfill({ json: { name: 'birds', url: '', history: [], following: false } }))
  await page.goto('/')

  const mention = page.locator('.status-content a.mention:not(.hashtag)')
  await expect(mention).toHaveAttribute('href', '/@carol@other.example')
  await expect(mention).not.toHaveAttribute('target')
  // It came as `@carol`, which hides which server that is (`remote-handles`).
  await expect(mention).toHaveText('@carol@other.example')
  await expect(page.locator('.status-content a.hashtag')).toHaveAttribute('href', '/tags/birds')
  // A link to anything else is left as it came.
  await expect(page.getByRole('link', { name: 'a link' })).toHaveAttribute('href', 'https://example.com/x')

  // A full page load would drop this.
  await page.evaluate(() => { (window as { stayed?: boolean }).stayed = true })
  await mention.click()
  await expect(page).toHaveURL(/\/@carol@other\.example$/)
  expect(await page.evaluate(() => (window as { stayed?: boolean }).stayed)).toBe(true)

  await page.goBack()
  await page.locator('.status-content a.hashtag').click()
  await expect(page).toHaveURL(/\/tags\/birds$/)
  expect(await page.evaluate(() => (window as { stayed?: boolean }).stayed)).toBe(true)
})

test('a Korean post breaks its lines between words, and long words still wrap', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await signIn(page)
  const korean = `<p>${'안녕하세요 연합우주에서 만나서 반갑습니다 '.repeat(8)}</p><p>${'ㅋ'.repeat(120)}</p>`
  const japanese = `<p>${'今日はとても良い天気ですね'.repeat(8)} 안녕</p>`
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [
    status('11', korean), status('10', japanese),
  ] }))
  await page.goto('/')
  const texts = page.locator('.status-content')
  await expect(texts).toHaveCount(2)
  await expect(texts.nth(0)).toHaveCSS('word-break', 'keep-all')
  await expect(texts.nth(1)).toHaveCSS('word-break', 'normal')
  // The interface being in Korean does not keep Japanese whole.
  await page.evaluate(() => { document.documentElement.lang = 'ko' })
  await expect(page.locator('body')).toHaveCSS('word-break', 'keep-all')
  await expect(texts.nth(1)).toHaveCSS('word-break', 'normal')
  // Each word of the first paragraph sits on one line.
  const split = await texts.nth(0).locator('p').first().evaluate((p) => {
    const node = p.firstChild as Text
    return [...node.data.matchAll(/\S+/g)].filter((word) => {
      const range = document.createRange()
      range.setStart(node, word.index)
      range.setEnd(node, word.index + word[0].length)
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1
    }).length
  })
  expect(split).toBe(0)
  expect(await texts.nth(0).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})
