import { expect, test, type Page } from '@playwright/test'

// Emoji reactions on a post: the chips its `pleroma.emoji_reactions` draws,
// and reacting from them or from the picker. Every request is stubbed.
const account = {
  id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', note: '',
  url: 'https://example.invalid/@alice', uri: 'https://example.invalid/users/alice',
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
}

const blobcat = {
  name: 'blobcat@misskey.invalid', count: 1, me: false,
  url: '/media/blobcat.svg', static_url: '/media/blobcat.svg',
}

const post = (reactions: unknown[], favourited = false) => ({
  id: '10', account, content: '<p>React to this</p>', created_at: '2026-01-01T00:00:00Z',
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: 'https://example.invalid/users/alice/statuses/10', url: 'https://example.invalid/@alice/10',
  replies_count: 0, reblogs_count: 0, favourites_count: reactions.length, edited_at: null,
  media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
  favourited,
  ...(reactions.length ? { pleroma: { emoji_reactions: reactions } } : {}),
})

async function setup(page: Page, signedIn: boolean) {
  if (signedIn) {
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '2', acct: 'bob' } }]))
      localStorage.setItem('eunha:active-account', '2')
    })
    await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: {
      ...account, id: '2', username: 'bob', acct: 'bob', source: { privacy: 'public' },
      role: { id: '1', name: '', permissions: '0' },
    } }))
    await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
    await page.route('**/api/eunha/v1/terms_of_service/interstitial', (r) => r.fulfill({ status: 204 }))
    await page.route('**/api/eunha/v1/preferences', (r) => r.fulfill({ json: { notification_emails: {} } }))
    await page.route('**/api/v1/custom_emojis', (r) => r.fulfill({ json: [] }))
  }
  await page.route('**/media/*', (r) => r.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="5" fill="#287da8" /></svg>',
  }))
  await page.route('**/api/v1/statuses/10', (r) => r.fulfill({
    json: post([{ name: '👍', count: 2, me: false }, blobcat]),
  }))
  await page.route('**/api/v1/statuses/10/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
}

test('a post draws its reactions, most first, with their counts', async ({ page }) => {
  await setup(page, false)
  await page.goto('/@alice/10')
  const reactions = page.getByRole('list', { name: 'Reactions' })
  await expect(reactions.getByRole('button')).toHaveCount(2)
  await expect(reactions.getByRole('button', { name: '👍, 2 reactions' })).toBeVisible()
  await expect(
    reactions.getByRole('button', { name: ':blobcat@misskey.invalid:, 1 reaction' }).locator('img'),
  ).toHaveAttribute('src', '/media/blobcat.svg')
  // Under the post's buttons, so a first reaction never pushes them down.
  const buttons = await page.getByRole('button', { name: 'Bookmark' }).boundingBox()
  const chips = await reactions.boundingBox()
  expect(chips!.y).toBeGreaterThanOrEqual(buttons!.y + buttons!.height)
})

test('choosing a chip reacts with it, and choosing it again takes it back', async ({ page }) => {
  await setup(page, true)
  const calls: string[] = []
  await page.route('**/api/v1/pleroma/statuses/10/reactions/**', async (route) => {
    const method = route.request().method()
    calls.push(`${method} ${decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop()!)}`)
    await route.fulfill({
      json: method === 'PUT'
        ? post([{ name: '👍', count: 3, me: true }, blobcat], true)
        : post([{ name: '👍', count: 2, me: false }, blobcat]),
    })
  })
  await page.goto('/@alice/10')
  const reactions = page.getByRole('list', { name: 'Reactions' })

  // Another server's custom emoji only counts.
  await expect(reactions.getByRole('button', { name: /blobcat/ })).toBeDisabled()

  await reactions.getByRole('button', { name: '👍, 2 reactions' }).click()
  const mine = reactions.getByRole('button', { name: '👍, 3 reactions' })
  await expect(mine).toHaveAttribute('aria-pressed', 'true')
  await mine.click()
  await expect(reactions.getByRole('button', { name: '👍, 2 reactions' })).toHaveAttribute('aria-pressed', 'false')
  expect(calls).toEqual(['PUT 👍', 'DELETE 👍'])
})

