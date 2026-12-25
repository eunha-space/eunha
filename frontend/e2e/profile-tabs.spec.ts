import { expect, test, type Page } from '@playwright/test'

// The profile's tabs, Mastodon's `AccountTabs` as X names them: Posts, with a
// switch for boosts and the featured hashtags to narrow by; Replies; Media; and
// Featured. Stubbed, seen by a visitor.

const account = (prefs: Record<string, boolean> = {}) => ({
  id: '7',
  username: 'carol',
  acct: 'carol',
  display_name: 'Carol',
  note: '',
  url: 'https://example.invalid/@carol',
  uri: 'https://example.invalid/users/carol',
  avatar: '',
  avatar_static: '',
  header: '',
  header_static: '',
  followers_count: 0,
  following_count: 0,
  statuses_count: 3,
  created_at: '2026-01-01T00:00:00.000Z',
  last_status_at: null,
  emojis: [],
  fields: [],
  locked: false,
  bot: false,
  group: false,
  discoverable: true,
  indexable: true,
  show_media: true,
  show_media_replies: true,
  show_featured: true,
  ...prefs,
})

const status = (id: string, content: string, extra: Record<string, unknown> = {}) => ({
  id,
  created_at: '2026-01-01T00:00:00.000Z',
  in_reply_to_id: null,
  in_reply_to_account_id: null,
  sensitive: false,
  spoiler_text: '',
  visibility: 'public',
  language: 'en',
  uri: `https://example.invalid/users/carol/statuses/${id}`,
  url: `https://example.invalid/@carol/${id}`,
  replies_count: 0,
  reblogs_count: 0,
  favourites_count: 0,
  edited_at: null,
  content: `<p>${content}</p>`,
  reblog: null,
  account: account(),
  media_attachments: [],
  mentions: [],
  tags: [],
  emojis: [],
  card: null,
  poll: null,
  ...extra,
})

const photo = (id: string, description: string) => ({
  id,
  type: 'image',
  url: '/missing.png',
  preview_url: '/missing.png',
  remote_url: null,
  description,
  blurhash: null,
  meta: null,
})

// Every timeline request the page makes, so a test can say what it asked for.
async function stub(page: Page, prefs: Record<string, boolean> = {}) {
  const asked: URLSearchParams[] = []
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: account(prefs) }),
  )
  await page.route('**/api/v1/accounts/7/statuses**', (route) => {
    const params = new URL(route.request().url()).searchParams
    if (params.get('pinned') === 'true') return route.fulfill({ json: [] })
    asked.push(params)
    if (params.get('only_media') === 'true') {
      return route.fulfill({
        json: [
          status('11', 'a photo', { media_attachments: [photo('m1', 'A lighthouse')] }),
          status('12', 'a sensitive photo', {
            sensitive: true,
            media_attachments: [photo('m2', 'Hidden one')],
          }),
        ],
      })
    }
    if (params.get('tagged') === 'cats') {
      return route.fulfill({ json: [status('21', 'only about cats')] })
    }
    return route.fulfill({ json: [status('1', 'an ordinary post')] })
  })
  await page.route('**/api/v1/accounts/7/featured_tags**', (route) =>
    route.fulfill({
      json: [
        {
          id: '1',
          name: 'cats',
          url: 'https://example.invalid/@carol/tagged/cats',
          statuses_count: 4,
          last_status_at: `${new Date().getUTCFullYear()}-01-01`,
        },
      ],
    }),
  )
  await page.route('**/api/v1/accounts/7/endorsements**', (route) =>
    route.fulfill({
      json: [{ ...account(), id: '8', username: 'dave', acct: 'dave', display_name: 'Dave' }],
    }),
  )
  await page.route('**/api/v1/accounts/7/collections**', (route) =>
    route.fulfill({
      json: {
        collections: [
          {
            id: '5',
            name: 'Good follows',
            description: 'People worth reading',
            discoverable: true,
            item_count: 2,
          },
        ],
      },
    }),
  )
  return asked
}

