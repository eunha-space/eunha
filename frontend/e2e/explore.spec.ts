import { expect, test, type Route } from '@playwright/test'

const tag = (name: string, uses: number, accounts: number) => ({
  id: name,
  name,
  url: `https://example.invalid/tags/${name}`,
  history: [{ day: '1788566400', uses: String(uses), accounts: String(accounts) }],
  following: false,
})

// Explore is public: trends need no token, and a signed-out visitor has little
// else to browse. Each pane also has to fetch only its own endpoint — three
// hooks mounted at once would pull all three feeds on arrival. (A bare
// `/explore` asks each for a few items first; see below.)
test('explore shows trends to a signed-out visitor, one endpoint per tab', async ({
  page,
}) => {
  const called: string[] = []

  await page.route('**/api/v1/trends/tags*', (route) => {
    called.push('tags')
    return route.fulfill({ json: [tag('japan', 8, 3), tag('rust', 1, 1)] })
  })
  await page.route('**/api/v1/trends/links*', (route) => {
    called.push('links')
    return route.fulfill({ json: [] })
  })
  await page.route('**/api/v1/trends/statuses*', (route) => {
    called.push('statuses')
    return route.fulfill({ json: [] })
  })

  await page.goto('/explore/posts')
  await expect(page.getByText('No posts are trending yet.')).toBeVisible()
  expect(new Set(called)).toEqual(new Set(['statuses']))

  await page.getByRole('link', { name: 'Hashtags' }).click()
  await expect(page.getByRole('link', { name: /#japan/ })).toBeVisible()
  // Plural and singular, and the "from N people" clause only when it is worth
  // saying — a tag used by one account does not name a crowd.
  await expect(page.getByText('8 posts this week from 3 people')).toBeVisible()
  await expect(page.getByText('1 post this week', { exact: true })).toBeVisible()
  expect(new Set(called)).toEqual(new Set(['statuses', 'tags']))

  await page.getByRole('link', { name: 'Links' }).click()
  await expect(page.getByText('No links are trending yet.')).toBeVisible()
  expect(new Set(called)).toEqual(new Set(['statuses', 'tags', 'links']))
})

const acct = (id: string, a: string, n: string) => ({
  id, acct: a, username: a.split('@')[0], display_name: n, avatar: '', avatar_static: '',
  emojis: [], fields: [], url: '', note: '', locked: false,
})

// People is a member's tab, as in Mastodon: an instance too small for anything
// to trend still has people to suggest. A dismissed one goes from the list at
// once and is told to the server.
test('a member finds people to follow under Explore, and can dismiss one', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/trends/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/suggestions**', (r) =>
    r.fulfill({
      json: [
        { source: 'global', sources: ['friends_of_friends'], account: acct('5', 'sohu@seoul.earth', 'Sohu') },
        { source: 'staff', sources: ['featured'], account: acct('6', 'mira', 'Mira') },
      ],
    }))
  await page.route('**/api/v1/accounts/relationships**', (r) =>
    r.fulfill({
      json: ['5', '6'].map((id) => ({ id, following: false, followed_by: false, requested: false })),
    }))
  const dismissed: string[] = []
  await page.route('**/api/v1/suggestions/*', (r) => {
    dismissed.push(`${r.request().method()} ${new URL(r.request().url()).pathname}`)
    return r.fulfill({ json: {} })
  })

  // Nothing trends, so a bare /explore opens on People, the tab with people.
  await page.goto('/explore')
  await expect(page).toHaveURL(/\/explore\/suggestions$/)
  await expect(page.getByText('Popular among people you follow')).toBeVisible()
  await expect(page.getByText(/^Hand-picked by the .+ team$/)).toBeVisible()
  await expect(page.getByRole('link', { name: /Sohu/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Follow' })).toHaveCount(2)

  await page.getByRole('button', { name: "Don't show again" }).first().click()
  await expect(page.getByRole('link', { name: /Sohu/ })).toHaveCount(0)
  await expect(page.getByRole('link', { name: /Mira/ })).toBeVisible()
  await expect.poll(() => dismissed).toEqual(['DELETE /api/v1/suggestions/5'])
})

// A moderator hides an account from everyone's recommendations where it is
// recommended, and can take it back. One an administrator named would still be
// suggested, so it can only be dismissed.
test('a moderator hides an account from everyone’s recommendations', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({
      json: {
        ...acct('1', 'alice', 'Alice'),
        source: { privacy: 'public', sensitive: false, language: 'en', note: '', fields: [] },
        // `manage_taxonomies` alone.
        role: { id: '3', name: 'Moderator', permissions: String(1 << 8) },
      },
    }))
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/trends/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/suggestions**', (r) =>
    r.fulfill({
      json: [
        { source: 'global', sources: ['most_followed'], account: acct('5', 'sohu@seoul.earth', 'Sohu') },
        { source: 'staff', sources: ['featured'], account: acct('6', 'mira', 'Mira') },
      ],
    }))
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
  const asked: string[] = []
  await page.route('**/api/v1/admin/accounts/5/follow_recommendations/suppression', (r) => {
    asked.push(r.request().method())
    return r.fulfill({ json: { registration_application: null, trendable: false, follow_recommendation_suppressed: true } })
  })

  await page.goto('/explore/suggestions')
  await expect(page.getByRole('button', { name: "Don't show again" })).toHaveCount(1)
  await page.getByRole('button', { name: 'More actions for @sohu@seoul.earth' }).click()
  await expect(page.getByRole('menuitem', { name: "Don't show again" })).toBeVisible()
  const moderation = page.getByRole('group', { name: 'Moderation' })
  await expect(moderation.getByRole('menuitem', { name: "Don't show again" })).toHaveCount(0)
  await moderation.getByRole('menuitem', { name: 'Hide from everyone’s recommendations' }).click()
  await expect(page.getByRole('link', { name: /Sohu/ })).toHaveCount(0)
  await expect(page.getByRole('link', { name: /Mira/ })).toBeVisible()
  expect(asked).toEqual(['POST'])

  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByRole('link', { name: /Sohu/ })).toBeVisible()
  expect(asked).toEqual(['POST', 'DELETE'])
})

