import { expect, test } from '@playwright/test'

const bob = {
  id: '3',
  username: 'bob',
  acct: 'bob',
  display_name: 'Bob',
  note: '',
  url: 'https://example.invalid/@bob',
  uri: 'https://example.invalid/users/bob',
  avatar: '',
  avatar_static: '',
  header: '',
  header_static: '',
  followers_count: 0,
  following_count: 0,
  statuses_count: 0,
  created_at: '2026-01-01T00:00:00.000Z',
  last_status_at: null,
  emojis: [],
  fields: [],
  locked: false,
  bot: false,
  group: false,
}

// Coming back to Notifications from the sidebar should show what was there a
// moment ago while the fresh request is out, as the timelines do, rather than
// blanking the column to "Loading…".
test('notifications show what they held last while reloading', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/markers', r => r.fulfill({ json: {} }))
  await page.route('**/api/v1/timelines/**', r => r.fulfill({ json: [] }))
  await page.route('**/api/v1/invites', r => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications**', r =>
    r.fulfill({ json: [{ id: '42', type: 'follow', created_at: '2026-01-01T00:00:00.000Z', account: bob }] }),
  )
  await page.route('**/api/v1/notifications/unread_count**', r => r.fulfill({ json: { count: 0 } }))

  await page.goto('/notifications')
  await expect(page.getByText('followed you')).toBeVisible()

  await page.locator('aside').getByRole('link', { name: 'Home', exact: true }).first().click()
  await expect(page).not.toHaveURL(/\/notifications$/)
  await expect(page.getByText('followed you')).toHaveCount(0)

  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/v1/notifications?**', async r => {
    await held
    await r.fulfill({ json: [] })
  })
  const refetch = page.waitForRequest('**/api/v1/notifications?**')
  await page.locator('aside').getByRole('link', { name: 'Notifications' }).first().click()
  await refetch
  await expect(page.getByText('followed you')).toBeVisible()
  await expect(page.getByText('Loading…')).toHaveCount(0)
  release()
  await expect(page.getByText('No notifications yet.')).toBeVisible()
})

// Mastodon's `notification.quoted_update`.
test('a quoted post’s edit is named as one', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/markers', r => r.fulfill({ json: {} }))
  await page.route('**/api/v1/timelines/**', r => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications**', r => r.fulfill({ json: [{
    id: '43', type: 'quoted_update', created_at: '2026-01-01T00:00:00.000Z', account: bob,
    status: {
      id: '9', account: bob, content: '<p>Edited words</p>', created_at: '2026-01-01T00:00:00.000Z',
      sensitive: false, spoiler_text: '', visibility: 'public', language: 'en', uri: '', url: '',
      replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: '2026-01-02T00:00:00.000Z',
      media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
    },
  }] }))
  await page.route('**/api/v1/notifications/unread_count**', r => r.fulfill({ json: { count: 0 } }))
  await page.goto('/notifications')
  await expect(page.getByText('edited a post you have quoted')).toBeVisible()
  await expect(page.getByText('quoted_update')).toHaveCount(0)
})

// The server tells whoever a post mentions of these with a `status`.
test('a reply to and a quote of a post that mentions you are named as such', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    localStorage.setItem('eunha:me-id', '1')
  })
  const post = (id: string, content: string, more: object = {}) => ({
    id, account: bob, content: `<p>${content}</p>`, created_at: '2026-01-01T00:00:00.000Z',
    sensitive: false, spoiler_text: '', visibility: 'public', language: 'en', uri: '', url: '',
    replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
    media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null, ...more,
  })
  const quoted = post('5', 'Look', { mentions: [{ id: '1', username: 'alice', acct: 'alice', url: '' }] })
  const told = (id: string, status: object) => ({
    id, type: 'status', created_at: '2026-01-01T00:00:00.000Z', account: bob, status,
  })
  await page.route('**/api/v1/markers', r => r.fulfill({ json: {} }))
  await page.route('**/api/v1/timelines/**', r => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications**', r => r.fulfill({ json: [
    told('46', post('9', 'An answer', { in_reply_to_id: '5', in_reply_to_account_id: '77' })),
    told('45', post('8', 'Look at this', { quote: { state: 'accepted', quoted_status: quoted } })),
    told('44', post('7', 'News')),
  ] }))
  await page.route('**/api/v1/notifications/unread_count**', r => r.fulfill({ json: { count: 0 } }))
  await page.goto('/notifications')
  await expect(page.getByText('replied to a post you’re mentioned in')).toBeVisible()
  await expect(page.getByText('quoted a post you’re mentioned in')).toBeVisible()
  await expect(page.getByText('just posted')).toHaveCount(1)
})

