import { expect, test } from '@playwright/test'

const account = {
  id: '1',
  username: 'alice',
  acct: 'alice',
  display_name: 'Alice',
  note: '',
  url: 'https://example.invalid/@alice',
  uri: 'https://example.invalid/users/alice',
  avatar: '',
  avatar_static: '',
  header: '',
  header_static: '',
  followers_count: 0,
  following_count: 0,
  statuses_count: 2,
  created_at: '2026-01-01T00:00:00.000Z',
  last_status_at: null,
  emojis: [],
  fields: [],
  locked: false,
  bot: false,
  group: false,
  discoverable: true,
  indexable: true,
}

const status = (id: string, content: string, pinned: boolean) => ({
  id,
  created_at: '2026-01-01T00:00:00.000Z',
  in_reply_to_id: null,
  in_reply_to_account_id: null,
  sensitive: false,
  spoiler_text: '',
  visibility: 'public',
  language: 'en',
  uri: `https://example.invalid/users/alice/statuses/${id}`,
  url: `https://example.invalid/@alice/${id}`,
  replies_count: 0,
  reblogs_count: 0,
  favourites_count: 0,
  edited_at: null,
  content: `<p>${content}</p>`,
  reblog: null,
  account,
  media_attachments: [],
  mentions: [],
  tags: [],
  emojis: [],
  card: null,
  poll: null,
  favourited: false,
  reblogged: false,
  muted: false,
  bookmarked: false,
  pinned,
})

// `?pinned=true` is a separate request from the timeline, so the section can
// only be right if the page asks for it — and the profile of someone with no
// pins must not grow an empty heading.
test('a profile shows pinned posts above the timeline', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: account }))
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: account }),
  )
  await page.route('**/api/v1/accounts/relationships**', (route) => route.fulfill({ json: [] }))
  // Playwright matches routes newest-first, so the pinned form is registered
  // after the general one to win for the request that carries the flag.
  await page.route('**/api/v1/accounts/1/statuses**', (route) =>
    route.fulfill({ json: [status('2', 'ordinary post', false)] }),
  )
  await page.route('**/api/v1/accounts/1/statuses?pinned=true**', (route) =>
    route.fulfill({ json: [status('1', 'the pinned one', true)] }),
  )

  await page.goto('/@alice')

  const pinned = page.locator('section', { hasText: 'Pinned' })
  await expect(pinned).toContainText('the pinned one')
  await expect(pinned).not.toContainText('ordinary post')
  // The card's badge says it is pinned, so the section has no heading over it.
  await expect(pinned.locator('[data-pinned-badge]')).toHaveCount(1)
  await expect(page.getByRole('heading', { name: 'Pinned' })).toHaveCount(0)
})

// Upstream shows only the newest pin until the reader asks for the rest, so
// an account with many pins does not bury its recent posts.
test('a profile shows one pin until all are asked for', async ({ page }) => {
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: account }))
  await page.route('**/api/v1/accounts/1/statuses**', (route) =>
    route.fulfill({ json: [status('9', 'ordinary post', false)] }),
  )
  await page.route('**/api/v1/accounts/1/statuses?pinned=true**', (route) =>
    route.fulfill({
      json: [
        status('3', 'newest pin', true),
        status('2', 'middle pin', true),
        status('1', 'oldest pin', true),
      ],
    }),
  )

  await page.goto('/@alice')

  const pinned = page.locator('section', { hasText: 'Pinned' })
  await expect(pinned).toContainText('newest pin')
  await expect(pinned).not.toContainText('middle pin')
  await expect(pinned).not.toContainText('oldest pin')
  await expect(page.getByText('ordinary post')).toBeVisible()

  await pinned.getByRole('button', { name: 'View all pinned posts' }).click()
  await expect(pinned).toContainText('middle pin')
  await expect(pinned).toContainText('oldest pin')
  await expect(pinned.getByRole('button', { name: 'View all pinned posts' })).toHaveCount(0)
})

test('a profile with one pin has no button for the rest', async ({ page }) => {
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: account }))
  await page.route('**/api/v1/accounts/1/statuses**', (route) =>
    route.fulfill({ json: [status('9', 'ordinary post', false)] }),
  )
  await page.route('**/api/v1/accounts/1/statuses?pinned=true**', (route) =>
    route.fulfill({ json: [status('1', 'the pinned one', true)] }),
  )

  await page.goto('/@alice')
  await expect(page.getByText('the pinned one')).toBeVisible()
  await expect(page.getByRole('button', { name: 'View all pinned posts' })).toHaveCount(0)
})

