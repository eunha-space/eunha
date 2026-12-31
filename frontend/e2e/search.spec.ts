import { expect, test } from '@playwright/test'

test('search submits the query into the URL', async ({ page }) => {
  await page.goto('/search')
  await page.getByPlaceholder('Search posts, people, and hashtags').fill('hello')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/search\?q=hello$/)
  // With a keyboard of its own there is none to put away (ios-search.spec.ts).
  await expect(page.getByPlaceholder('Search posts, people, and hashtags')).toBeFocused()
})

const account = (id: string, acct: string) => ({
  id, username: acct.split('@')[0], acct, display_name: acct, note: '',
  url: `https://remote.example/@${acct}`, uri: `https://remote.example/users/${acct}`,
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
})
const me = account('1', 'alice')
const bob = account('2', 'bob@remote.example')
const remotePost = {
  id: '20', account: bob, content: '<p>A remote post</p>', created_at: '2026-01-01T00:00:00Z',
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: 'https://remote.example/users/bob/statuses/20', url: 'https://remote.example/@bob/20',
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
  media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null,
  poll: null, quote: null, reblogged: false, quote_approval: { automatic: ['public'], manual: [], current_user: 'automatic' },
}

async function signedIn(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...me, source: { privacy: 'public' } } }),
  )
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
}

test('search shows each part as it finishes, the remote lookup included', async ({ page }) => {
  await signedIn(page)
  let releasePosts = () => {}
  const postsHeld = new Promise<void>((resolve) => (releasePosts = resolve))
  await page.route('**/api/v2/search**', async (r) => {
    const url = new URL(r.request().url())
    const type = url.searchParams.get('type')
    const resolve = url.searchParams.get('resolve') === 'true'
    const empty = { accounts: [], hashtags: [], statuses: [] }
    if (type === 'statuses') {
      await postsHeld
      return r.fulfill({ json: { ...empty, statuses: [remotePost] } })
    }
    if (type === 'accounts' && resolve) return r.fulfill({ json: { ...empty, accounts: [bob] } })
    return r.fulfill({ json: empty })
  })

  await page.goto('/search?q=bob@remote.example')
  const progress = page.getByRole('list', { name: 'Search progress' })
  await expect(progress.getByText('Looking up @bob@remote.example on remote.example · 1 found')).toBeVisible()
  await expect(progress.getByText('People on localhost · nothing found')).toBeVisible()
  await expect(progress.getByText('Posts…')).toBeVisible()
  // What came back already shows while the post search runs.
  await expect(page.getByRole('heading', { name: 'People' })).toBeVisible()

  releasePosts()
  await expect(page.getByText('A remote post')).toBeVisible()
  // All of it answered, there is no progress left to show.
  await expect(progress).toHaveCount(0)
})

test('a part of the search that fails says why', async ({ page }) => {
  await signedIn(page)
  // HTTP/2 and HTTP/3 have no status text, unlike what the tests are served over.
  await page.addInitScript(() => Object.defineProperty(Response.prototype, 'statusText', { get: () => '' }))
  let answer: { status: number; json?: object; body?: string } = { status: 500, json: { error: 'Database error' } }
  await page.route('**/api/v2/search**', (r) =>
    new URL(r.request().url()).searchParams.get('type') === 'statuses'
      ? r.fulfill(answer)
      : r.fulfill({ json: { accounts: [], hashtags: [], statuses: [] } }),
  )
  const posts = page.getByRole('list', { name: 'Search progress' }).getByRole('listitem').filter({ hasText: 'Posts' })

  await page.goto('/search?q=cat')
  await expect(posts).toHaveText('Posts · Database error')

  // A proxy's own page explains nothing.
  answer = { status: 502, body: '<h1>Bad gateway</h1>' }
  await page.reload()
  await expect(posts).toHaveText('Posts · failed')

  // The page asks to sign in again instead.
  answer = { status: 401, json: { error: 'The access token is invalid' } }
  await page.reload()
  await expect(page.getByRole('button', { name: 'Sign in again' })).toBeVisible()
  await expect(posts).toHaveText('Posts')
})