// Back-to-back notifications of the same kind read as one: boosts and
// favourites of the same post, and follows from anyone.
test('neighbouring notifications of a kind are merged into one', async ({ page }) => {
  const person = (id: string, name: string) => ({
    ...bob, id, username: name.toLowerCase(), acct: name.toLowerCase(), display_name: name,
  })
  const post = (id: string, text: string) => ({
    id, account: person('1', 'Alice'), content: `<p>${text}</p>`, created_at: '2026-01-01T00:00:00.000Z',
    sensitive: false, spoiler_text: '', visibility: 'public', language: 'en', uri: '', url: '',
    replies_count: 0, reblogs_count: 2, favourites_count: 0, edited_at: null,
    media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
  })
  const at = '2026-01-01T00:00:00.000Z'
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  let marked: unknown = null
  await page.route('**/api/v1/markers', async r => {
    if (r.request().method() === 'POST') marked = r.request().postDataJSON()
    await r.fulfill({ json: {} })
  })
  await page.route('**/api/v1/timelines/**', r => r.fulfill({ json: [] }))
  await page.route('**/api/v1/invites', r => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications**', r => r.fulfill({ json: [
    { id: '60', type: 'reblog', created_at: at, account: person('11', 'Carol'), status: post('9', 'Boosted twice') },
    { id: '59', type: 'reblog', created_at: at, account: person('3', 'Bob'), status: post('9', 'Boosted twice') },
    { id: '58', type: 'reblog', created_at: at, account: person('12', 'Erin'), status: post('8', 'Boosted once') },
    { id: '57', type: 'follow', created_at: at, account: person('13', 'Dave') },
    { id: '56', type: 'follow', created_at: at, account: person('14', 'Frank') },
    { id: '55', type: 'follow', created_at: at, account: person('15', 'Grace') },
  ] }))
  await page.route('**/api/v1/notifications/unread_count**', r => r.fulfill({ json: { count: 0 } }))

  await page.goto('/notifications')
  await expect(page.getByText('Carol and Bob reposted your post')).toBeVisible()
  await expect(page.getByText('Boosted twice')).toHaveCount(1)
  // Another post's boost stays apart.
  await expect(page.getByText('Erin reposted your post')).toBeVisible()
  await expect(page.getByText('Dave and 2 others followed you')).toBeVisible()
  // The read marker still goes to the newest notification.
  await expect.poll(() => marked).toEqual({ notifications: { last_read_id: '60' } })
})

test('Mentions has only what people say to the member, and reads nothing else', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  const marked: unknown[] = []
  await page.route('**/api/v1/markers', async r => {
    if (r.request().method() === 'POST') marked.push(r.request().postDataJSON())
    await r.fulfill({ json: {} })
  })
  await page.route('**/api/v1/timelines/**', r => r.fulfill({ json: [] }))
  const follow = { id: '42', type: 'follow', created_at: '2026-01-01T00:00:00.000Z', account: bob }
  const mention = {
    id: '43', type: 'mention', created_at: '2026-01-01T00:00:00.000Z', account: bob,
    status: {
      id: '9', account: bob, content: '<p>Hello there</p>', created_at: '2026-01-01T00:00:00.000Z',
      sensitive: false, spoiler_text: '', visibility: 'public', language: 'en', uri: '', url: '',
      replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
      media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
    },
  }
  await page.route('**/api/v1/notifications**', r => {
    const types = new URL(r.request().url()).searchParams.getAll('types[]')
    if (types.length) expect(types).toEqual(['mention', 'quote'])
    return r.fulfill({ json: types.length ? [mention] : [mention, follow] })
  })
  await page.route('**/api/v1/notifications/unread_count**', r => r.fulfill({ json: { count: 2 } }))

  await page.goto('/notifications/mentions')
  await expect(page.getByText('Hello there')).toBeVisible()
  await expect(page.getByText('followed you')).toHaveCount(0)
  expect(marked).toEqual([])

  await page.locator('.page-frame').getByRole('link', { name: 'All', exact: true }).click()
  await expect(page).toHaveURL(/\/notifications$/)
  await expect(page.getByText('followed you')).toBeVisible()
  await expect.poll(() => marked).toEqual([{ notifications: { last_read_id: '43' } }])
})

