import { expect, test, type Page } from '@playwright/test'

// A new member's first home timeline is empty, and on a phone there is no
// sidebar of suggestions beside it: the timeline itself offers people to
// follow, with what people here are posting under them, and once one is
// followed, the posts they brought.
const post = (id: string, account: ReturnType<typeof acct>, text: string) => ({
  id, account, content: `<p>${text}</p>`, created_at: '2026-01-01T00:00:00Z',
  in_reply_to_id: null, in_reply_to_account_id: null, sensitive: false, spoiler_text: '',
  visibility: 'public', language: 'en', uri: `https://example.invalid/${id}`, url: `https://example.invalid/@${account.username}/${id}`,
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
  media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
})
const acct = (id: string, username: string, name: string, note = '') => ({
  id, username, acct: username, display_name: name, note,
  url: `https://example.invalid/@${username}`, uri: `https://example.invalid/users/${username}`,
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 3, following_count: 0, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
})

test.use({ viewport: { width: 375, height: 812 } })

test('an empty home timeline suggests people to follow, then shows their posts', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  const mira = acct('6', 'mira', 'Mira')
  let followed = false
  await page.route('**/api/v2/instance', (r) =>
    r.fulfill({
      json: {
        domain: 'example.invalid', title: 'Example', version: '4.5.0', source_url: '', description: '',
        usage: { users: { active_month: 1 } }, thumbnail: { url: '' }, languages: ['en'],
        configuration: {
          urls: {}, accounts: {}, statuses: {}, media_attachments: {}, polls: {}, translation: { enabled: false },
          timelines_access: { live_feeds: { local: 'authenticated', remote: 'authenticated' } },
        },
        registrations: { enabled: false, approval_required: false }, contact: { email: '' }, rules: [],
      },
    }))
  await page.route('**/api/v1/timelines/home**', (r) =>
    r.fulfill({ json: followed ? [post('100', mira, 'hello from mira.')] : [] }))
  await page.route('**/api/v1/timelines/public**', (r) =>
    r.fulfill({
      json: new URL(r.request().url()).searchParams.get('local') === 'true' && !new URL(r.request().url()).searchParams.get('max_id')
        ? [post('90', acct('7', 'nori', 'Nori'), 'first post on this server.')]
        : [],
    }))
  await page.route('**/api/v2/suggestions**', (r) =>
    r.fulfill({ json: followed ? [] : [{ source: 'staff', sources: ['featured'], account: mira }] }))
  await page.route('**/api/v1/accounts/relationships**', (r) =>
    r.fulfill({ json: [{ id: '6', following: followed, followed_by: false, requested: false }] }))
  await page.route('**/api/v1/accounts/6/follow', (r) => {
    followed = true
    return r.fulfill({ json: { id: '6', following: true, followed_by: false, requested: false } })
  })

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Your timeline is empty' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Mira/ })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'What people here are posting' })).toBeVisible()
  await expect(page.getByText('first post on this server.')).toBeVisible()
  await page.screenshot({ path: 'test-results/home-welcome-phone.png', fullPage: true })

  await page.getByRole('button', { name: 'Follow', exact: true }).click()
  await page.getByRole('button', { name: 'Show posts from the people you followed' }).click()
  await expect(page.getByText('hello from mira.')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Your timeline is empty' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'What people here are posting' })).toHaveCount(0)
})