test('the boost button offers boosting and quoting, and quoting a found post opens the composer', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/v2/search**', (r) =>
    r.fulfill({ json: { accounts: [], hashtags: [], statuses: [remotePost] } }),
  )
  let boosted = false
  await page.route('**/api/v1/statuses/20/reblog', (r) => {
    boosted = true
    return r.fulfill({ json: { ...remotePost, id: '21', reblog: { ...remotePost, reblogged: true } } })
  })

  await page.goto('/search?q=remote')
  await page.getByRole('button', { name: 'Repost or quote' }).click()
  await expect(page.getByRole('menuitem', { name: 'Repost' })).toBeVisible()
  await page.getByRole('menuitem', { name: 'Quote' }).click()
  await expect(page.getByRole('heading', { name: 'Quote post' })).toBeVisible()
  expect(boosted).toBe(false)
  await page.getByRole('button', { name: 'Close' }).click()

  await page.getByRole('button', { name: 'Repost or quote' }).click()
  await page.getByRole('menuitem', { name: 'Repost' }).click()
  await expect.poll(() => boosted).toBe(true)
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.getByRole('button', { name: 'Repost or quote' }).click()
  await expect(page.getByRole('menuitem', { name: 'Undo repost' })).toBeVisible()
  // Quoting is no longer in the post's "More" menu.
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Quote' })).toHaveCount(0)
})

test('people found can be followed and unfollowed from the results', async ({ page }) => {
  await signedIn(page)
  const carol = account('3', 'carol')
  await page.route('**/api/v2/search**', (r) => {
    const type = new URL(r.request().url()).searchParams.get('type')
    const empty = { accounts: [], hashtags: [], statuses: [] }
    return r.fulfill({ json: type === 'accounts' ? { ...empty, accounts: [me, carol] } : empty })
  })
  const relationship = (id: string, following: boolean) => ({
    id, following, requested: false, followed_by: false, blocking: false, blocked_by: false,
    muting: false, muting_notifications: false, domain_blocking: false, endorsed: false,
    showing_reblogs: true, notifying: false, languages: null, note: '',
  })
  let asked: string[] = []
  await page.route('**/api/v1/accounts/relationships**', (r) => {
    asked = new URL(r.request().url()).searchParams.getAll('id[]')
    return r.fulfill({ json: asked.map((id) => relationship(id, false)) })
  })
  let releaseFollow = () => {}
  const followHeld = new Promise<void>((resolve) => (releaseFollow = resolve))
  await page.route('**/api/v1/accounts/3/follow', async (r) => {
    await followHeld
    return r.fulfill({ json: relationship('3', true) })
  })
  await page.route('**/api/v1/accounts/3/unfollow', (r) => r.fulfill({ json: relationship('3', false) }))

  await page.goto('/search?q=a')
  const people = page.locator('section', { has: page.getByRole('heading', { name: 'People' }) })
  // One button, for carol: the signed-in account is not offered to itself.
  await expect(people.getByRole('button', { name: 'Follow' })).toHaveCount(1)
  expect(asked).toEqual(['3'])
  await people.getByRole('button', { name: 'Follow' }).click()
  // A spinner while the follow is on its way.
  const sending = people.locator('button[aria-busy="true"]')
  await expect(sending.locator('[data-slot="spinner"]')).toBeVisible()
  // It comes after the label, not before it.
  expect(await sending.evaluate((b) => b.lastElementChild?.getAttribute('data-slot'))).toBe('spinner')
  await expect(sending).toBeDisabled()
  releaseFollow()
  await expect(people.getByRole('button', { name: 'Following' })).toBeVisible()
  await expect(people.locator('[data-slot="spinner"]')).toHaveCount(0)
  // Unfollowing asks first; cancelling keeps the follow.
  let unfollowed = false
  page.on('request', (r) => { if (r.url().endsWith('/api/v1/accounts/3/unfollow')) unfollowed = true })
  await people.getByRole('button', { name: 'Following' }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Unfollow @carol?' })
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toBeHidden()
  await expect(people.getByRole('button', { name: 'Following' })).toBeVisible()
  expect(unfollowed).toBe(false)
  await people.getByRole('button', { name: 'Following' }).click()
  await confirm.getByRole('button', { name: 'Unfollow' }).click()
  await expect(people.getByRole('button', { name: 'Follow' })).toBeVisible()
  expect(unfollowed).toBe(true)
  await expect(page).toHaveURL(/\/search\?q=a$/)
})

test('a follow request found in the results turns into Following once accepted', async ({ page }) => {
  await signedIn(page)
  await page.clock.install()
  const dave = { ...account('4', 'dave@remote.example'), locked: true }
  await page.route('**/api/v2/search**', (r) => {
    const type = new URL(r.request().url()).searchParams.get('type')
    const empty = { accounts: [], hashtags: [], statuses: [] }
    return r.fulfill({ json: type === 'accounts' ? { ...empty, accounts: [dave] } : empty })
  })
  const relationship = (state: 'none' | 'requested' | 'following') => ({
    id: '4', following: state === 'following', requested: state === 'requested',
    followed_by: false, blocking: false, blocked_by: false, muting: false,
    muting_notifications: false, domain_blocking: false, endorsed: false,
    showing_reblogs: true, notifying: false, languages: null, note: '',
  })
  let state: 'none' | 'requested' | 'following' = 'none'
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [relationship(state)] }))
  await page.route('**/api/v1/accounts/4/follow', (r) => {
    state = 'requested'
    return r.fulfill({ json: relationship(state) })
  })

  await page.goto('/search?q=dave')
  // Gone if the page reloads.
  await page.evaluate(() => ((window as unknown as { sameDocument: boolean }).sameDocument = true))
  const people = page.locator('section', { has: page.getByRole('heading', { name: 'People' }) })
  await people.getByRole('button', { name: 'Follow' }).click()
  await expect(people.getByRole('button', { name: 'Requested' })).toBeVisible()
  // A locked account's owner decides when to answer: shown as sent at once,
  // not as still sending.
  await expect(people.locator('[data-follow-request-sent]')).toBeVisible()
  await expect(people.locator('[data-slot="spinner"]')).toHaveCount(0)

  // Still pending at the first check.
  await page.clock.runFor(2_000)
  await expect(people.getByRole('button', { name: 'Requested' })).toBeVisible()

  state = 'following'
  await page.clock.runFor(4_000)
  await expect(people.getByRole('button', { name: 'Following' })).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(true)
})