test('a signed-out visitor has no People tab', async ({ page }) => {
  await page.route('**/api/v1/trends/**', (r) => r.fulfill({ json: [] }))
  await page.goto('/explore/suggestions')
  await expect(page.getByText('No posts are trending yet.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'People' })).toHaveCount(0)
})

// With enough in no tab, a bare /explore opens on the first with anything, and
// Posts, at its own address, stays where it is when clicked.
test('explore opens on the first tab with content', async ({ page }) => {
  await page.route('**/api/v1/trends/statuses*', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/trends/tags*', (r) => r.fulfill({ json: [tag('japan', 8, 3)] }))
  await page.route('**/api/v1/trends/links*', (r) => r.fulfill({ json: [] }))

  await page.goto('/explore')
  await expect(page).toHaveURL(/\/explore\/tags$/)
  await expect(page.getByRole('link', { name: /#japan/ })).toBeVisible()

  await page.getByRole('link', { name: 'Posts', exact: true }).click()
  await expect(page).toHaveURL(/\/explore\/posts$/)
  await expect(page.getByText('No posts are trending yet.')).toBeVisible()
})

// Posts once enough trend, then people, then hashtags: a hashtag alone, or a
// post or two, does not keep a member from a fuller tab.
for (const [posts, people, tags, opensOn] of [
  [5, 3, 3, 'posts'],
  [4, 3, 3, 'suggestions'],
  [0, 3, 1, 'suggestions'],
  [1, 2, 3, 'tags'],
  [0, 1, 2, 'suggestions'],
] as const) {
  test(`with ${posts} posts, ${people} people and ${tags} hashtags, explore opens on ${opensOn}`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
      localStorage.setItem('eunha:active-account', '1')
    })
    const some = <T,>(count: number, make: (i: number) => T) => Array.from({ length: count }, (_, i) => make(i))
    // As the server does, no more than were asked for.
    const answer = <T,>(items: T[]) => (r: Route) => {
      const asked = new URL(r.request().url()).searchParams
      return r.fulfill({ json: asked.get('offset') && asked.get('offset') !== '0' ? [] : items.slice(0, Number(asked.get('limit') ?? 20)) })
    }
    const person = (i: number) => acct(String(10 + i), `person${i}`, `Person ${i}`)
    await page.route('**/api/v1/trends/statuses*', answer(some(posts, (i) => ({
      id: String(100 + i), account: person(i), content: `<p>post ${i}.</p>`, created_at: '2026-01-01T00:00:00Z',
      in_reply_to_id: null, in_reply_to_account_id: null, sensitive: false, spoiler_text: '', visibility: 'public',
      language: 'en', uri: '', url: '', replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
      media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
    }))))
    await page.route('**/api/v1/trends/tags*', answer(some(tags, (i) => tag(`tag${i}`, 8, 3))))
    await page.route('**/api/v1/trends/links*', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/v2/suggestions**', answer(some(people, (i) => ({ source: 'global', sources: ['most_followed'], account: person(i) }))))
    await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
    await page.goto('/explore')
    await expect(page).toHaveURL(new RegExp(`/explore/${opensOn}$`))
  })
}

test('with nothing anywhere, explore opens on Posts', async ({ page }) => {
  await page.route('**/api/v1/trends/**', (r) => r.fulfill({ json: [] }))
  await page.goto('/explore')
  await expect(page).toHaveURL(/\/explore\/posts$/)
  await expect(page.getByText('No posts are trending yet.')).toBeVisible()
})

// Mastodon has no People tab for a visitor; eunha's lists the local
// directory while it has anyone in it, so on an instance where nothing
// trends the rail still offers Explore, and Explore opens on the people.
test('a visitor finds the local directory under People', async ({ page }) => {
  await page.route((url) => url.pathname === '/explore', async (r) => {
    const response = await r.fetch()
    const body = (await response.text()).replace(
      '</head>',
      // A visitor goes by `directory-for-visitors`, which the server writes
      // as true only where the directory has people and is open to them.
      '<meta name="trends-enabled" content="false" /><meta name="directory-has-people" content="true" /><meta name="directory-for-visitors" content="true" /></head>',
    )
    await r.fulfill({ response, body })
  })
  await page.route('**/api/v1/trends/**', (r) => r.fulfill({ json: [] }))
  const asked: string[] = []
  await page.route('**/api/v1/directory*', (r) => {
    asked.push(new URL(r.request().url()).search)
    // Mina has never posted, so the API lists them last, and the page not at all.
    return r.fulfill({ json: [{ ...acct('7', 'jun', 'Jun'), last_status_at: '2026-12-01' }, { ...acct('8', 'mina', 'Mina'), last_status_at: null }] })
  })

  await page.goto('/explore')
  // A visitor has no suggestions, so People is the directory alone.
  await expect(page).toHaveURL(/\/explore\/directory$/)
  await expect(page.locator('aside.sidebar-frame').getByRole('link', { name: 'Explore' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Jun/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Mina/ })).toHaveCount(0)
  // No follow button for someone who cannot follow.
  await expect(page.getByRole('button', { name: 'Follow' })).toHaveCount(0)
  expect(asked.some((q) => q.includes('local=true') && q.includes('order=active'))).toBe(true)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('a finger goes from one of the tabs to the one beside it', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
      localStorage.setItem('eunha:active-account', '1')
    })
    await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
    await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/v1/trends/**', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/v1/trends/tags*', (r) => r.fulfill({ json: [tag('japan', 8, 3)] }))
    await page.route('**/api/v2/suggestions**', (r) =>
      r.fulfill({ json: [{ source: 'global', sources: ['most_followed'], account: acct('5', 'sohu', 'Sohu') }] }))
    const touch = await page.context().newCDPSession(page)
    const swipe = async (from: number, to: number) => {
      const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number) =>
        touch.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: 500 }] })
      await send('touchStart', from)
      for (let step = 1; step <= 10; step++) await send('touchMove', from + ((to - from) * step) / 10)
      await send('touchEnd')
      await expect(page.locator('.timeline-peek')).toHaveCount(0)
    }
    const on = (name: string) =>
      expect(page.getByRole('navigation', { name: 'Explore' }).getByRole('link', { name })).toHaveAttribute('aria-current', 'page')

    await page.goto('/explore/posts')
    await expect(page.getByText('No posts are trending yet.')).toBeVisible()
    const entries = await page.evaluate(() => history.length)
    await swipe(300, 60)
    await on('Hashtags')
    await expect(page).toHaveURL(/\/explore\/tags$/)
    await expect(page.getByRole('link', { name: /#japan/ })).toBeInViewport()
    await swipe(300, 60)
    await on('People')
    await expect(page.getByRole('link', { name: /Sohu/ })).toBeInViewport()
    await swipe(300, 60)
    await on('Links')
    await expect(page.getByText('No links are trending yet.')).toBeInViewport()
    await swipe(60, 300)
    await on('People')
    expect(await page.evaluate(() => history.length)).toBe(entries)
  })
})