test('the react button opens the picker, and a pick reacts', async ({ page }) => {
  await setup(page, true)
  let reacted: string | null = null
  await page.route('**/api/v1/pleroma/statuses/10/reactions/**', async (route) => {
    reacted = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop()!)
    await route.fulfill({ json: post([{ name: reacted, count: 1, me: true }], true) })
  })
  await page.goto('/@alice/10')
  await page.getByRole('button', { name: 'React', exact: true }).first().click()
  await page.getByRole('searchbox', { name: 'Search emoji' }).fill('tada')
  await page.getByRole('button', { name: /🎉/ }).first().click()
  await expect.poll(() => reacted).toBe('🎉')
  await expect(page.getByRole('button', { name: '🎉, 1 reaction' })).toHaveAttribute('aria-pressed', 'true')
})

test('a red heart has no chip, as the like count stands for it', async ({ page }) => {
  await setup(page, false)
  const heart = { name: '❤️', count: 7, me: false }
  await page.route('**/api/v1/statuses/10', (r) => r.fulfill({
    json: { ...post([heart, { name: '👍', count: 1, me: false }]), favourites_count: 13 },
  }))
  await page.goto('/@alice/10')
  const reactions = page.getByRole('list', { name: 'Reactions' })
  await expect(reactions.getByRole('button', { name: '👍, 1 reaction' })).toBeVisible()
  await expect(reactions.getByRole('button')).toHaveCount(1)
  await expect(page.getByRole('link', { name: '13 likes' })).toBeVisible()
})

test('with other servers’ custom emoji turned off, they have no chip', async ({ page }) => {
  await setup(page, true)
  await page.route('**/api/eunha/v1/preferences', (r) =>
    r.fulfill({ json: { notification_emails: {}, show_remote_reactions: false } }),
  )
  const parrot = { ...blobcat, name: 'parrot@other.invalid', count: 3, url: '/media/parrot.svg', static_url: '/media/parrot.svg' }
  await page.route('**/api/v1/statuses/10', (r) => r.fulfill({
    json: post([parrot, { name: '👍', count: 2, me: false }, blobcat]),
  }))
  await page.goto('/@alice/10')
  const reactions = page.getByRole('list', { name: 'Reactions' })
  await expect(reactions.getByRole('button')).toHaveCount(1)
  await expect(reactions.locator('img')).toHaveCount(0)
  await expect(reactions.getByRole('button', { name: '👍, 2 reactions' })).toBeVisible()
})

test('the favourites list shows which emoji each person reacted with', async ({ page }) => {
  await setup(page, false)
  await page.route('**/api/v1/statuses/10/favourited_by**', (r) => r.fulfill({ json: [
    { ...account, id: '3', username: 'carol', acct: 'carol@misskey.invalid', display_name: 'Carol' },
    { ...account, id: '4', username: 'dave', acct: 'dave', display_name: 'Dave' },
  ] }))
  await page.route('**/api/v1/pleroma/statuses/10/reactions', (r) => r.fulfill({ json: [
    { ...blobcat, accounts: [{ ...account, id: '3', username: 'carol', acct: 'carol@misskey.invalid' }] },
  ] }))
  await page.goto('/@alice/10/favourites')
  await expect(page.getByRole('link', { name: /Carol/ }).locator('..').locator('img[alt=":blobcat@misskey.invalid:"]')).toBeVisible()
  await expect(page.getByRole('link', { name: /Dave/ }).locator('..').locator('img[alt^=":"]')).toHaveCount(0)
})

