import { expect, test, type Page } from '@playwright/test'

// The buttons under a post are all there, in the page and clear of each other,
// whatever counts are beside them.

const bob = {
  id: '2', username: 'bob', acct: 'bob', display_name: 'Bob', note: '', url: 'https://example.invalid/@bob',
  uri: 'https://example.invalid/users/bob', avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 1, created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
}
const post = (counts: Record<string, number> = {}) => ({
  id: '10', account: bob, content: '<p>A post</p>', created_at: '2026-01-01T00:00:00Z',
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: 'https://example.invalid/s/10', url: 'https://example.invalid/@bob/10',
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null, media_attachments: [],
  mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null, quote: null, ...counts,
})

async function open(page: Page, path: string, counts?: Record<string, number>) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: { ...bob, id: '1', username: 'alice', acct: 'alice', source: { privacy: 'public' } } }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [post(counts)] }))
  await page.route('**/api/v1/statuses/10', (r) => r.fulfill({ json: post(counts) }))
  await page.route('**/api/v1/statuses/10/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.goto(path)
  await expect(page.locator('[data-slot="post-actions"]')).toBeVisible()
}

for (const width of [1280, 390, 320]) {
  test.describe(`${width} wide`, () => {
    test.use({ viewport: { width, height: 844 } })

    for (const [name, path] of [['in a feed', '/'], ['on its own page', '/@bob/10']]) {
      test(`the buttons ${name} are in the page, none over another`, async ({ page }) => {
        for (const counts of [{} as Record<string, number>, { replies_count: 1, reblogs_count: 21, favourites_count: 5 }]) {
          await open(page, path, counts)
          const { icons, wide } = await page.locator('[data-slot="post-actions"]').evaluate((el) => ({
            icons: [...el.querySelectorAll('button svg')].map((icon) => {
              const { left, right } = icon.getBoundingClientRect()
              return { left, right }
            }),
            wide: window.innerWidth,
          }))
          expect(icons).toHaveLength(6)
          for (const [i, icon] of icons.entries()) {
            expect(icon.left).toBeGreaterThanOrEqual(i ? icons[i - 1].right : 0)
            expect(icon.right).toBeLessThanOrEqual(wide)
          }
          // Nothing makes the page scroll sideways.
          expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
        }
      })
    }
  })
}

// The button's background shows on hover, and would run under the number.
test('the count beside a button is not covered by it', async ({ page }) => {
  await open(page, '/', { replies_count: 3, reblogs_count: 21, favourites_count: 5 })
  for (const [button, count] of [['Reply', '3 replies'], ['Repost or quote', '21 reposts'], ['Like', '5 likes']]) {
    const at = (await page.getByRole('button', { name: button, exact: true }).boundingBox())!
    const number = (await page.getByRole('link', { name: count }).boundingBox())!
    expect(at.x + at.width).toBeLessThanOrEqual(number.x + 0.5)
  }
})