test('Posts leaves out replies, and shows boosts until switched', async ({ page }) => {
  // Cleared on the first load only, so that the reload below reads the choice.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('cleared')) return
    sessionStorage.setItem('cleared', '1')
    localStorage.removeItem('eunha:account-filters')
  })
  const asked = await stub(page)

  await page.goto('/@carol')
  await expect(page.getByText('an ordinary post')).toBeVisible()
  const nav = page.getByRole('navigation', { name: 'Profile' })
  await expect(nav.getByRole('link', { name: 'Posts' })).toHaveAttribute('aria-current', 'page')
  expect(asked.at(-1)?.get('exclude_replies')).toBe('true')
  // Nor the posts that open with someone's mention, replies in all but name.
  expect(asked.at(-1)?.get('exclude_leading_mentions')).toBe('true')
  expect(asked.at(-1)?.get('exclude_reblogs')).toBe('false')

  await expect(page.getByRole('switch')).toHaveCount(1)
  await page.getByRole('switch', { name: 'Reposts' }).click()
  await expect.poll(() => asked.at(-1)?.get('exclude_reblogs')).toBe('true')
  expect(asked.at(-1)?.get('exclude_replies')).toBe('true')

  // The choice is kept for the next profile, as Mastodon keeps it.
  await page.reload()
  await expect(page.getByRole('switch', { name: 'Reposts' })).not.toBeChecked()
})

test('Replies has the replies too, and nothing reposted', async ({ page }) => {
  const asked = await stub(page)

  await page.goto('/@carol')
  await expect(page.getByText('an ordinary post')).toBeVisible()
  const nav = page.getByRole('navigation', { name: 'Profile' })
  await expect(nav.getByRole('link')).toHaveText(['Posts', 'Replies', 'Media', 'Featured'])
  await nav.getByRole('link', { name: 'Replies' }).click()
  await expect(page).toHaveURL(/\/@carol\/with_replies$/)
  await expect(nav.getByRole('link', { name: 'Replies' })).toHaveAttribute('aria-current', 'page')
  await expect.poll(() => asked.at(-1)?.get('exclude_replies')).toBe('false')
  expect(asked.at(-1)?.has('exclude_leading_mentions')).toBe(false)
  expect(asked.at(-1)?.get('exclude_reblogs')).toBe('true')
  await expect(page.getByRole('switch')).toHaveCount(0)
})

test('a featured hashtag narrows the Posts tab, and again widens it', async ({ page }) => {
  await stub(page)

  await page.goto('/@carol')
  const filter = page.getByRole('navigation', { name: 'Featured hashtags' })
  await expect(filter.getByRole('link', { name: 'All posts' })).toHaveAttribute('aria-current', 'page')
  await filter.getByRole('link', { name: /cats/ }).click()
  await expect(page).toHaveURL(/\/@carol\/tagged\/cats$/)
  await expect(page.getByText('only about cats')).toBeVisible()
  await expect(page.getByText('an ordinary post')).toBeHidden()
  // The picked hashtag is marked, and a heading says what is shown.
  await expect(filter.getByRole('link', { name: /cats/ })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { name: '#cats' })).toBeVisible()
  await expect(page.getByText('4 posts · last post on Jan 1')).toBeVisible()

  // Picking it again, All posts, or Show all posts each widen it again.
  await filter.getByRole('link', { name: /cats/ }).click()
  await expect(page).toHaveURL(/\/@carol$/)
  await expect(page.getByText('an ordinary post')).toBeVisible()
  await expect(page.getByRole('heading', { name: '#cats' })).toBeHidden()

  await filter.getByRole('link', { name: /cats/ }).click()
  await page.getByRole('link', { name: 'Show all posts' }).click()
  await expect(page).toHaveURL(/\/@carol$/)
  await filter.getByRole('link', { name: /cats/ }).click()
  await filter.getByRole('link', { name: 'All posts' }).click()
  await expect(page).toHaveURL(/\/@carol$/)
})

test('the media tab is a grid of an account’s media, sensitive ones hidden', async ({
  page,
}) => {
  const asked = await stub(page, { show_media_replies: false })

  await page.goto('/@carol')
  await page.getByRole('navigation', { name: 'Profile' }).getByRole('link', { name: 'Media' }).click()
  await expect(page).toHaveURL(/\/@carol\/media$/)

  const grid = page.getByRole('list', { name: 'Media' })
  await expect(grid.getByRole('img', { name: 'A lighthouse' })).toBeVisible()
  // The sensitive one is drawn without its picture, and is still a link to its
  // post, for another tab.
  await expect(grid.getByRole('img', { name: 'Hidden one' })).toHaveCount(0)
  await expect(grid.getByRole('link', { name: 'Hidden one' })).toHaveAttribute(
    'href',
    '/@carol/12',
  )
  // Replies stay out of the grid for an account that does not show them.
  const media = asked.find((p) => p.get('only_media') === 'true')
  expect(media?.get('exclude_replies')).toBe('true')
})