// Following one person must not empty the page of ways to find more: a short
// list comes after the first posts until a few people are followed.
for (const [following, shown] of [[1, 1], [5, 0]] as const) {
  test(`a member following ${following} is ${shown ? '' : 'not '}offered more among their posts`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
      localStorage.setItem('eunha:active-account', '1')
    })
    await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
      r.fulfill({ json: { ...acct('1', 'alice', 'Alice'), following_count: following, source: { privacy: 'public' } } }))
    const mira = acct('6', 'mira', 'Mira')
    await page.route('**/api/v1/timelines/home**', (r) =>
      r.fulfill({ json: new URL(r.request().url()).searchParams.get('max_id') ? [] : [post('100', mira, 'hello from mira.')] }))
    await page.route('**/api/v2/suggestions**', (r) =>
      r.fulfill({ json: [{ source: 'staff', sources: ['featured'], account: acct('7', 'nori', 'Nori') }] }))
    await page.route('**/api/v1/accounts/relationships**', (r) =>
      r.fulfill({ json: [{ id: '7', following: false, followed_by: false, requested: false }] }))
    const me = page.waitForResponse('**/api/v1/accounts/verify_credentials**')
    await page.goto('/')
    await me
    await expect(page.getByText('hello from mira.')).toBeVisible()
    if (!shown) await page.waitForTimeout(500)
    await expect(page.getByRole('heading', { name: 'Who to follow' })).toHaveCount(shown)
    await expect(page.getByRole('link', { name: /Nori/ })).toHaveCount(shown)
  })
}

const signedIn = (page: Page) =>
  page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })

test('those suggested say who they are, and are followed one by one', async ({ page }) => {
  await signedIn(page)
  const followed: string[] = []
  const relationship = (id: string) => ({ id, following: followed.includes(id), followed_by: false, requested: false })
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/suggestions**', (r) =>
    r.fulfill({
      json: [acct('6', 'mira', 'Mira', '<p>Paints birds.</p><p>And boats.</p>'), acct('7', 'nori', 'Nori')]
        .map((account) => ({ source: 'staff', sources: ['featured'], account })),
    }))
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: ['6', '7'].map(relationship) }))
  await page.route('**/api/v1/accounts/*/follow', (r) => {
    const id = new URL(r.request().url()).pathname.split('/').at(-2)!
    followed.push(id)
    return r.fulfill({ json: relationship(id) })
  })
  await page.goto('/')
  await expect(page.getByText('Paints birds. And boats.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Follow everyone below' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Follow', exact: true }).first().click()
  await expect(page.getByRole('button', { name: 'Show posts from the people you followed' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Following', exact: true })).toHaveCount(1)
  expect(followed).toEqual(['6'])
})

test('a server with nobody to suggest leads somewhere', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/suggestions**', (r) => r.fulfill({ json: [] }))
  await page.goto('/')
  await expect(page.getByText('you can follow people on other sites too')).toBeVisible()
  await page.getByRole('button', { name: 'Write your first post' }).click()
  const composer = page.getByRole('region', { name: 'New post' })
  await expect(composer.getByRole('textbox')).toBeVisible()
  await composer.getByRole('button', { name: 'Close' }).click()
  await expect(composer).toHaveCount(0)
  await page.getByRole('link', { name: 'Find people' }).click()
  await expect(page).toHaveURL(/\/search$/)
})

test('the local timeline introduces who has just joined', async ({ page }) => {
  await signedIn(page)
  await page.route((url) => url.pathname === '/local', async (r) => {
    const response = await r.fetch()
    const body = (await response.text()).replace('</head>', '<meta name="directory-has-people" content="true" /></head>')
    await r.fulfill({ response, body })
  })
  const today = new Date().toISOString()
  const people = [
    { ...acct('8', 'wren', 'Wren', '<p>New to all this.</p>'), created_at: today },
    { ...acct('9', 'known', 'Known'), created_at: today },
    acct('6', 'mira', 'Mira'),
  ]
  await page.route('**/api/v1/directory**', (r) => r.fulfill({ json: people }))
  await page.route('**/api/v1/accounts/relationships**', (r) =>
    r.fulfill({ json: people.map(({ id }) => ({ id, following: id === '9', followed_by: false, requested: false })) }))
  await page.route('**/api/v1/timelines/public**', (r) =>
    r.fulfill({ json: new URL(r.request().url()).searchParams.get('max_id') ? [] : [post('90', acct('7', 'nori', 'Nori'), 'hello.')] }))
  await page.goto('/local')
  const introduced = page.getByRole('region', { name: 'New here, say hello' })
  await expect(introduced.getByRole('link', { name: /Wren/ })).toBeVisible()
  await expect(introduced.getByText('New to all this.')).toBeVisible()
  // Neither someone already followed nor someone here since long ago.
  await expect(introduced.getByRole('link')).toHaveCount(1)
  // The whole row leads to the profile, but for the button on it.
  let followed = false
  await page.route('**/api/v1/accounts/8/follow', (r) => {
    followed = true
    return r.fulfill({ json: { id: '8', following: true, followed_by: false, requested: false } })
  })
  await introduced.getByRole('button', { name: 'Follow', exact: true }).click()
  await expect(introduced.getByRole('button', { name: 'Following', exact: true })).toBeVisible()
  expect(followed).toBe(true)
  await expect(page).toHaveURL(/\/local$/)
  const bio = (await introduced.getByText('New to all this.').boundingBox())!
  await page.mouse.click(bio.x + 5, bio.y + bio.height / 2)
  await expect(page).toHaveURL(/\/@wren$/)
})

const localOpen = (page: Page) =>
  page.route('**/api/v2/instance', (r) =>
    r.fulfill({
      json: {
        domain: 'example.invalid', title: 'Example', registrations: { enabled: false },
        configuration: { timelines_access: { live_feeds: { local: 'authenticated', remote: 'authenticated' } } },
      },
    }))

// A member's first post takes the empty timeline's place, and must not leave
// them alone with it.
for (const [following, goesOn] of [[0, true], [5, false]] as const) {
  test(`the home timeline of a member following ${following} ${goesOn ? 'goes on with' : 'ends without'} the local one`, async ({ page }) => {
    await signedIn(page)
    await localOpen(page)
    const alice = acct('1', 'alice', 'Alice')
    const own = post('100', alice, 'my first post.')
    await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
      r.fulfill({ json: { ...alice, following_count: following, source: { privacy: 'public' } } }))
    await page.route('**/api/v2/suggestions**', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/v1/timelines/home**', (r) =>
      r.fulfill({ json: new URL(r.request().url()).searchParams.get('max_id') ? [] : [own] }))
    // The first page is all above already; what follows is not.
    await page.route('**/api/v1/timelines/public**', (r) => {
      const max = new URL(r.request().url()).searchParams.get('max_id')
      return r.fulfill({ json: !max ? [own] : max === '100' ? [post('90', acct('7', 'nori', 'Nori'), 'hello from nori.')] : [] })
    })
    await page.goto('/')
    await expect(page.getByText('End', { exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'What people here are posting' })).toHaveCount(goesOn ? 1 : 0)
    await expect(page.getByText('hello from nori.')).toHaveCount(goesOn ? 1 : 0)
    await expect(page.getByText('my first post.')).toHaveCount(1)
    await expect(page.getByText('End', { exact: true })).toHaveCount(1)
    await page.screenshot({ path: `test-results/home-goes-on-${following}.png` })
  })
}

test('with no other local posts, the home timeline just ends', async ({ page }) => {
  await signedIn(page)
  await localOpen(page)
  const alice = acct('1', 'alice', 'Alice')
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...alice, following_count: 0, source: { privacy: 'public' } } }))
  await page.route('**/api/v2/suggestions**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/timelines/**', (r) =>
    r.fulfill({ json: new URL(r.request().url()).searchParams.get('max_id') ? [] : [post('100', alice, 'my first post.')] }))
  // Asked for, so that its having nothing more is why it is not shown.
  const asked = page.waitForRequest((r) => r.url().includes('/timelines/public') && r.url().includes('max_id'))
  await page.goto('/')
  await asked
  await expect(page.getByText('End', { exact: true })).toBeVisible()
  await expect(page.getByText('my first post.')).toHaveCount(1)
  await expect(page.getByRole('heading', { name: 'What people here are posting' })).toHaveCount(0)
})