// Notifications read as one open a page naming everyone in them, who may be
// more than the entry had: it has only those of the pages loaded so far.
test('a group of notifications opens the list of everyone in it', async ({ page }) => {
  const person = (id: string, name: string) => ({
    ...bob, id, username: name.toLowerCase(), acct: name.toLowerCase(), display_name: name,
  })
  const at = (hour: number) => `2026-01-02T${String(hour).padStart(2, '0')}:00:00.000Z`
  const post = (id: string, text: string) => ({
    id, account: person('1', 'Alice'), content: `<p>${text}</p>`, created_at: '2026-01-01T00:00:00.000Z',
    sensitive: false, spoiler_text: '', visibility: 'public', language: 'en', uri: '', url: '',
    replies_count: 0, reblogs_count: 0, favourites_count: 2, edited_at: null,
    media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
  })
  const all = [
    { id: '60', type: 'follow', created_at: at(20), account: person('13', 'Dave') },
    { id: '59', type: 'favourite', created_at: at(19), account: person('11', 'Carol'), status: post('9', 'Liked twice') },
    { id: '58', type: 'follow', created_at: at(18), account: person('14', 'Frank') },
    { id: '57', type: 'favourite', created_at: at(17), account: person('12', 'Erin'), status: post('8', 'Liked once') },
    { id: '56', type: 'favourite', created_at: at(16), account: person('3', 'Bob'), status: post('9', 'Liked twice') },
    { id: '55', type: 'follow', created_at: at(15), account: person('15', 'Grace') },
    // Too long before Dave to be told of with them.
    { id: '54', type: 'follow', created_at: at(2), account: person('16', 'Heidi') },
  ]
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/markers', r => r.fulfill({ json: {} }))
  await page.route('**/api/v1/timelines/**', r => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/relationships**', r => r.fulfill({
    json: new URL(r.request().url()).searchParams.getAll('id[]').map(id => ({ id, following: false, followed_by: true })),
  }))
  await page.route('**/api/v1/notifications**', r => {
    const query = new URL(r.request().url()).searchParams
    const types = query.getAll('types[]')
    const before = Number(query.get('max_id') ?? Infinity)
    const found = all.filter(n => Number(n.id) < before && (!types.length || types.includes(n.type)))
    // Two to a page, where one kind is asked for.
    return r.fulfill({ json: found.slice(0, types.length ? 2 : 5) })
  })
  await page.route('**/api/v1/notifications/*', r => {
    const found = all.find(n => r.request().url().endsWith(`/${n.id}`))
    return found ? r.fulfill({ json: found }) : r.fallback()
  })
  await page.route('**/api/v1/notifications/unread_count**', r => r.fulfill({ json: { count: 0 } }))

  const frame = page.locator('.page-frame')
  const opens = (name: string) => frame.getByRole('link', { name: new RegExp(name) })
  await page.goto('/notifications')
  await page.getByRole('link', { name: 'See everyone' }).first().click()
  await expect(page).toHaveURL(/\/notifications\/groups\/60$/)
  await expect(page.getByRole('heading', { name: 'New followers' })).toBeVisible()
  for (const name of ['Dave', 'Frank', 'Grace']) await expect(opens(name)).toBeVisible()
  await expect(opens('Heidi')).toHaveCount(0)
  await expect(opens('Carol')).toHaveCount(0)
  await expect(frame.getByRole('button', { name: /follow back/i })).toHaveCount(3)

  // The address is enough by itself.
  await page.reload()
  await expect(page.getByRole('heading', { name: 'New followers' })).toBeVisible()
  await expect(opens('Grace')).toBeVisible()

  // Those who liked a post are listed under it, and nobody who liked another.
  await page.goto('/notifications')
  // By its corner: over its middle, wherever the words fall, is the link to the post.
  await page.getByRole('link', { name: 'See everyone' }).nth(1).click({ position: { x: 4, y: 4 } })
  await expect(page.getByRole('heading', { name: 'Likes' })).toBeVisible()
  await expect(page.getByText('Liked twice')).toBeVisible()
  await expect(opens('Carol')).toBeVisible()
  await expect(opens('Bob')).toBeVisible()
  await expect(opens('Erin')).toHaveCount(0)

  // A person named in the line still opens their profile.
  await page.goto('/notifications')
  await page.getByRole('link', { name: 'Dave', exact: true }).last().click()
  await expect(page).toHaveURL(/\/@dave$/)
})