test('a remote post’s list says how many more there are than it names', async ({ page }) => {
  await setup(page, false)
  await page.route('**/api/v1/statuses/10', (r) => r.fulfill({ json: {
    ...post([]), account: { ...account, acct: 'alice@elsewhere.invalid' }, favourites_count: 3, reblogs_count: 2,
  } }))
  await page.route('**/api/v1/statuses/10/favourited_by**', (r) => r.fulfill({ json: [
    { ...account, id: '4', username: 'dave', acct: 'dave', display_name: 'Dave' },
  ] }))
  await page.route('**/api/v1/statuses/10/reblogged_by**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/pleroma/statuses/10/reactions', (r) => r.fulfill({ json: [] }))
  await page.goto('/@alice@elsewhere.invalid/10/favourites')
  await expect(page.getByRole('link', { name: /Dave/ })).toBeVisible()
  await expect(page.getByText('And 2 others')).toBeVisible()
  await page.getByRole('link', { name: 'Reposts', exact: true }).click()
  await expect(page.getByText('2 people on other sites')).toBeVisible()
  await expect(page.getByText('Nobody has reposted this yet.')).toHaveCount(0)
})

test.describe('with a finger', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  for (const { chip, name } of [
    { chip: '👍, 2 reactions', name: 'Dave' },
    // Another server's, which cannot be chosen.
    { chip: ':blobcat@misskey.invalid:, 1 reaction', name: 'Carol' },
  ]) {
    test(`holding ${chip} opens who reacted with it, and does not react`, async ({ page }) => {
      await setup(page, true)
      const carol = { ...account, id: '3', username: 'carol', acct: 'carol@misskey.invalid', display_name: 'Carol' }
      const dave = { ...account, id: '4', username: 'dave', acct: 'dave', display_name: 'Dave' }
      await page.route('**/api/v1/statuses/10/favourited_by**', (r) => r.fulfill({ json: [carol, dave] }))
      await page.route('**/api/v1/pleroma/statuses/10/reactions', (r) => r.fulfill({ json: [
        { name: '👍', count: 2, me: false, accounts: [dave] },
        { ...blobcat, accounts: [carol] },
      ] }))
      let reacted = 0
      await page.route('**/api/v1/pleroma/statuses/10/reactions/**', (r) => {
        reacted++
        return r.fulfill({ json: post([]) })
      })
      await page.goto('/@alice/10')
      const at = (await page.getByRole('button', { name: chip }).boundingBox())!
      const touch = await page.context().newCDPSession(page)
      await touch.send('Input.dispatchTouchEvent', {
        // On the emoji itself, not the count beside it.
        type: 'touchStart', touchPoints: [{ x: at.x + 14, y: at.y + at.height / 2 }],
      })
      await expect(page).toHaveURL(/\/@alice\/10\/favourites\?emoji=/)
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      const people = page.locator('.page-frame').getByRole('link', { name: /Carol|Dave/ })
      await expect(people).toHaveCount(1)
      await expect(people).toHaveAccessibleName(new RegExp(name))
      expect(reacted).toBe(0)

      // The tab beside it has everyone.
      await page.getByRole('link', { name: 'Likes', exact: true }).last().click()
      await expect(people).toHaveCount(2)
    })
  }
})

test('a like and a reaction made are felt, and one taken back is not', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { taps: 0 })
    navigator.vibrate = () => { (window as unknown as { taps: number }).taps++; return true }
  })
  await setup(page, true)
  await page.route('**/api/v1/statuses/10/favourite', (r) => r.fulfill({ json: post([], true) }))
  await page.route('**/api/v1/statuses/10/unfavourite', (r) => r.fulfill({ json: post([{ name: '👍', count: 2, me: false }]) }))
  await page.route('**/api/v1/pleroma/statuses/10/reactions/**', (r) => r.fulfill({ json: post([{ name: '👍', count: 3, me: true }], true) }))
  const taps = () => page.evaluate(() => (window as unknown as { taps: number }).taps)
  await page.goto('/@alice/10')
  const like = page.getByRole('button', { name: 'Like', exact: true })
  await like.click()
  await expect(like).toHaveClass(/text-red-500/)
  expect(await taps()).toBe(1)
  await like.click()
  await expect(like).not.toHaveClass(/text-red-500/)
  expect(await taps()).toBe(1)
  await page.getByRole('list', { name: 'Reactions' }).getByRole('button', { name: /👍/ }).click()
  await expect.poll(taps).toBe(2)
})
