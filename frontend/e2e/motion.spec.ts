import { expect, test, type Page } from '@playwright/test'

// The small motions (lib/motion.ts): each plays when the reader did something
// or something new arrived, never when a page is first drawn, and none of
// them run while the reader asks for less motion. Every request is stubbed.
const account = {
  id: '2', username: 'bob', acct: 'bob@troll.example', display_name: 'Bob', note: '',
  url: 'https://troll.example/@bob', uri: 'https://troll.example/users/bob',
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', last_status_at: null, locked: false, bot: false, group: false,
}
const status = (id: string, changes: Record<string, unknown> = {}) => ({
  id, account, content: '<p>Hello</p>', created_at: '2026-01-01T00:00:00Z', sensitive: false,
  spoiler_text: '', visibility: 'public', language: 'en',
  uri: `https://troll.example/users/bob/statuses/${id}`, url: `https://troll.example/@bob/${id}`,
  replies_count: 0, reblogs_count: 0, favourites_count: 4, edited_at: null, media_attachments: [],
  mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null, ...changes,
})
const poll = (changes: Record<string, unknown> = {}) => ({
  id: '7', expires_at: null, expired: false, multiple: false, votes_count: 4, voters_count: 4,
  voted: false, own_votes: [], emojis: [],
  options: [{ title: 'Tea', votes_count: 3 }, { title: 'Coffee', votes_count: 1 }],
  ...changes,
})
const TALL = `<p>${Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('<br>')}</p>`

async function showTimeline(page: Page, statuses: unknown[]) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/markers', (r) => r.fulfill({ json: {} }))
  await page.route('**/api/v1/invites', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  // One page only: a second would repeat the same posts.
  await page.route('**/api/v1/timelines/**', (r) =>
    r.fulfill({ json: new URL(r.request().url()).searchParams.has('max_id') ? [] : statuses }),
  )
  await page.goto('/')
}

test('nothing moves when a timeline is first drawn', async ({ page }) => {
  await showTimeline(page, [
    status('10', { favourited: true, poll: poll({ voted: true, own_votes: [0] }) }),
  ])
  await expect(page.getByText('Tea')).toBeVisible()
  await expect(page.locator('.motion-pop, .motion-arrive, .motion-reveal, [data-grow], [data-entering]')).toHaveCount(0)
})

test('favouriting swells the heart once and rolls the count up', async ({ page }) => {
  await showTimeline(page, [status('10')])
  await page.route('**/api/v1/statuses/10/favourite', (r) =>
    r.fulfill({ json: status('10', { favourited: true, favourites_count: 5 }) }),
  )
  const favourite = page.getByRole('button', { name: 'Like', exact: true })
  await favourite.click()
  await expect(favourite.locator('.motion-pop')).toHaveCount(1)
  // The count is not on the button but beside it, a link to who favourited.
  const count = page.getByRole('link', { name: '5 likes' })
  await expect(count.locator('.count-roll')).not.toHaveAttribute('data-down')
  await expect(count.locator('.count-roll > :not([data-leaving])')).toHaveText('5')
})

test('favouriting a post moves nothing else on it', async ({ page }) => {
  // Its first favourite, the case where a count appears where there was none.
  await showTimeline(page, [status('10', { favourites_count: 0, replies_count: 9 })])
  await page.route('**/api/v1/statuses/10/favourite', (r) =>
    r.fulfill({ json: status('10', { favourites_count: 1, replies_count: 9, favourited: true }) }),
  )
  const post = page.locator('[data-post]')
  const after = [
    post.getByRole('button', { name: 'React', exact: true }),
    post.getByRole('button', { name: 'Bookmark' }),
  ]
  const boxes = async () => [await post.boundingBox(), ...(await Promise.all(after.map((b) => b.boundingBox())))]
  const before = await boxes()
  await post.getByRole('button', { name: 'Like', exact: true }).click()
  await expect(post.getByRole('link', { name: '1 like' })).toBeVisible()
  expect(await boxes()).toEqual(before)
  // The heart is filled, not only coloured, so it reads as on at a glance.
  await expect(post.getByRole('button', { name: 'Like', exact: true }).locator('svg')).toHaveClass(/fill-current/)
})

test('a vote grows the bars from nothing', async ({ page }) => {
  await showTimeline(page, [status('10', { poll: poll() })])
  await page.route('**/api/v1/polls/7/votes', (r) =>
    r.fulfill({ json: poll({ voted: true, own_votes: [0], votes_count: 5, voters_count: 5 }) }),
  )
  await page.getByText('Tea').click()
  await page.getByRole('button', { name: 'Vote' }).click()
  await expect(page.locator('.poll-bar[data-grow]')).toHaveCount(2)
})

test('a content warning draws in what it hid when opened', async ({ page }) => {
  await showTimeline(page, [status('10', { spoiler_text: 'Spoilers' })])
  await page.getByRole('button', { name: 'Show more' }).click()
  await expect(page.locator('.motion-reveal')).toContainText('Hello')
})

test('Read more opens to the whole height rather than jumping', async ({ page }) => {
  await showTimeline(page, [status('10', { content: TALL })])
  // Counted in the page as it is pressed: it is over in 220 ms.
  const animations = await page.getByRole('button', { name: 'Read more' }).evaluate(async (button: HTMLElement) => {
    button.click()
    await new Promise(requestAnimationFrame)
    return document.getAnimations().filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).length
  })
  expect(animations).toBe(1)
})

test.describe('with reduced motion', () => {
  test('Read more opens at once', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await showTimeline(page, [status('10', { content: TALL })])
    await page.getByRole('button', { name: 'Read more' }).click()
    await expect(page.getByRole('button', { name: 'Show less' })).toBeVisible()
    const animations = await page.evaluate(() => document.getAnimations().filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).length)
    expect(animations).toBe(0)
  })
})