for (const accepted of [true, false]) {
  test(`a follow request to an unlocked account spins ${accepted ? 'until it is accepted' : 'for thirty seconds at most'}`, async ({ page }) => {
    await signedIn(page)
    await page.clock.install()
    const erin = account('5', 'erin@remote.example')
    await page.route('**/api/v2/search**', (r) => {
      const type = new URL(r.request().url()).searchParams.get('type')
      const empty = { accounts: [], hashtags: [], statuses: [] }
      return r.fulfill({ json: type === 'accounts' ? { ...empty, accounts: [erin] } : empty })
    })
    const relationship = (state: 'none' | 'requested' | 'following') => ({
      id: '5', following: state === 'following', requested: state === 'requested',
      followed_by: false, blocking: false, blocked_by: false, muting: false,
      muting_notifications: false, domain_blocking: false, endorsed: false,
      showing_reblogs: true, notifying: false, languages: null, note: '',
    })
    let state: 'none' | 'requested' | 'following' = 'none'
    await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [relationship(state)] }))
    await page.route('**/api/v1/accounts/5/follow', (r) => {
      state = 'requested'
      return r.fulfill({ json: relationship(state) })
    })

    await page.goto('/search?q=erin')
    const people = page.locator('section', { has: page.getByRole('heading', { name: 'People' }) })
    await people.getByRole('button', { name: 'Follow' }).click()
    // Waiting for erin's server to accept is still part of sending.
    const requested = people.getByRole('button', { name: 'Requested' })
    await expect(requested).toHaveAttribute('aria-busy', 'true')
    await expect(requested.locator('[data-slot="spinner"]')).toBeVisible()
    // It can still be withdrawn meanwhile.
    await expect(requested).toBeEnabled()

    if (accepted) {
      state = 'following'
      await page.clock.runFor(2_000)
      await expect(people.getByRole('button', { name: 'Following' })).toBeVisible()
      await expect(people.locator('[data-slot="spinner"]')).toHaveCount(0)
    } else {
      await page.clock.runFor(30_000)
      await expect(requested).toHaveAttribute('aria-busy', 'false')
      await expect(requested.locator('[data-slot="spinner"]')).toHaveCount(0)
      await expect(requested.locator('[data-follow-request-sent]')).toBeVisible()
    }
  })
}