// What was done to a post is the news here, not its pictures, which the same
// post would otherwise draw in full again for each kind of notification.
test('media in notifications is one thumbnail that opens the viewer, and all of it in a mention', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  const at = '2026-01-01T00:00:00.000Z'
  const carol = { ...bob, id: '4', username: 'carol', acct: 'carol', display_name: 'Carol' }
  const image = (id: string) => ({
    id, type: 'image', url: `/media/${id}.svg`, preview_url: `/media/${id}.svg`, remote_url: null,
    description: `Picture ${id}`, blurhash: null, meta: { original: { width: 1200, height: 900 } },
  })
  const post = (id: string, text: string, more: object = {}) => ({
    id, account: bob, content: `<p>${text}</p>`, created_at: at,
    sensitive: false, spoiler_text: '', visibility: 'public', language: 'en', uri: '', url: '',
    replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
    media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null, ...more,
  })
  const pictures = post('9', 'Three pictures', { media_attachments: [image('a'), image('b'), image('c')] })
  const told = (id: string, type: string, account: object, status: object) => ({ id, type, created_at: at, account, status })
  await page.route('**/media/*.svg', r => r.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="teal"/></svg>',
  }))
  await page.route('**/api/v1/markers', r => r.fulfill({ json: {} }))
  await page.route('**/api/v1/timelines/**', r => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications**', r => r.fulfill({ json: [
    told('60', 'favourite', bob, pictures),
    told('59', 'favourite', carol, pictures),
    told('58', 'reblog', bob, pictures),
    told('57', 'mention', bob, post('8', 'Look away', { sensitive: true, media_attachments: [image('d')] })),
    told('56', 'quote', bob, post('7', 'Quoting', {
      quote: { state: 'accepted', quoted_status: post('6', 'Quoted words', { media_attachments: [image('e')] }) },
    })),
    told('55', 'mention', carol, post('5', 'Look at these', { media_attachments: [image('f'), image('g')] })),
  ] }))
  await page.route('**/api/v1/notifications/unread_count**', r => r.fulfill({ json: { count: 0 } }))
  await page.goto('/notifications')

  const cards = page.locator('[data-post]')
  await expect(cards).toHaveCount(5)
  // A group of two, and the same post again for its repost.
  for (const card of [cards.nth(0), cards.nth(1)]) {
    await expect(card.getByText('Three pictures')).toBeVisible()
    await expect(card.getByRole('button', { name: /View image/ })).toHaveCount(1)
    await expect(card.getByText('+2')).toBeVisible()
    // The post is only named: its buttons are on its own page.
    await expect(card.getByRole('button', { name: /^(Reply|Like|Bookmark|More|Repost.*)$/ })).toHaveCount(0)
  }
  // One that says something can be answered where it is.
  await expect(cards.nth(2).getByRole('button', { name: 'Reply' })).toBeVisible()
  await expect(cards.nth(3).getByTestId('quoted-post').getByTestId('media-thumbnail')).toBeVisible()
  // A mention's pictures are part of what it says, so all are there to see.
  await expect(cards.nth(4).getByRole('button', { name: 'View image: Picture f' })).toBeVisible()
  await expect(cards.nth(4).getByRole('button', { name: 'View image: Picture g' })).toBeVisible()
  await expect(cards.nth(4).getByTestId('media-thumbnail')).toHaveCount(0)

  // Sensitive media is not loaded until it is asked for.
  const hidden = cards.nth(2)
  await expect(hidden.getByRole('button', { name: /View image/ })).toHaveCount(0)
  await hidden.getByRole('button', { name: /Sensitive content/ }).click()
  await expect(hidden.getByRole('button', { name: 'View image: Picture d' })).toBeVisible()
  await hidden.getByRole('button', { name: 'Hide', exact: true }).click()
  await expect(hidden.getByRole('button', { name: /View image/ })).toHaveCount(0)

  // The viewer has them all.
  await cards.nth(0).getByRole('button', { name: 'View image: Picture a' }).click()
  const viewer = page.getByRole('dialog')
  await expect(viewer.getByRole('img', { name: 'Picture a' })).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(viewer.getByRole('img', { name: 'Picture b' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)

  // The row of one person opens the post; in a group's, its text does.
  // `force`, as the link over the row is what takes the press.
  await cards.nth(1).getByText('Three pictures').click({ force: true })
  await expect(page).toHaveURL(/\/@bob\/9$/)
  await page.goBack()
  await cards.nth(0).getByRole('link', { name: 'Three pictures' }).click()
  await expect(page).toHaveURL(/\/@bob\/9$/)
})