test('the reply count leads to the replies, and writes none', async ({ page }) => {
  await open(page, '/', { replies_count: 2 })
  // Enough of a post that its replies start off screen.
  const long = { ...post({ replies_count: 2 }), content: '<p>A line</p>'.repeat(80) }
  const reply = { ...post(), id: '11', content: '<p>An answer</p>', in_reply_to_id: '10', in_reply_to_account_id: '2' }
  await page.route('**/api/v1/statuses/10', (r) => r.fulfill({ json: long }))
  await page.route('**/api/v1/statuses/10/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [reply] } }))
  const count = page.getByRole('link', { name: '2 replies' })
  await count.click()
  await expect(page).toHaveURL(/\/@bob\/10$/)
  await expect(page.getByText('A line').first()).toBeVisible()
  const answer = page.getByText('An answer')
  await expect(answer).toBeAttached()
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(answer).not.toBeInViewport()
  await count.click()
  await expect(answer).toBeInViewport()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test.describe('with a finger', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  for (const { button, list, api } of [
    { button: 'Repost or quote', list: 'reblogs', api: 'reblogged_by' },
    { button: 'Like', list: 'favourites', api: 'favourited_by' },
  ]) {
    test(`holding ${button} opens who did, and does not press it`, async ({ page }) => {
      const carol = { ...bob, id: '3', username: 'carol', acct: 'carol', display_name: 'Carol' }
      await page.route(`**/api/v1/statuses/10/${api}**`, (r) => r.fulfill({ json: [carol] }))
      const posted: string[] = []
      page.on('request', (r) => {
        if (r.method() === 'POST' && /\/statuses\/10\//.test(r.url())) posted.push(r.url())
      })
      await open(page, '/', { reblogs_count: 1, favourites_count: 1 })
      const at = (await page.getByRole('button', { name: button, exact: true }).boundingBox())!
      const touch = await page.context().newCDPSession(page)
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart', touchPoints: [{ x: at.x + at.width / 2, y: at.y + at.height / 2 }],
      })
      // While the finger is still down, when the phone would select the text
      // that came under it.
      await expect(page).toHaveURL(new RegExp(`/@bob/10/${list}$`))
      await expect(page.getByRole('link', { name: /Carol/ }).first()).toBeVisible()
      const text = page.locator('[data-post]').getByText('A post')
      await expect(text).toHaveCSS('user-select', 'none')
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect(page).toHaveURL(new RegExp(`/@bob/10/${list}$`))
      await expect(page.getByRole('menu')).toHaveCount(0)
      await expect(text).toHaveCSS('user-select', 'text')

      // A tap still does what the button says.
      await page.goBack()
      await page.getByRole('button', { name: button, exact: true }).tap()
      if (list === 'reblogs') await expect(page.getByRole('menuitem', { name: 'Quote' })).toBeVisible()
      else await expect.poll(() => posted.length).toBe(1)
      expect(posted).toHaveLength(list === 'reblogs' ? 0 : 1)
    })
  }

  test('holding selects the text of a post, and nothing around it', async ({ page }) => {
    await open(page, '/', { favourites_count: 1 })
    const card = page.locator('[data-post]')
    await expect(card.getByText('A post')).toHaveCSS('user-select', 'text')
    for (const around of [card.getByText('Bob', { exact: true }), card.locator('time').first(), card.getByRole('link', { name: '1 like' })]) {
      await expect(around).toHaveCSS('user-select', 'none')
    }
  })
})

test('a mouse can select all of a post', async ({ page }) => {
  await open(page, '/')
  await expect(page.locator('[data-post]').getByText('Bob', { exact: true })).not.toHaveCSS('user-select', 'none')
})

test("muting an account's reposts takes those already in the timeline out, and leaves its posts", async ({ page }) => {
  await open(page, '/')
  const carol = { ...bob, id: '3', username: 'carol', acct: 'carol', display_name: 'Carol' }
  const repost = { ...post(), id: '12', content: '', reblog: { ...post(), id: '9', account: carol, content: '<p>A post of Carol’s</p>' } }
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [repost, post()] }))
  const relationship = (id: string, reblogs: boolean) => ({
    id, following: id === '2', showing_reblogs: id === '2' && reblogs, notifying: false, followed_by: false, blocking: false, blocked_by: false,
    muting: false, muting_notifications: false, requested: false, domain_blocking: false, endorsed: false, note: '',
  })
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [relationship('2', true), relationship('3', true)] }))
  await page.route('**/api/v1/accounts/2/follow', (r) => {
    expect(r.request().postDataJSON()).toMatchObject({ reblogs: false })
    return r.fulfill({ json: relationship('2', false) })
  })
  await page.reload()

  await expect(page.getByText('A post of Carol’s')).toBeVisible()
  await page.getByRole('button', { name: 'More', exact: true }).first().click()
  await page.getByRole('menuitem', { name: 'Turn off reposts for @bob', exact: true }).click()

  await expect(page.getByText(/^Muted reposts from @bob\./)).toBeVisible()
  await expect(page.getByText('A post of Carol’s')).toHaveCount(0)
  await expect(page.getByText('A post', { exact: true })).toBeVisible()
})