test('a follower not followed yet can be followed back from the followers list', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  const person = (id: string, acct: string) => ({
    id, username: acct, acct, display_name: acct, note: '', url: `https://example.invalid/@${acct}`,
    avatar: '', avatar_static: '', header: '', header_static: '', followers_count: 0,
    following_count: 0, statuses_count: 0, created_at: '2026-01-01T00:00:00.000Z', emojis: [],
    fields: [], locked: false, bot: false, group: false,
  })
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: person('1', 'alice') }))
  await page.route('**/api/v1/accounts/1/followers**', (r) => r.fulfill({ json: [person('2', 'bob')] }))
  const rel = { id: '2', following: false, requested: false, followed_by: true, blocking: false, blocked_by: false, muting: false, showing_reblogs: true, notifying: false, endorsed: false, note: '', languages: null, domain_blocking: false, muting_notifications: false }
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [rel] }))
  await page.route('**/api/v1/accounts/2/follow', (r) => r.fulfill({ json: { ...rel, following: true } }))

  await page.goto('/@alice/followers')
  await page.getByRole('button', { name: 'Follow back' }).click()
  await expect(page.getByRole('button', { name: 'Following' })).toBeVisible()
})

test('people on this server are listed before people elsewhere', async ({ page }) => {
  await page.route('**/api/v2/search**', (r) => r.fulfill({ json: {
    accounts: [account('5', 'bobby@remote.example'), account('6', 'bob'), account('7', 'bobcat@far.example'), account('8', 'bobo')],
    hashtags: [], statuses: [],
  } }))
  await page.goto('/search?q=bob')
  const people = page.getByRole('heading', { name: 'People' }).locator('..')
  await expect(people.getByRole('link', { name: /@bobo/ })).toBeVisible()
  const handles = (await people.locator('a[href^="/@"] .text-muted-foreground').allTextContents())
    .filter((text) => text.startsWith('@'))
  // Only a remote handle has a server in it (`remote-handles`).
  expect(handles).toEqual(['@bob', '@bobo', '@bobby@remote.example', '@bobcat@far.example'])
})

test('search follows up on what the discovery providers find', async ({ page }) => {
  await signedIn(page)
  const carol = account('3', 'carol@far.example')
  const besides: (string | null)[] = []
  let refreshes = 0
  await page.route('**/api/v2/search**', (r) => {
    const url = new URL(r.request().url())
    const type = url.searchParams.get('type')
    const refreshId = r.request().headers()['mastodon-async-refresh-id'] ?? null
    const empty = { accounts: [], hashtags: [], statuses: [] }
    if (type !== 'accounts') {
      // A post search may ask only the providers that search posts.
      if (type === 'hashtags') besides.push(refreshId)
      else expect(refreshId).toBe('posts')
      return r.fulfill({ json: empty })
    }
    // The follow-up names the refresh and finds what the providers fetched.
    if (refreshId === 'abc') return r.fulfill({ json: { ...empty, accounts: [carol] } })
    return r.fulfill({
      json: empty,
      headers: { 'Mastodon-Async-Refresh': 'id="abc", retry=1' },
    })
  })
  await page.route('**/api/v1_alpha/async_refreshes/abc', (r) => {
    refreshes += 1
    const status = refreshes < 2 ? 'running' : 'finished'
    return r.fulfill({ json: { async_refresh: { id: 'abc', status, result_count: 1 } } })
  })

  await page.goto('/search?q=carol')
  const progress = page.getByRole('list', { name: 'Search progress' })
  await expect(page.getByText('carol@far.example').first()).toBeVisible()
  // All of it answered, there is no progress left to show.
  await expect(progress).toHaveCount(0)
  // Only the account search may ask the providers.
  expect(besides.length).toBeGreaterThan(0)
  expect(besides.every((id) => id === 'none')).toBe(true)
})