// Opening the page moves the marker to the newest, so which were unread is
// told by where the marker was before.
test('the ones that came since the last visit are marked as unread', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  // Two apart by number, not as text.
  let position = '9'
  const calls: string[] = []
  await page.route('**/api/v1/markers**', async r => {
    calls.push(r.request().method())
    if (r.request().method() === 'POST') position = r.request().postDataJSON().notifications.last_read_id
    await r.fulfill({ json: { notifications: { last_read_id: position, version: 1, updated_at: '2026-01-01T00:00:00.000Z' } } })
  })
  await page.route('**/api/v1/timelines/**', r => r.fulfill({ json: [] }))
  await page.route('**/api/v1/invites', r => r.fulfill({ json: [] }))
  const post = {
    id: '99', account: bob, content: '<p>Hello there</p>', created_at: '2026-01-01T00:00:00.000Z',
    sensitive: false, spoiler_text: '', visibility: 'public', language: 'en', uri: '', url: '',
    replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
    media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
  }
  const at = '2026-01-01T00:00:00.000Z'
  await page.route('**/api/v1/notifications**', r => r.fulfill({ json: [
    { id: '11', type: 'mention', created_at: at, account: bob, status: post },
    { id: '10', type: 'favourite', created_at: at, account: bob, status: { ...post, id: '98' } },
    { id: '9', type: 'follow', created_at: at, account: bob },
  ] }))
  await page.route('**/api/v1/notifications/unread_count**', r => r.fulfill({ json: { count: 0 } }))

  await page.goto('/notifications')
  await expect(page.getByText('followed you')).toBeVisible()
  const unread = page.locator('.timeline-stack').getByRole('img', { name: 'Unread', exact: true })
  await expect(unread).toHaveCount(2)
  // Asked before it is moved; still marked once it has been.
  await expect.poll(() => position).toBe('11')
  expect(calls).toEqual(['GET', 'POST'])
  await expect(unread).toHaveCount(2)

  // Kept on coming back from a post, gone on the next visit.
  await page.getByText('liked your post').locator('..').getByRole('link').last().click()
  await expect(page).not.toHaveURL(/\/notifications$/)
  await page.goBack()
  await expect(page.getByText('followed you')).toBeVisible()
  await expect(unread).toHaveCount(2)
  await page.locator('aside').getByRole('link', { name: 'Notifications' }).first().click()
  await expect(unread).toHaveCount(0)
  await expect(page.getByText('followed you')).toBeVisible()
})