// The Media tab with posts enough to scroll, and a stand-in for every picture.
async function stubMedia(page: Page, posts: ReturnType<typeof status>[]) {
  await stub(page)
  await page.route(/\/api\/v1\/accounts\/7\/statuses\?.*only_media=true/, (route) =>
    route.fulfill({ json: new URL(route.request().url()).searchParams.has('max_id') ? [] : posts }),
  )
  await page.route('**/api/v1/statuses/*/context', (route) =>
    route.fulfill({ json: { ancestors: [], descendants: [] } }),
  )
  await page.route('**/missing.png', (route) => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"><rect width="100%" height="100%" fill="#287da8" /></svg>',
  }))
  await page.goto('/@carol/media')
}

const viewer = (page: Page) => page.getByRole('dialog')
const beside = (page: Page) => viewer(page).getByRole('complementary', { name: 'Post' })

test('media opens over the grid, its post beside it, on through the other posts', async ({ page }) => {
  const posts = Array.from({ length: 60 }, (_, i) =>
    status(String(200 - i), `Post number ${i}.`, { media_attachments: [photo(`p${i}`, `Picture ${i}`)] }))
  posts[40].media_attachments.push(photo('p40b', 'Second picture 40') as never)
  await stubMedia(page, posts)
  const tile = page.getByRole('list', { name: 'Media' }).getByRole('link', { name: 'Picture 40', exact: true })
  await tile.scrollIntoViewIfNeeded()
  const scrolled = await page.evaluate(() => window.scrollY)
  expect(scrolled).toBeGreaterThan(0)

  await tile.click()
  await expect(viewer(page).getByRole('img', { name: 'Picture 40', exact: true })).toBeVisible()
  await expect(viewer(page).getByText('Image 1 of 2')).toBeVisible()
  await expect(beside(page).getByText('Post number 40.')).toBeVisible()
  await expect(page).toHaveURL(/\/@carol\/media$/)

  // The post's own second picture, then the next post.
  await page.keyboard.press('ArrowRight')
  await expect(viewer(page).getByRole('img', { name: 'Second picture 40' })).toBeVisible()
  await expect(beside(page).getByText('Post number 40.')).toBeVisible()
  await viewer(page).getByRole('button', { name: 'Next image' }).click()
  await expect(viewer(page).getByRole('img', { name: 'Picture 41' })).toBeVisible()
  await expect(beside(page).getByText('Post number 41.')).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(viewer(page)).toHaveCount(0)
  await expect(tile).toBeFocused()
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled)

  // Back closes it too, and leaves the profile where it was.
  await tile.click()
  await expect(viewer(page)).toBeVisible()
  await page.goBack()
  await expect(viewer(page)).toHaveCount(0)
  await expect(page).toHaveURL(/\/@carol\/media$/)
  await expect(tile).toBeInViewport()
})

test('sensitive media opened from the grid stays covered until it is asked for', async ({ page }) => {
  await stubMedia(page, [
    status('12', 'Not for everyone.', { sensitive: true, media_attachments: [photo('m2', 'Hidden one')] }),
  ])
  await page.getByRole('list', { name: 'Media' }).getByRole('link', { name: 'Hidden one' }).click()
  await expect(beside(page).getByText('Not for everyone.')).toBeVisible()
  await expect(viewer(page).getByRole('img', { name: 'Hidden one' })).toHaveCount(0)
  await expect(viewer(page).getByRole('link', { name: 'Open original image in a new tab' })).toHaveCount(0)
  await viewer(page).getByRole('button', { name: /Sensitive content/ }).click()
  await expect(viewer(page).getByRole('img', { name: 'Hidden one' })).toBeVisible()
})