test('search adds posts from other servers as they are fetched', async ({ page }) => {
  await signedIn(page)
  let refreshes = 0
  const names: (string | null)[] = []
  const older = { ...remotePost, id: '19', content: '<p>An older post</p>', created_at: '2025-06-01T00:00:00Z' }
  const newer = { ...remotePost, id: '21', content: '<p>A newer post</p>', created_at: '2026-02-01T00:00:00Z' }
  await page.route('**/api/v2/search**', (r) => {
    const empty = { accounts: [], hashtags: [], statuses: [] }
    if (new URL(r.request().url()).searchParams.get('type') !== 'statuses') return r.fulfill({ json: empty })
    const id = r.request().headers()['mastodon-async-refresh-id'] ?? null
    names.push(id)
    if (id === 'def') {
      return r.fulfill({ json: { ...empty, statuses: refreshes < 2 ? [remotePost, older] : [newer, remotePost, older] } })
    }
    return r.fulfill({
      json: { ...empty, statuses: [remotePost] },
      headers: { 'Mastodon-Async-Refresh': 'id="def", retry=1, result_count=0' },
    })
  })
  await page.route('**/api/v1_alpha/async_refreshes/def', (r) => {
    refreshes += 1
    return r.fulfill({ json: { async_refresh: { id: 'def', status: refreshes < 2 ? 'running' : 'finished', result_count: refreshes } } })
  })

  await page.goto('/search?q=post')
  const progress = page.getByRole('list', { name: 'Search progress' })
  await expect(page.getByText('An older post')).toBeVisible()
  await expect(progress).toHaveCount(0)
  const posts = page.getByText(/^(A remote|An older|A newer) post$/)
  // Added below what was already listed, which stays where it was.
  await expect(posts).toHaveText(['A remote post', 'An older post', 'A newer post'])
  expect(names).toEqual(['posts', 'def', 'def'])
})

test('results already listed stay in place as slower parts answer', async ({ page }) => {
  await signedIn(page)
  const release: Record<string, () => void> = {}
  const held = Object.fromEntries(
    ['accounts', 'remote'].map((key) => [key, new Promise<void>((resolve) => (release[key] = resolve))]),
  )
  await page.route('**/api/v2/search**', async (r) => {
    const url = new URL(r.request().url())
    const type = url.searchParams.get('type')
    const empty = { accounts: [], hashtags: [], statuses: [] }
    if (type === 'hashtags') return r.fulfill({ json: { ...empty, hashtags: [{ name: 'bob', url: '', history: [] }] } })
    if (type === 'statuses') return r.fulfill({ json: { ...empty, statuses: [remotePost] } })
    if (url.searchParams.get('resolve') === 'true') {
      await held.remote
      return r.fulfill({ json: { ...empty, accounts: [bob] } })
    }
    await held.accounts
    return r.fulfill({ json: { ...empty, accounts: [account('9', 'bobcat@far.example')] } })
  })

  await page.goto('/search?q=bob@remote.example')
  const progress = page.getByRole('list', { name: 'Search progress' })
  await expect(progress.getByText('Posts · 1 found')).toBeVisible()
  await expect(progress.getByText('Hashtags · 1 found')).toBeVisible()
  // People go above both, so neither shows until this server has answered.
  await expect(page.getByRole('link', { name: '#bob' })).toHaveCount(0)
  await expect(page.getByText('A remote post')).toHaveCount(0)

  release.accounts()
  await expect(page.getByRole('link', { name: '#bob' })).toBeVisible()
  await expect(page.getByText('A remote post')).toBeVisible()
  const people = page.getByRole('heading', { name: 'People' }).locator('..')
  const handles = people.locator('a[href^="/@"] .text-muted-foreground').filter({ hasText: /^@/ })
  await expect(handles).toHaveText(['@bobcat@far.example'])

  release.remote()
  await expect(handles).toHaveText(['@bobcat@far.example', '@bob@remote.example'])
})