test('a profile with no pins has no pinned heading', async ({ page }) => {
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: account }))
  await page.route('**/api/v1/accounts/1/statuses**', (route) =>
    route.fulfill({ json: [status('2', 'ordinary post', false)] }),
  )
  await page.route('**/api/v1/accounts/1/statuses?pinned=true**', (route) =>
    route.fulfill({ json: [] }),
  )

  await page.goto('/@alice')
  await expect(page.getByText('ordinary post')).toBeVisible()
  await expect(page.getByText('Pinned', { exact: true })).toHaveCount(0)
})

// The cap of five is the server's, and its 422 names the reason — the card
// shows what it says rather than inventing a message.
test('the pin cap is reported in the server’s own words', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: account }))
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: account }),
  )
  await page.route('**/api/v1/accounts/relationships**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/1/statuses**', (route) =>
    route.fulfill({ json: [status('2', 'ordinary post', false)] }),
  )
  await page.route('**/api/v1/accounts/1/statuses?pinned=true**', (route) =>
    route.fulfill({ json: [] }),
  )
  await page.route('**/api/v1/statuses/2/pin', (route) =>
    route.fulfill({
      status: 422,
      json: {
        error: 'Validation failed: You have already pinned the maximum number of statuses',
      },
    }),
  )

  await page.goto('/@alice')
  await page.getByRole('button', { name: 'More', exact: true }).first().click()
  await page.getByRole('menuitem', { name: 'Pin to profile' }).click()

  await expect(
    page.getByText(/You have already pinned the maximum number of statuses/),
  ).toBeVisible()
})

// A pin that is also the newest post would otherwise show twice in a row,
// above the line and right below it.
test('the newest post is left out of the timeline while it is the pin shown', async ({ page }) => {
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: account }))
  await page.route('**/api/v1/accounts/1/statuses**', (route) =>
    route.fulfill({ json: [status('3', 'pinned and newest', true), status('2', 'ordinary post', false)] }),
  )
  await page.route('**/api/v1/accounts/1/statuses?pinned=true**', (route) =>
    route.fulfill({ json: [status('3', 'pinned and newest', true)] }),
  )

  await page.goto('/@alice')

  await expect(page.getByText('ordinary post')).toBeVisible()
  await expect(page.getByText('pinned and newest')).toHaveCount(1)
  await expect(page.locator('[data-slot="separator"]')).toBeVisible()
})

test('a post can be copied by its original link', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: account }))
  await page.route('**/api/v1/accounts/1/statuses**', (route) =>
    route.fulfill({ json: [status('2', 'ordinary post', false)] }),
  )
  await page.route('**/api/v1/accounts/1/statuses?pinned=true**', (route) => route.fulfill({ json: [] }))

  await page.goto('/@alice')
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Copy original link' }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('https://example.invalid/@alice/2')
})

test('a profile’s handle can be copied whole', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: { ...account, acct: 'alice@remote.example' } }),
  )
  await page.route('**/api/v1/accounts/1/statuses**', (route) => route.fulfill({ json: [] }))

  await page.goto('/@alice@remote.example')
  await page.getByRole('button', { name: 'Copy handle' }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('@alice@remote.example')
})

test('hovering a profile’s copy button shows the whole handle', async ({ page }) => {
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: { ...account, acct: 'alice@remote.example' } }),
  )
  await page.route('**/api/v1/accounts/1/statuses**', (route) => route.fulfill({ json: [] }))

  await page.goto('/@alice@remote.example')
  await page.getByRole('button', { name: 'Copy handle' }).hover()
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveText('@alice@remote.example')
})

test('hovering an author’s name shows their card, with a follow button', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '9', acct: 'me' } }]))
    localStorage.setItem('eunha:active-account', '9')
  })
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: account }),
  )
  await page.route('**/api/v1/accounts/1/statuses**', (route) =>
    route.fulfill({ json: [{ ...status('2', 'ordinary post', false), account: { ...account, note: '<p>hello from alice</p>' } }] }),
  )
  await page.route('**/api/v1/accounts/1/statuses?pinned=true**', (route) => route.fulfill({ json: [] }))
  const rel = { id: '1', following: false, requested: false, followed_by: true, blocking: false, blocked_by: false, muting: false, showing_reblogs: true, notifying: false, endorsed: false, note: '', languages: null, domain_blocking: false, muting_notifications: false }
  await page.route('**/api/v1/accounts/relationships**', (route) => route.fulfill({ json: [rel] }))
  await page.route('**/api/v1/accounts/1/follow', (route) => route.fulfill({ json: { ...rel, following: true } }))

  await page.goto('/@alice')
  await page.getByText('ordinary post').waitFor()
  // The author's name in the post's header, not the profile's own heading.
  await page.locator('a[href="/@alice"]', { hasText: 'Alice' }).last().hover()
  const card = page.locator('[data-slot="hover-card-content"]')
  await expect(card).toContainText('hello from alice')
  await card.getByRole('button', { name: 'Follow back' }).click()
  await expect(card.getByRole('button', { name: 'Following' })).toBeVisible()
})