test('a video and a GIF open in the viewer as well', async ({ page }) => {
  const moving = (id: string, type: string) => ({ ...photo(id, `A ${type}`), type, url: `/moving/${id}.mp4` })
  await stubMedia(page, [
    status('13', 'It moves.', { media_attachments: [moving('v1', 'video'), moving('g1', 'gifv')] }),
  ])
  // Never answered, so that neither fails to load.
  await page.route('**/moving/*.mp4', () => {})
  await page.getByRole('list', { name: 'Media' }).getByRole('link', { name: 'A video' }).click()
  await expect(viewer(page).getByText('Media 1 of 2')).toBeVisible()
  await expect(viewer(page).locator('video[src$="v1.mp4"]')).toHaveAttribute('controls', '')
  await expect(viewer(page).getByRole('button', { name: 'Zoom in' })).toHaveCount(0)
  await page.keyboard.press('ArrowRight')
  await expect(viewer(page).locator('video[src$="g1.mp4"]')).toBeVisible()
  await expect(beside(page).getByText('It moves.')).toBeVisible()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('the viewer over the grid leads to the post, and back to the grid', async ({ page }) => {
    await stubMedia(page, [status('11', 'A walk by the sea.', { media_attachments: [photo('m1', 'A lighthouse')] })])
    await page.route('**/api/v1/statuses/11', (route) =>
      route.fulfill({ json: status('11', 'A walk by the sea.', { media_attachments: [photo('m1', 'A lighthouse')] }) }),
    )
    await page.getByRole('list', { name: 'Media' }).getByRole('link', { name: 'A lighthouse' }).click()
    await expect(viewer(page).getByRole('img', { name: 'A lighthouse' })).toBeVisible()
    await expect(beside(page)).toHaveCount(0)
    await viewer(page).getByRole('link', { name: 'View post' }).click()
    await expect(page).toHaveURL(/\/@carol\/11$/)
    await expect(page.getByText('A walk by the sea.')).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/\/@carol\/media$/)
    await expect(page.getByRole('list', { name: 'Media' })).toBeVisible()
    await expect(viewer(page)).toHaveCount(0)
  })
})

test('the featured tab lists endorsed profiles and collections', async ({ page }) => {
  await stub(page)

  await page.goto('/@carol/featured')
  await expect(page.getByRole('heading', { name: 'Profiles' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Dave/ })).toHaveAttribute('href', '/@dave')
  await expect(page.getByRole('heading', { name: 'Collections' })).toBeVisible()
  await expect(page.getByText('Good follows')).toBeVisible()
  await expect(page.getByText('2 accounts')).toBeVisible()
})

test('an account hiding its media and featured tabs keeps Posts and Replies', async ({ page }) => {
  await stub(page, { show_media: false, show_featured: false })

  await page.goto('/@carol/featured')
  // A hidden tab sends its visitor back to the profile.
  await expect(page).toHaveURL(/\/@carol$/)
  await expect(page.getByText('an ordinary post')).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Profile' }).getByRole('link')).toHaveText(['Posts', 'Replies'])
})

// The tab already open does what a timeline's does (`refresh.spec.ts`), and
// goes no further up than the row of tabs.
for (const { path, name, api } of [
  { path: '/@carol', name: 'Posts', api: 'statuses' },
  { path: '/@carol/with_replies', name: 'Replies', api: 'statuses' },
  { path: '/@carol/media', name: 'Media', api: 'statuses' },
  { path: '/@carol/featured', name: 'Featured', api: 'endorsements' },
]) {
  test(`clicking ${name} on ${name} fetches it again in place`, async ({ page }) => {
    // Short, so that every tab has somewhere to scroll.
    await page.setViewportSize({ width: 1200, height: 300 })
    await stub(page)
    await page.goto(path)
    const nav = page.getByRole('navigation', { name: 'Profile' })
    const tab = nav.getByRole('link', { name, exact: true })
    await expect(tab).toHaveAttribute('aria-current', 'page')
    await page.waitForLoadState('networkidle')
    await expect(page.getByRole('progressbar')).toHaveCount(0)
    const row = await nav.elementHandle()
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    const again = page.waitForRequest((r) => r.url().includes(`/api/v1/accounts/7/${api}`))
    await tab.click()
    await again
    await expect(page.getByRole('progressbar', { name: 'Refreshing' })).toBeVisible()
    await expect(page.getByRole('progressbar')).toHaveCount(0)
    // The page is the same one, still down at its tabs.
    expect(await row!.evaluate((el) => el.isConnected)).toBe(true)
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
    await expect(page).toHaveURL((url) => url.pathname === path)
  })
}