test.describe('in Korean', () => {
  test.use({ locale: 'ko-KR' })

  test('search progress is translated, with nothing found and with something', async ({ page }) => {
    await signedIn(page)
    await page.route('**/api/v2/search**', (r) => {
      const type = new URL(r.request().url()).searchParams.get('type')
      // Never answered, so that the progress stays.
      if (type === 'hashtags') return
      return r.fulfill({ json: { accounts: [], hashtags: [], statuses: type === 'statuses' ? [remotePost] : [] } })
    })
    await page.goto('/search?q=bob')
    const progress = page.getByRole('list', { name: '검색 진행 상황' })
    await expect(progress.getByText('localhost 사람들 · 결과 없음')).toBeVisible()
    await expect(progress.getByText(' · 1개 찾음')).toBeVisible()
  })
})

// On a phone Search has Explore's place in the tab bar while nothing trends,
// so it is where a new member looks for people. With no suggestions yet, the
// directory's people whom they do not follow take their place.
test('search offers people to follow before anything is searched for', async ({ page }) => {
  await signedIn(page)
  const mira = { ...account('6', 'mira'), last_status_at: '2026-01-01' }
  const nori = { ...account('7', 'nori'), last_status_at: '2026-01-01' }
  const mentioner = { ...account('8', 'mentioner'), last_status_at: '2026-01-01' }
  await page.route('**/api/v2/suggestions**', (r) => r.fulfill({ json: [] }))
  // Only `has_posts` has the server leave out those with nothing of their own
  // to read.
  await page.route('**/api/v1/directory**', (r) => {
    const own = new URL(r.request().url()).searchParams.get('has_posts') === 'true'
    return r.fulfill({ json: own ? [mira, nori] : [mira, nori, mentioner] })
  })
  await page.route('**/api/v1/accounts/relationships**', (r) =>
    r.fulfill({ json: [
      { id: '6', following: false, requested: false }, { id: '7', following: true, requested: false },
    ] }))
  await page.route('**/search', async (route) => {
    const response = await route.fetch()
    const body = (await response.text()).replace('</head>', '<meta name="directory-has-people" content="true" /></head>')
    await route.fulfill({ response, body })
  })
  await page.goto('/search')
  await expect(page.getByRole('heading', { name: 'Who to follow' })).toBeVisible()
  await expect(page.getByRole('link', { name: /mira/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Follow', exact: true })).toHaveCount(1)
  await expect(page.getByRole('link', { name: /nori|mentioner/ })).toHaveCount(0)
})

// The tabs of the page, one for each kind of result, which go on through all
// of it. The first has some of each.
const tabs = (page: import('@playwright/test').Page) => page.getByRole('navigation', { name: 'Search results' })
const onTab = (page: import('@playwright/test').Page, name: string) =>
  expect(tabs(page).getByRole('link', { name })).toHaveAttribute('aria-current', 'page')
const toEnd = async (page: import('@playwright/test').Page) => {
  await expect(async () => {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    // Not that of a tab drawn beside the open one.
    await expect(page.getByText('End', { exact: true }).and(page.locator(':not([inert] *)'))).toBeVisible({ timeout: 500 })
  }).toPass()
}
// Ids that hold a time, as Mastodon's do, so many milliseconds into it.
const at = (ms: number, sequence = 0) => String((BigInt(Date.UTC(2026, 0, 1) + ms) << 16n) + BigInt(sequence))
const found = { accounts: [] as object[], hashtags: [] as object[], statuses: [] as object[] }

// 45 people and hashtags, by `offset`, and 45 posts, by `max_id` read to the
// second, as with Elasticsearch, two of them in each second.
async function plenty(page: import('@playwright/test').Page) {
  const people = Array.from({ length: 45 }, (_, i) => account(String(100 + i), `bird${i}`))
  const tags = Array.from({ length: 45 }, (_, i) => ({ id: String(i), name: `bird${i}`, url: '', history: [] }))
  const posts = Array.from({ length: 45 }, (_, i) => ({
    ...remotePost, id: at((45 - i) * 500), content: `<p>bird post ${i}.</p>`,
  }))
  const asked: URLSearchParams[] = []
  await page.route('**/api/v2/search**', (r) => {
    const params = new URL(r.request().url()).searchParams
    asked.push(params)
    const limit = Number(params.get('limit'))
    const offset = Number(params.get('offset') ?? 0)
    const type = params.get('type')
    if (type === 'accounts') return r.fulfill({ json: { ...found, accounts: people.slice(offset, offset + limit) } })
    if (type === 'hashtags') return r.fulfill({ json: { ...found, hashtags: tags.slice(offset, offset + limit) } })
    const max = params.get('max_id')
    const second = (id: string) => (BigInt(id) >> 16n) / 1000n
    const older = max ? posts.filter((post) => second(post.id) < second(max)) : posts
    return r.fulfill({ json: { ...found, statuses: older.slice(0, limit) } })
  })
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
  return asked
}

test('the first tab has a few of each kind, and leads to all of it', async ({ page }) => {
  await signedIn(page)
  const asked = await plenty(page)
  await page.goto('/search?q=bird')
  await onTab(page, 'All')
  const people = page.locator('section', { has: page.getByRole('heading', { name: 'People' }) })
  await expect(people.locator('a[href^="/@"]')).toHaveCount(5)
  await people.getByRole('link', { name: 'View all' }).click()
  await expect(page).toHaveURL(/\/search\?q=bird&type=accounts$/)
  await onTab(page, 'People')
  await expect(page.getByRole('link', { name: /@bird19$/ })).toBeAttached()

  // Back at the first tab, what it had found is there still.
  const before = asked.filter((params) => params.get('type') === 'hashtags').length
  await page.goBack()
  await onTab(page, 'All')
  await expect(people.locator('a[href^="/@"]')).toHaveCount(5)
  expect(asked.filter((params) => params.get('type') === 'hashtags').length).toBe(before)
})

test('a kind with no more than the first tab lists has no way to more', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/v2/search**', (r) => {
    const type = new URL(r.request().url()).searchParams.get('type')
    return r.fulfill({ json: type === 'accounts' ? { ...found, accounts: [account('9', 'bird')] } : found })
  })
  await page.goto('/search?q=bird')
  await expect(page.getByRole('heading', { name: 'People' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'View all' })).toHaveCount(0)
})