// The line under the pins is the rule between rows: the button for the rest
// sits right on it, and the first post right under it, with no blank band.
for (const width of [390, 1280]) {
  test(`the pins meet the timeline at one line at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: account }))
    await page.route('**/api/v1/accounts/1/statuses**', (route) =>
      route.fulfill({ json: [status('9', 'ordinary post', false)] }),
    )
    await page.route('**/api/v1/accounts/1/statuses?pinned=true**', (route) =>
      route.fulfill({ json: [status('3', 'newest pin', true), status('2', 'older pin', true)] }),
    )

    await page.goto('/@alice')
    const button = page.getByRole('button', { name: 'View all pinned posts' })
    await expect(page.getByText('ordinary post')).toBeVisible()

    const rest = (await button.boundingBox())!
    const line = (await page.locator('[data-slot="separator"]').boundingBox())!
    const post = (await page.locator('[data-post]').filter({ hasText: 'ordinary post' }).boundingBox())!
    expect(Math.abs(line.y - (rest.y + rest.height))).toBeLessThan(2)
    expect(Math.abs(post.y - (line.y + line.height))).toBeLessThan(2)
  })
}

// The button is a row of the stack: it has the rule over it and no box of its
// own, though a button's border would otherwise take the stack's colour.
test('the button for the rest of the pins draws no box of its own', async ({ page }) => {
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: account }))
  await page.route('**/api/v1/accounts/1/statuses**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/1/statuses?pinned=true**', (route) =>
    route.fulfill({ json: [status('3', 'newest pin', true), status('2', 'older pin', true)] }),
  )

  await page.goto('/@alice')
  const button = page.getByRole('button', { name: 'View all pinned posts' })
  const widths = await button.evaluate((el) => {
    const style = getComputedStyle(el)
    return [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth]
  })
  expect(widths).toEqual(['1px', '0px', '0px', '0px'])
})

// A card's top line reads name, handle, then the time with its visibility
// icon, and the pin badge and the menu sit apart at its right end. On a phone
// the name and handle stack and the time follows the handle; nothing leaves
// the card, however long the name.
for (const width of [390, 1280]) {
  test(`a pin's header reads name, handle, time, badge, menu at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const long = { ...account, display_name: 'Alice of the Very Long Display Name Indeed' }
    await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: long }))
    await page.route('**/api/v1/accounts/1/statuses**', (route) =>
      route.fulfill({ json: [{ ...status('9', 'ordinary post', false), account: long }] }),
    )
    await page.route('**/api/v1/accounts/1/statuses?pinned=true**', (route) =>
      route.fulfill({ json: [{ ...status('3', 'the pinned one', true), account: long }] }),
    )

    await page.goto('/@alice')
    await expect(page.getByText('ordinary post')).toBeVisible()
    // Only the pinned section's card carries the badge.
    await expect(page.locator('[data-pinned-badge]')).toHaveCount(1)

    const card = page.locator('section [data-post]').first()
    const box = async (l: ReturnType<typeof page.locator>) => (await l.boundingBox())!
    const cardBox = await box(card)
    // The link, which truncates the name; the text inside it runs on unclipped.
    const name = await box(card.getByRole('link', { name: long.display_name, exact: true }))
    const handle = await box(card.getByText('@alice', { exact: true }))
    const time = await box(card.locator('[data-post-time]'))
    const badge = await box(card.locator('[data-pinned-badge]'))
    const more = await box(card.getByRole('button', { name: 'More', exact: true }))

    expect(handle.x).toBeGreaterThanOrEqual(name.x - 1)
    expect(time.x).toBeGreaterThanOrEqual(handle.x + handle.width - 1)
    expect(badge.x).toBeGreaterThanOrEqual(Math.max(name.x + name.width, time.x + time.width) - 1)
    expect(more.x).toBeGreaterThanOrEqual(badge.x + badge.width - 1)
    expect(more.x + more.width).toBeLessThanOrEqual(cardBox.x + cardBox.width)
    // The time sits on the handle's line, on one line of its own.
    expect(Math.abs(time.y + time.height / 2 - (handle.y + handle.height / 2))).toBeLessThan(3)
    expect(time.height).toBeLessThan(22)
    // The badge and the menu stay on the header's first line.
    expect(badge.y).toBeLessThan(name.y + name.height)
    expect(more.y).toBeLessThan(name.y + name.height)
  })
}