test('each tab goes on to the end, with nothing twice and nothing left out', async ({ page }) => {
  await signedIn(page)
  await plenty(page)
  const all = Array.from({ length: 45 }, (_, i) => i)

  await page.goto('/search?q=bird&type=accounts')
  await onTab(page, 'People')
  await toEnd(page)
  const people = page.locator('.timeline-place:not([data-beside]) a[href^="/@bird"]')
  expect(await people.evaluateAll((links) => links.map((link) => link.getAttribute('href')))).toEqual(all.map((i) => `/@bird${i}`))

  await tabs(page).getByRole('link', { name: 'Hashtags' }).click()
  await expect(page).toHaveURL(/type=hashtags$/)
  await onTab(page, 'Hashtags')
  await toEnd(page)
  const tags = page.locator('.timeline-place:not([data-beside]) a[href^="/tags/bird"]')
  expect(await tags.evaluateAll((links) => links.map((link) => link.getAttribute('href')))).toEqual(all.map((i) => `/tags/bird${i}`))

  await tabs(page).getByRole('link', { name: 'Posts' }).click()
  await expect(page).toHaveURL(/type=statuses$/)
  await onTab(page, 'Posts')
  await toEnd(page)
  await expect(page.getByText(/^bird post \d+\.$/)).toHaveText(all.map((i) => `bird post ${i}.`))
})

// As by dragging the scrollbar, which no pointer or key event tells of.
test('a tab just opened stays where it is scrolled to as more arrives', async ({ page }) => {
  await signedIn(page)
  await plenty(page)
  // The first page's end is near enough to the window that the second is asked
  // for at once. It is held until the reader has scrolled, or the end they
  // scroll to may already be the second's.
  let arrive = () => {}
  const scrolled = new Promise<void>((resolve) => { arrive = resolve })
  await page.route(/\/api\/v2\/search\?(?=.*type=hashtags)(?=.*offset=20)/, async (r) => {
    await scrolled
    await r.fallback()
  })
  await page.goto('/search?q=bird&type=accounts')
  await toEnd(page)
  await tabs(page).getByRole('link', { name: 'Hashtags' }).click()
  await onTab(page, 'Hashtags')
  const tag = (i: number) => page.locator(`.timeline-place:not([data-beside]) a[href="/tags/bird${i}"]`)
  await expect(tag(19)).toBeAttached()
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect(tag(19)).toBeInViewport()
  await expect(tag(39)).toHaveCount(0)
  arrive()
  await expect(tag(39)).toBeAttached()
  await expect(tag(19)).toBeInViewport()
})

// The account a whole handle names comes first without counting, so the
// server's second page would otherwise start one too late.
test('the people after a whole handle are all there', async ({ page }) => {
  await signedIn(page)
  const ranked = Array.from({ length: 30 }, (_, i) => account(String(100 + i), `bob${i}@remote.example`))
  await page.route('**/api/v2/search**', (r) => {
    const params = new URL(r.request().url()).searchParams
    const offset = Number(params.get('offset') ?? 0)
    const accounts = offset === 0 ? [bob, ...ranked.slice(0, 19)] : ranked.slice(offset, offset + 20)
    return r.fulfill({ json: params.get('type') === 'accounts' ? { ...found, accounts } : found })
  })
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
  await page.goto('/search?q=bob@remote.example&type=accounts')
  await toEnd(page)
  await expect(page.locator('.timeline-place:not([data-beside]) a[href^="/@bob"]')).toHaveCount(31)
})

test('a visitor gets as many as the server gives at once, and is told how to get more', async ({ page }) => {
  const asked = await plenty(page)
  await page.goto('/search?q=bird&type=accounts')
  await onTab(page, 'People')
  await expect(tabs(page).getByRole('link', { name: 'Posts' })).toHaveCount(0)
  await expect(page.locator('.timeline-place:not([data-beside]) a[href^="/@bird"]')).toHaveCount(40)
  await expect(page.getByText('Sign in to see more results.')).toBeAttached()
  await expect(page.getByText('End', { exact: true })).toHaveCount(0)
  // Only a member may ask for a page past the first.
  expect(asked.some((params) => params.has('offset'))).toBe(false)
})

test('a tab with nothing in it says so', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/v2/search**', (r) => r.fulfill({ json: found }))
  await page.goto('/search?q=nobody&type=accounts')
  await expect(page.getByText('No results for “nobody”.')).toBeVisible()
})

test.describe('on an iPhone', () => {
  test.use({
    viewport: { width: 390, height: 844 }, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  })

  test('the tabs of a search are gone along as the timelines are', async ({ page }) => {
    await signedIn(page)
    await plenty(page)
    const slide = (to: number) =>
      page.locator('.timeline-scroller').evaluate((el, to) => el.scrollTo({ left: to * el.clientWidth, behavior: 'smooth' }), to)
    await page.goto('/search?q=bird')
    await expect(page.getByRole('heading', { name: 'People' })).toBeVisible()
    await slide(1)
    await expect(page).toHaveURL(/\/search\?q=bird&type=accounts$/)
    await onTab(page, 'People')
    // All, now beside it, has them too.
    await expect(page.locator('.timeline-place:not([data-beside])').getByRole('link', { name: /@bird0$/ })).toBeInViewport()
    await slide(0)
    await expect(page).toHaveURL(/\/search\?q=bird$/)
    await onTab(page, 'All')
  })
})
