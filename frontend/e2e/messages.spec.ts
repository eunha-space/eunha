import { expect, test } from '@playwright/test'

import { streaming } from './streaming.ts'

const account = (id: string, acct: string, name: string) => ({
  id,
  username: acct.split('@')[0],
  acct,
  display_name: name,
  note: '',
  url: `https://example.invalid/@${acct}`,
  uri: `https://example.invalid/users/${acct}`,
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
  discoverable: true,
  indexable: true,
})

const me = account('1', 'alice', 'Alice')
const bob = account('3', 'bob', 'Bob')

const status = (id: string, content: string, visibility: string, who = bob) => ({
  id,
  created_at: '2026-01-01T00:00:00.000Z',
  in_reply_to_id: null,
  in_reply_to_account_id: null,
  sensitive: false,
  spoiler_text: '',
  visibility,
  language: 'en',
  uri: `https://example.invalid/users/${who.acct}/statuses/${id}`,
  url: `https://example.invalid/@${who.acct}/${id}`,
  replies_count: 0,
  reblogs_count: 0,
  favourites_count: 0,
  edited_at: null,
  content: `<p>${content}</p>`,
  reblog: null,
  account: who,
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
})

async function signedIn(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...me, source: { privacy: 'public' } } }),
  )
  await page.route('**/api/v1/notifications/unread_count**', (r) =>
    r.fulfill({ json: { count: 0 } }),
  )
  await page.route('**/api/v2/instance', (r) =>
    r.fulfill({ json: {
      domain: 'example.invalid', title: 'Example', configuration: {},
      registrations: { enabled: false, approval_required: false },
    } }),
  )
}

// The account search answers with whoever's handle has what was typed.
async function searchable(page: import('@playwright/test').Page, accounts: (typeof bob)[]) {
  await page.route('**/api/v1/accounts/search**', (r) => {
    const q = new URL(r.request().url()).searchParams.get('q') ?? ''
    return r.fulfill({ json: accounts.filter((a) => a.acct.includes(q)) })
  })
}

// The server puts direct messages in the home timeline and on profiles.
// Mastodon 5.0 takes them out of both, so the filtering is the client's job —
// and the test has to hand it a timeline that actually contains one.
test('messages are kept out of the home timeline', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/v1/timelines/home**', (r) =>
    r.fulfill({
      json: [
        status('2', 'a private word', 'direct'),
        status('1', 'a public post', 'public'),
      ],
    }),
  )

  await page.goto('/')
  await expect(page.getByText('a public post')).toBeVisible()
  await expect(page.getByText('a private word')).toHaveCount(0)
})

test('the messages page lists chats and marks the unread ones', async ({
  page,
}) => {
  await signedIn(page)
  await page.route('**/api/eunha/v1/chats**', (r) =>
    r.fulfill({
      json: [
        { id: '9', unread: true, accounts: [bob], account_ids: [bob.id], last_status: status('2', 'are you there', 'direct') },
        { id: '8', unread: false, accounts: [account('4', 'carol', 'Carol')], account_ids: ['4'], last_status: status('1', 'older thread', 'direct') },
      ],
    }),
  )

  await page.goto('/messages')
  await expect(
    page.locator('.page-frame').getByRole('heading', { name: 'Messages', level: 1 }),
  ).toBeVisible()
  await expect(page.getByText('are you there')).toBeVisible()
  await expect(page.getByText('older thread')).toBeVisible()
  // Exactly one of the two is unread.
  await expect(page.getByLabel('Unread', { exact: true })).toHaveCount(1)
})

// A first message from someone the reader does not follow is held as a request
// and is in no chat, so the list has to say that it waits.
test('the messages page says when messages wait as requests', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
  const request = (id: string, visibility: string) => ({
    id,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    notifications_count: '1',
    account: bob,
    last_status: status(id, 'hello there', visibility),
  })
  await page.route('**/api/v1/notifications/requests**', (r) =>
    r.fulfill({ json: [request('2', 'direct'), request('1', 'public')] }),
  )

  await page.goto('/messages')
  const link = page.getByRole('link', { name: 'Message request from 1 person' })
  await expect(link).toBeVisible()
  await link.click()
  await expect(page).toHaveURL(/\/notifications\/requests$/)
})

// The post names its author, so the request does not name them again over it;
// one whose post is gone still says who it is from.
test('a request says who it is from once', async ({ page }) => {
  await signedIn(page)
  const request = (id: string, from: typeof bob, last_status: unknown) => ({
    id,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    notifications_count: '1',
    account: from,
    last_status,
  })
  const carol = account('4', 'carol', 'Carol')
  await page.route('**/api/v1/notifications/requests**', (r) =>
    r.fulfill({ json: [request('2', bob, status('2', 'hello there', 'direct')), request('1', carol, null)] }),
  )

  await page.goto('/notifications/requests')
  const main = page.locator('.page-frame')
  await expect(main.getByText('hello there')).toBeVisible()
  await expect(main.getByText('Bob', { exact: true })).toHaveCount(1)
  await expect(main.getByText('@bob', { exact: true })).toHaveCount(1)
  await expect(main.getByText('Carol', { exact: true })).toHaveCount(1)
  await expect(main.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(2)
  await expect(main.getByRole('button', { name: 'Dismiss', exact: true })).toHaveCount(2)
})

// The regression that matters: the account's default visibility loads a moment
// after the composer mounts, and used to overwrite `direct` — sending what the
// user believed was a message as a public post.
// Starting a message asks only whom it is to, in a window of its own; the chat
// with them opens next, and is written in there.
test('a new message starts with whom it is to, and is sent as direct', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/1/following**', (r) => r.fulfill({ json: [bob] }))
  await searchable(page, [bob])
  let posted: Record<string, unknown> | null = null
  await page.route('**/api/v1/statuses', async (route) => {
    posted = route.request().postDataJSON()
    await route.fulfill({ json: status('5', 'hello', 'direct', me) })
  })

  await page.goto('/messages')
  await page.getByRole('button', { name: 'New', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New message' })
  const to = dialog.getByRole('combobox', { name: 'Recipients' })
  await expect(to).toBeFocused()
  // Those the reader follows are offered before anything is typed, and one
  // chosen is the whole answer.
  await dialog.getByRole('option', { name: /Bob/ }).click()

  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/\/messages\/@bob$/)
  const box = page.getByRole('textbox', { name: 'Write a message' })
  await expect(box).toBeFocused()
  await box.fill('hello')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => posted).toMatchObject({
    status: '@bob hello', visibility: 'direct', only_mention: ['3'],
  })
})

test('one person is chosen with the keyboard, and a second click opens nothing more', async ({ page }) => {
  await signedIn(page)
  const carol = account('4', 'carol', 'Carol')
  await searchable(page, [bob, carol])
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/1/following**', (r) => r.fulfill({ json: [bob, carol] }))
  await page.goto('/messages')
  const open = page.getByRole('button', { name: 'New', exact: true })
  const to = page.getByRole('combobox', { name: 'Recipients' })

  // Enter chooses the first match of a search.
  await open.click()
  await to.pressSequentially('@car')
  await expect(page.getByRole('option')).toHaveCount(1)
  await to.press('Enter')
  await expect(page).toHaveURL(/\/messages\/@carol$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/messages$/)

  // With nothing typed it chooses nobody, until the arrows have.
  await open.click()
  await expect(page.getByRole('option')).toHaveCount(2)
  await to.press('Enter')
  await expect(page.getByRole('dialog', { name: 'New message' })).toBeVisible()
  await to.press('ArrowDown')
  await expect(page.getByRole('option', { name: /Bob/ })).toHaveAttribute('data-highlighted')
  await to.press('Enter')
  await expect(page).toHaveURL(/\/messages\/@bob$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/messages$/)

  await open.click()
  await page.getByRole('option', { name: /Bob/ }).evaluate((el: HTMLElement) => {
    el.click()
    el.click()
  })
  await expect(page).toHaveURL(/\/messages\/@bob$/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.goBack()
  await expect(page).toHaveURL(/\/messages$/)
})

// Nobody here knows them yet, so their own server is asked, which takes a while
// and may not answer.
test('a message to somebody on another server opens once they are found', async ({ page }) => {
  await signedIn(page)
  const erin = account('6', 'erin@far.example', 'Erin')
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
  let answer = () => {}
  const told = new Promise<void>((resolve) => { answer = resolve })
  await page.route('**/api/v1/accounts/search**', async (r) => {
    const params = new URL(r.request().url()).searchParams
    if (params.get('resolve') !== 'true') return r.fulfill({ json: [] })
    if (params.get('q') !== 'erin@far.example') return r.fulfill({ status: 503, json: { error: 'unreachable' } })
    await told
    return r.fulfill({ json: [erin] })
  })
  await page.goto('/messages')
  await page.getByRole('button', { name: 'New', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New message' })
  const to = dialog.getByRole('combobox', { name: 'Recipients' })

  await to.fill('@frank@gone.example')
  await expect(dialog.getByText('No one found')).toBeVisible()
  await to.press('Enter')
  await expect(to).toHaveValue('@frank@gone.example')

  await to.fill('@erin@far.example')
  await expect(dialog.getByText('Searching…')).toBeVisible()
  await to.press('Enter')
  await expect(dialog).toBeVisible()
  answer()
  await expect(dialog.getByRole('option', { name: /Erin/ })).toBeVisible()
  await to.press('Enter')
  await expect(page).toHaveURL(/\/messages\/@erin@far\.example$/)
  await expect(page.getByRole('textbox', { name: 'Write a message' })).toBeFocused()
})

test('several people are chosen only to create a group', async ({ page }) => {
  await signedIn(page)
  const carol = account('4', 'carol', 'Carol')
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/1/following**', (r) => r.fulfill({ json: [bob, carol] }))
  await page.goto('/messages')
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.getByRole('button', { name: 'Create group' }).click()
  const group = page.getByRole('dialog', { name: 'Create group' })
  await group.getByRole('option', { name: /Bob/ }).click()
  await expect(group.getByRole('button', { name: 'Remove Bob' })).toBeVisible()
  await expect(group.getByRole('option', { name: /Bob/ })).toHaveCount(0)

  // Back at choosing one person, everyone is there to choose, and nobody is
  // chosen. The group is kept as it was.
  await group.getByRole('button', { name: 'Back' }).click()
  const one = page.getByRole('dialog', { name: 'New message' })
  await expect(one.getByRole('combobox', { name: 'Recipients' })).toBeFocused()
  await expect(one.getByRole('option')).toHaveCount(2)
  await expect(one.getByRole('button', { name: 'Remove Bob' })).toHaveCount(0)
  await one.getByRole('button', { name: 'Create group' }).click()
  await expect(group.getByRole('button', { name: 'Remove Bob' })).toBeVisible()

  await group.getByRole('button', { name: 'Back' }).click()
  await one.getByRole('option', { name: /Carol/ }).click()
  await expect(page).toHaveURL(/\/messages\/@carol$/)
})

// The sidebar's button is for a post here too: the list has a New of its own.
test('on Messages, the sidebar still starts a post', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
  await page.goto('/messages')
  await expect(page.getByRole('button', { name: 'New message', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'New post' })).toBeVisible()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 393, height: 740 }, hasTouch: true, isMobile: true })

  test('the button to write starts a message on Messages, and a post elsewhere', async ({ page }) => {
    await signedIn(page)
    await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
    await page.goto('/messages')
    await expect(page.getByRole('button', { name: 'New post', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'New message', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'New message' })).toBeVisible()

    await page.goto('/notifications')
    await expect(page.getByRole('button', { name: 'New post', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'New message', exact: true })).toHaveCount(0)
  })

  test('the new message window fills the screen, with Create above the keyboard', async ({ page }) => {
    await signedIn(page)
    await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
    const many = Array.from({ length: 30 }, (_, i) => account(`${100 + i}`, `friend${i}`, `Friend ${i}`))
    await page.route('**/api/v1/accounts/1/following**', (r) => r.fulfill({ json: many }))
    await page.goto('/messages')
    await expect(page.locator('.compose-fab')).toHaveAccessibleName('New message')
    await page.locator('.compose-fab').click()
    const dialog = page.getByRole('dialog', { name: 'New message' })
    await expect(dialog.getByRole('option', { name: /Friend 0/ })).toBeVisible()

    // Nothing of the page behind it is left to touch at the screen's edges.
    const covers = () => dialog.evaluate((el) =>
      [[1, 1], [innerWidth - 2, 1], [1, innerHeight - 2], [innerWidth - 2, innerHeight - 2]]
        .every(([x, y]) => el.contains(document.elementFromPoint(x, y))))
    await expect.poll(covers).toBe(true)

    // Playwright has no keyboard to raise: the page is told that what is seen
    // of it has shrunk, as a phone tells it.
    const seen = await page.evaluate(() => {
      const height = innerHeight / 2
      Object.defineProperty(visualViewport!, 'height', { configurable: true, value: height })
      visualViewport!.dispatchEvent(new Event('resize'))
      return height
    })
    await dialog.getByRole('button', { name: 'Create group' }).tap()
    const group = page.getByRole('dialog', { name: 'Create group' })
    const create = group.getByRole('button', { name: 'Create', exact: true })
    await expect.poll(() => create.evaluate((el, seen) => {
      const { top, bottom } = el.getBoundingClientRect()
      return top >= 0 && bottom <= seen
    }, seen)).toBe(true)
    await group.getByRole('option', { name: /Friend 0/ }).tap()
    await group.getByRole('option', { name: /Friend 1/ }).first().tap()
    await expect(create).toBeEnabled()

    await group.getByRole('button', { name: 'Close' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('a tap on somebody opens the chat with them, and Back leaves it for the list', async ({ page }) => {
    await signedIn(page)
    await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
    const many = Array.from({ length: 30 }, (_, i) => account(`${100 + i}`, `friend${i}`, `Friend ${i}`))
    await page.route('**/api/v1/accounts/1/following**', (r) => r.fulfill({ json: many }))
    await page.goto('/messages')
    await page.locator('.compose-fab').tap()
    // The last of them can be reached too, at the foot of the screen.
    await page.getByRole('option', { name: /Friend 29/ }).tap()
    await expect(page).toHaveURL(/\/messages\/@friend29$/)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: 'Write a message' })).toBeFocused()
    await page.goBack()
    await expect(page).toHaveURL(/\/messages$/)
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  // The window is of the pill's own colour, which left only the gaps around a
  // name to see.
  test('somebody chosen shows as a pill, and the rest of the field is for typing', async ({ page }) => {
    await signedIn(page)
    await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
    const long = account('4', 'carol', 'Carol of a name long enough to leave no room to type beside it')
    await page.route('**/api/v1/accounts/1/following**', (r) => r.fulfill({ json: [bob, long] }))
    await page.goto('/messages')
    await page.locator('.compose-fab').click()
    await page.getByRole('button', { name: 'Create group' }).tap()
    const dialog = page.getByRole('dialog', { name: 'Create group' })
    const to = dialog.getByRole('combobox', { name: 'Recipients' })
    const pills = dialog.locator('[data-slot=combobox-chip]')

    // Just past the last pill, on its own line. A press there, not a tap: the
    // browser gives a finger's tap this close to a button to the button.
    const beside = () => pills.last().evaluate((el) => {
      const { right, top, height } = el.getBoundingClientRect()
      return { x: right + 2, y: top + height / 2 }
    })
    for (const name of ['Bob', 'Carol']) {
      await dialog.getByRole('option', { name: new RegExp(name) }).click()
      await expect(dialog.getByRole('button', { name: new RegExp(`^Remove ${name}`) })).toBeVisible()
      expect(await pills.last().evaluate((el, ground) => {
        const { borderTopWidth, borderTopStyle, borderTopColor } = getComputedStyle(el)
        return parseFloat(borderTopWidth) > 0 && borderTopStyle !== 'none' &&
          borderTopColor !== getComputedStyle(ground!).backgroundColor
      }, await dialog.elementHandle())).toBe(true)
      await to.blur()
      const { x, y } = await beside()
      await page.mouse.click(x, y)
      await expect(to).toBeFocused()
      await expect(pills).toHaveCount(name === 'Bob' ? 1 : 2)
    }

    // A finger need not land on the X itself: the end of the name will do.
    const nameEnd = await dialog.getByRole('button', { name: 'Remove Bob' }).evaluate((el) => {
      const { left, top, height } = el.getBoundingClientRect()
      return { x: left - 6, y: top + height / 2 }
    })
    await page.touchscreen.tap(nameEnd.x, nameEnd.y)
    await expect(pills).toHaveCount(1)
  })
})

// A message to several people. Only those chosen are sent it: a handle in the
// text is somebody written about.
test('a new message goes to everyone chosen', async ({ page }) => {
  await signedIn(page)
  const carol = account('4', 'carol', 'Carol')
  await searchable(page, [bob, carol])
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
  const sent: Record<string, unknown>[] = []
  const posted = { ...status('5', 'ask @dave', 'direct', me), mentions: [mention(bob), mention(carol)] }
  await page.route('**/api/v1/statuses', async (r) => {
    sent.push(r.request().postDataJSON())
    await r.fulfill({ json: posted })
  })
  await page.route('**/api/v1/statuses/5/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.route('**/api/v1/statuses/5', (r) => r.fulfill({ json: posted }))

  await page.goto('/messages')
  await expect(page.getByRole('button', { name: 'New', exact: true })).toBeVisible()
  await page.keyboard.press('m')
  await page.getByRole('button', { name: 'Create group' }).click()
  const to = page.getByRole('combobox', { name: 'Recipients' })
  for (const name of ['Bob', 'Carol']) {
    await to.pressSequentially(name.toLowerCase())
    await expect(page.getByRole('option', { name: new RegExp(name) })).toBeVisible()
    await to.press('Enter')
    await expect(page.getByRole('button', { name: `Remove ${name}` })).toBeVisible()
    await expect(to).toHaveValue('')
  }

  // Someone typed and not chosen is not left out without a word.
  await to.pressSequentially('dav')
  await expect(page.getByText('No one found')).toBeVisible()
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByText(/Choose “dav” from the list/)).toBeVisible()
  await to.fill('')
  // With nothing typed, Enter goes on.
  await to.press('Enter')

  await expect(page).toHaveURL(/\/messages\/@bob,@carol$/)
  await page.getByRole('textbox', { name: 'Write a message' }).fill('ask @dave')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ status: '@bob @carol ask @dave', only_mention: ['3', '4'] })
  // It opens as the chat it starts.
  await expect(page).toHaveURL(/\/@alice\/5$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/messages$/)
})

test('Escape closes the new message window', async ({ page }) => {
  await signedIn(page)
  await searchable(page, [bob])
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
  await page.goto('/messages')
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.getByRole('button', { name: 'Create group' }).click()
  const to = page.getByRole('combobox', { name: 'Recipients' })
  await to.fill('bob')
  await page.getByRole('option', { name: /Bob/ }).click()
  await expect(page.getByRole('button', { name: 'Remove Bob' })).toBeVisible()
  await to.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page).toHaveURL(/\/messages$/)
})

// The name a group is started with is everyone's. The field says who will see
// it.
test('a group is created with a name, and renamed in its heading', async ({ page }) => {
  await signedIn(page)
  const carol = account('4', 'carol', 'Carol')
  await searchable(page, [bob, carol])
  await page.route('**/api/v1/accounts/1/following**', (r) => r.fulfill({ json: [bob, carol] }))
  await page.route('**/api/eunha/v1/chats?**', (r) => r.fulfill({ json: [] }))
  let name: string | null = null
  const given: unknown[] = []
  await page.route('**/api/eunha/v1/chats/name**', (r) => {
    if (r.request().method() === 'PUT') {
      const body = r.request().postDataJSON()
      given.push(body)
      name = body.name || null
    }
    return r.fulfill({ json: { name, own: !!name } })
  })

  await page.goto('/messages')
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.getByRole('button', { name: 'Create group' }).click()
  const create = page.getByRole('button', { name: 'Create', exact: true })
  await page.getByRole('option', { name: /Bob/ }).click()
  // One person is no group.
  await expect(create).toBeDisabled()
  await page.getByRole('option', { name: /Carol/ }).click()
  await page.getByRole('textbox', { name: 'Group name' }).fill('Hikers')
  await create.click()

  // Who is in it is still said.
  await expect(page.getByRole('heading', { name: /Hikers.*Bob.*Carol/ })).toBeVisible()
  expect(given).toEqual([{ account_ids: ['3', '4'], name: 'Hikers' }])

  await page.getByRole('button', { name: 'Rename group' }).click()
  const field = page.getByRole('textbox', { name: 'Group name' })
  await expect(field).toHaveValue('Hikers')
  await expect(page.getByText('Everyone in the group will see this name.')).toBeVisible()
  await field.fill('Walkers')
  await field.press('Escape')
  await expect(page.getByRole('heading', { name: /Hikers/ })).toBeVisible()
  await page.getByRole('button', { name: 'Rename group' }).click()
  await field.fill('Climbers')
  await field.press('Enter')
  await expect(page.getByRole('heading', { name: /Climbers/ })).toBeVisible()
  expect(given).toHaveLength(2)
  // Emptied, the name is taken off.
  await page.getByRole('button', { name: 'Rename group' }).click()
  await field.fill('')
  await page.getByRole('button', { name: 'Save name' }).click()
  await expect(page.getByRole('button', { name: 'Name group' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Bob, Carol' })).toBeVisible()
})

test('creating a group is a row of the list, and scrolls away with it', async ({ page }) => {
  await signedIn(page)
  const followed = Array.from({ length: 40 }, (_, i) => account(String(i + 10), `friend${i}`, `Friend ${i}`))
  await page.route('**/api/v1/accounts/1/following**', (r) => r.fulfill({ json: followed }))
  await page.route('**/api/eunha/v1/chats?**', (r) => r.fulfill({ json: [] }))
  await page.goto('/messages')
  await page.getByRole('button', { name: 'New', exact: true }).click()
  const createGroup = page.getByRole('button', { name: 'Create group' })
  await expect(createGroup).toBeInViewport()
  await page.getByRole('option', { name: /Friend 39/ }).scrollIntoViewIfNeeded()
  await expect(createGroup).not.toBeInViewport()
  await page.getByRole('option', { name: /Friend 0/ }).scrollIntoViewIfNeeded()
  await createGroup.click()
  await expect(page.getByRole('dialog', { name: 'Create group' })).toBeVisible()
})

test('the list calls a group by its name', async ({ page }) => {
  await signedIn(page)
  const carol = account('4', 'carol', 'Carol')
  const last = { ...status('2', 'see you', 'direct'), mentions: [mention(me), mention(carol)] }
  await page.route('**/api/eunha/v1/chats?**', (r) =>
    r.fulfill({ json: [{ id: '7', unread: false, accounts: [bob, carol], account_ids: [bob.id, carol.id], last_status: last, name: 'Hikers' }] }))
  await page.goto('/messages')
  await expect(page.getByRole('link', { name: /Hikers/ })).toBeVisible()
})

// Renaming a group already written in is said in it, by a message, unless it is
// for the reader alone.
test('a group already written in is renamed for everyone, or for the reader alone', async ({ page }) => {
  await signedIn(page)
  const carol = account('4', 'carol', 'Carol')
  const last = { ...status('2', 'see you', 'direct'), mentions: [mention(me), mention(carol)] }
  await page.route('**/api/v1/statuses/2/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.route('**/api/v1/statuses/2', (r) => r.fulfill({ json: last }))
  await page.route('**/api/eunha/v1/chats?**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/eunha/v1/chats/messages**', (r) => r.fulfill({ json: [last] }))
  let given = { name: 'Hikers', own: false }
  await page.route('**/api/eunha/v1/chats/name**', (r) => {
    if (r.request().method() === 'PUT') given = { name: r.request().postDataJSON().name, own: true }
    return r.fulfill({ json: given })
  })
  const posted: Record<string, unknown>[] = []
  await page.route('**/api/v1/statuses', (r) => {
    const body = r.request().postDataJSON()
    posted.push(body)
    given = { name: body.chat_name, own: false }
    return r.fulfill({
      json: {
        ...status('3', 'Changed the group name to “Climbers”.', 'direct', me),
        created_at: '2026-01-01T00:01:00.000Z',
        mentions: [mention(bob), mention(carol)],
      },
    })
  })

  await page.goto('/@bob/2')
  await page.getByRole('button', { name: 'Rename group' }).click()
  const field = page.getByRole('textbox', { name: 'Group name' })
  const save = page.getByRole('button', { name: 'Save name' })
  const hint = page.getByText('Everyone will see this name, and a message that you changed it.')
  await expect(hint).toBeVisible()
  // On a phone it goes on to another line rather than being cut off.
  await page.setViewportSize({ width: 320, height: 700 })
  expect(await page.getByRole('heading', { level: 1 }).evaluate((h) => h.scrollWidth - h.clientWidth)).toBeLessThanOrEqual(0)
  // Everyone's name cannot be taken off.
  await field.fill('')
  await expect(save).toBeDisabled()
  await field.fill('Climbers')
  await save.click()
  await expect(page.getByRole('heading', { name: /Climbers/ })).toBeVisible()
  await expect(page.getByText('Changed the group name to “Climbers”.')).toBeVisible()
  expect(posted).toHaveLength(1)
  expect(posted[0]).toMatchObject({
    status: '@bob @carol Changed the group name to “Climbers”.',
    visibility: 'direct',
    chat_name: 'Climbers',
    only_mention: ['3', '4'],
  })

  await page.getByRole('button', { name: 'Rename group' }).click()
  await page.getByRole('checkbox', { name: 'Rename only for me' }).click()
  await expect(page.getByText('Only you see this name.')).toBeVisible()
  await field.fill('Friends')
  await save.click()
  await expect(page.getByRole('heading', { name: /Friends/ })).toBeVisible()
  expect(posted).toHaveLength(1)
})

// A message thread reads like a chat window: oldest at the top, newest at the
// bottom, scrolled to the newest on arrival, with the reply box under it.
test('a message thread opens at its newest message', async ({ page }) => {
  await signedIn(page)
  const at = (n: number) => `2026-01-01T00:${String(n).padStart(2, '0')}:00.000Z`
  const thread = Array.from({ length: 30 }, (_, i) => ({
    ...status(String(i + 1), `message ${i + 1}`, 'direct', i % 2 ? me : bob),
    created_at: at(i),
    mentions: [{ id: i % 2 ? bob.id : me.id, username: i % 2 ? 'bob' : 'alice', acct: i % 2 ? 'bob' : 'alice', url: '' }],
  }))
  const newest = thread.at(-1)!
  await page.route('**/api/v1/statuses/30/context', (r) =>
    // Out of order on purpose: the client sorts by time.
    r.fulfill({ json: { ancestors: thread.slice(0, -1).reverse(), descendants: [] } }),
  )
  await page.route('**/api/v1/statuses/30', (r) => r.fulfill({ json: newest }))

  await page.goto('/@alice/30')
  await expect(page.getByRole('heading', { name: 'Bob', exact: true })).toBeVisible()
  await expect(page.getByText('message 30')).toBeInViewport()
  await expect(page.getByText('message 1', { exact: true })).not.toBeInViewport()
  await expect
    .poll(() => page.evaluate(() => window.innerHeight + window.scrollY - document.documentElement.scrollHeight))
    .toBeGreaterThan(-2)
  const order = await page.getByText(/^message \d+$/).allTextContents()
  expect(order.at(0)).toBe('message 1')
  expect(order.at(-1)).toBe('message 30')
  await expect(page.getByRole('textbox', { name: 'Write a message' })).toBeInViewport()
})

// Opened from the list, which knows whom it is with, a chat is a chat from the
// first: not a post, with a post's placeholders, that turns into one. Its
// messages come all at once, at the newest, and are there at once the next time.
test('a chat opened from the list goes through nothing else', async ({ page }) => {
  await signedIn(page)
  const chat = Array.from({ length: 30 }, (_, i) => ({
    ...status(String(i + 1), `message ${i + 1}`, 'direct', bob),
    created_at: `2026-01-01T00:${String(i).padStart(2, '0')}:00.000Z`,
    mentions: [mention(me)],
  }))
  let unread = true
  await page.route('**/api/eunha/v1/chats?**', (r) =>
    r.fulfill({ json: [{ id: '7', unread, accounts: [bob], account_ids: [bob.id], last_status: chat[29] }] }),
  )
  await page.route('**/api/eunha/v1/chats/read?**', (r) => {
    unread = false
    return r.fulfill({ json: {} })
  })
  // The server answers about the chat only once told to.
  let answer = () => {}
  let told = new Promise<void>((resolve) => { answer = resolve })
  await page.route('**/api/eunha/v1/chats/messages**', async (r) => {
    await told
    await r.fulfill({ json: [...chat].reverse() })
  })
  await page.route('**/api/v1/statuses/30/context', async (r) => {
    await told
    await r.fulfill({ json: { ancestors: chat.slice(0, -1), descendants: [] } })
  })
  await page.route('**/api/v1/statuses/30', async (r) => {
    await told
    await r.fulfill({ json: chat[29] })
  })
  // Every heading the page has had.
  await page.addInitScript(() => {
    const seen = new Set<string>()
    Object.assign(window, { headings: seen })
    new MutationObserver(() => {
      for (const h1 of document.querySelectorAll('h1')) seen.add(h1.textContent ?? '')
    }).observe(document, { childList: true, subtree: true, characterData: true })
  })

  await page.goto('/messages')
  const row = page.locator('.page-frame').getByRole('link', { name: /message 30/ })
  await expect(page.getByLabel('Unread', { exact: true })).toHaveCount(1)
  await row.click()
  const heading = page.getByRole('heading', { name: 'Bob', exact: true })
  await expect(heading).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Write a message' })).toBeInViewport()
  await expect(page.locator('[data-message]')).toHaveCount(0)
  answer()
  await expect(page.locator('[data-message]')).toHaveCount(30)
  await expect(page.getByText('message 30', { exact: true })).toBeInViewport()
  await expect(page.getByText('message 1', { exact: true })).not.toBeInViewport()

  // Back in the list it is read, and it opens again without the server.
  told = new Promise<void>((resolve) => { answer = resolve })
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(row).toBeVisible()
  await expect(page.getByLabel('Unread', { exact: true })).toHaveCount(0)
  await row.click()
  await expect(heading).toBeVisible()
  await expect(page.locator('[data-message]')).toHaveCount(30)
  await expect(page.getByText('message 30', { exact: true })).toBeInViewport()
  answer()

  const headings = await page.evaluate(() => [...(window as unknown as { headings: Set<string> }).headings])
  expect(headings).not.toContain('Post')
})

const mention = (who: typeof bob) => ({ id: who.id, username: who.username, acct: who.acct, url: who.url })
const atHtml = (who: typeof bob) =>
  `<span class="h-card" translate="no"><a href="${who.url}" class="u-url mention">@<span>${who.username}</span></a></span>`

// A thread that goes to the same people throughout is drawn as chat bubbles:
// the reader's on the right, the handles every private mention opens with
// left off, and a run of messages from one person under one time.
test('a message thread with one audience is drawn as chat bubbles', async ({ page }) => {
  await signedIn(page)
  const thread = [
    { ...status('1', 'x', 'direct', bob), created_at: '2026-01-01T09:00:00.000Z', mentions: [mention(me)],
      content: `<p>${atHtml(me)} are you coming saturday?</p>` },
    { ...status('2', 'x', 'direct', bob), created_at: '2026-01-01T09:01:00.000Z', mentions: [mention(me)],
      content: `<p>${atHtml(me)} it's at 3pm, ask ${atHtml(me)} again</p>` },
    { ...status('3', 'x', 'direct', me), created_at: '2026-01-01T09:05:00.000Z', mentions: [mention(bob)],
      in_reply_to_id: '2', content: `<p>${atHtml(bob)} yes, bringing stickers</p>` },
  ]
  await page.route('**/api/v1/statuses/3/context', (r) =>
    r.fulfill({ json: { ancestors: thread.slice(0, 2), descendants: [] } }),
  )
  await page.route('**/api/v1/statuses/3', (r) => r.fulfill({ json: thread[2] }))

  await page.goto('/@alice/3')
  const first = page.locator('[data-message="1"]')
  await expect(first).toHaveText('are you coming saturday?')
  // Only the leading handles go; one mid-sentence is part of what was said.
  await expect(page.locator('[data-message="2"]')).toHaveText("it's at 3pm, ask @alice again")
  const mine = await page.locator('[data-message="3"]').boundingBox()
  const theirs = await first.boundingBox()
  expect(mine!.x).toBeGreaterThan(theirs!.x)
  // Bob's two messages a minute apart are one run with one avatar.
  await expect(page.getByRole('link', { name: 'Bob' })).toHaveCount(1)
})

// Mastodon has no group: each post goes to whom it mentions. When somebody
// answers a chat to other people, that is another conversation, and neither
// shows the other's messages, though they are one thread of replies.
test('a chat and a group that grew out of it stay apart', async ({ page }) => {
  await signedIn(page)
  const carol = account('4', 'carol', 'Carol')
  const thread = [
    { ...status('1', 'just between us', 'direct', bob), created_at: '2026-01-01T09:00:00.000Z', mentions: [mention(me)] },
    { ...status('2', 'carol, join us', 'direct', me), created_at: '2026-01-01T09:01:00.000Z', in_reply_to_id: '1', mentions: [mention(bob), mention(carol)] },
    { ...status('3', 'hello both', 'direct', carol), created_at: '2026-01-01T09:02:00.000Z', in_reply_to_id: '2', mentions: [mention(me), mention(bob)] },
  ]
  for (const [i, s] of thread.entries()) {
    await page.route(`**/api/v1/statuses/${s.id}/context`, (r) =>
      r.fulfill({ json: { ancestors: thread.slice(0, i), descendants: thread.slice(i + 1) } }),
    )
    await page.route(`**/api/v1/statuses/${s.id}`, (r) => r.fulfill({ json: s }))
  }
  const sent: Record<string, unknown>[] = []
  await page.route('**/api/v1/statuses', async (r) => {
    sent.push(r.request().postDataJSON())
    await r.fulfill({ json: { ...status('9', 'x', 'direct', me), mentions: [mention(bob)] } })
  })

  await page.goto('/@bob/1')
  await expect(page.getByRole('heading', { name: 'Bob', exact: true })).toBeVisible()
  await expect(page.locator('[data-message]')).toHaveText(['just between us'])
  // The box answers the chat's newest message, not the group's.
  const box = page.getByRole('textbox', { name: 'Write a message' })
  await box.fill('still us')
  await box.press('Enter')
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ status: '@bob still us', in_reply_to_id: '1', only_mention: ['3'] })

  await page.goto('/@carol/3')
  await expect(page.locator('[data-message]')).toHaveText(['carol, join us', 'hello both'])
})

// A post answered in private is not one of the chat's messages, but it is
// what the chat is about.
test('a public post answered in private is shown above the chat', async ({ page }) => {
  await signedIn(page)
  const post = { ...status('1', 'a public post', 'public', bob), created_at: '2026-01-01T09:00:00.000Z' }
  const answer = { ...status('2', 'a private answer', 'direct', me), created_at: '2026-01-01T09:01:00.000Z', in_reply_to_id: '1', mentions: [mention(bob)] }
  await page.route('**/api/v1/statuses/2/context', (r) => r.fulfill({ json: { ancestors: [post], descendants: [] } }))
  await page.route('**/api/v1/statuses/2', (r) => r.fulfill({ json: answer }))

  await page.goto('/@alice/2')
  await expect(page.getByText('a public post')).toBeVisible()
  await expect(page.locator('[data-message]')).toHaveText(['a private answer'])
})

// Naming somebody in a chat is talking about them: the message still goes only
// to whom the chat is with.
test('naming someone in a chat does not add them to it', async ({ page }) => {
  await signedIn(page)
  const last = { ...status('2', 'lunch?', 'direct', bob), mentions: [mention(me)] }
  await page.route('**/api/v1/statuses/2/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.route('**/api/v1/statuses/2', (r) => r.fulfill({ json: last }))
  let sent: Record<string, unknown> | undefined
  await page.route('**/api/v1/statuses', async (r) => {
    sent = r.request().postDataJSON()
    await r.fulfill({ json: { ...status('9', 'x', 'direct', me), mentions: [mention(bob)] } })
  })

  await page.goto('/@bob/2')
  const box = page.getByRole('textbox', { name: 'Write a message' })
  await box.fill('did you ask @carol?')
  await box.press('Enter')
  await expect.poll(() => sent).toMatchObject({ status: '@bob did you ask @carol?', only_mention: ['3'] })
})

const photo = {
  id: '9', type: 'image', url: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
  preview_url: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', remote_url: null,
  description: 'a photo', blurhash: null,
  meta: { original: { width: 100, height: 100 }, small: { width: 100, height: 100 } },
}

// The handle a picture is sent with is its address, not something said.
test('a picture sent alone shows no handle', async ({ page }) => {
  await signedIn(page)
  const alone = {
    ...status('3', 'x', 'direct', me), content: `<p>${atHtml(bob)}</p>`,
    mentions: [mention(bob)], media_attachments: [photo],
  }
  await page.route('**/api/v1/statuses/3/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.route('**/api/v1/statuses/3', (r) => r.fulfill({ json: alone }))
  await page.route('**/api/eunha/v1/chats**', (r) =>
    r.fulfill({ json: [{ id: '7', unread: false, accounts: [bob], account_ids: [bob.id], last_status: alone }] }),
  )

  await page.goto('/@alice/3')
  const message = page.locator('[data-message="3"]')
  await expect(message.getByRole('button', { name: /a photo/ })).toBeVisible()
  await expect(message.locator('[data-bubble]')).toHaveCount(0)
  await expect(message).not.toContainText('@bob')

  // Nor does its row in Messages, which says that it is a picture. Its caption
  // is not something said either.
  await page.goto('/messages')
  await expect(page.getByText('Photo', { exact: true })).toBeVisible()
  await expect(page.getByText('a photo')).toHaveCount(0)
  await expect(page.getByText('@bob')).toHaveCount(0)
})

test('a message of only media is listed by what it is', async ({ page }) => {
  await signedIn(page)
  const chat = (id: string, media: object[]) => {
    const who = account(id, `p${id}`, `Person ${id}`)
    return {
      id, unread: false, accounts: [who], account_ids: [who.id],
      last_status: { ...status(id, '', 'direct', who), content: '', media_attachments: media },
    }
  }
  const video = { ...photo, type: 'video' }
  await page.route('**/api/eunha/v1/chats**', (r) =>
    r.fulfill({ json: [
      chat('11', [photo, { ...photo, id: '10' }]),
      chat('12', [{ ...video, description: null }]),
      chat('13', [photo, { ...video, id: '10' }]),
    ] }),
  )

  await page.goto('/messages')
  await expect(page.getByRole('link', { name: /Person 11.*2 photos/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Person 12.*Video/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Person 13.*2 attachments/ })).toBeVisible()
})

// A message of the reader's can be edited where it sits. The source keeps the
// handle it opens with, so the edit still goes to the same people.
test('a message bubble can be edited', async ({ page }) => {
  await signedIn(page)
  const mineMsg = {
    ...status('3', 'x', 'direct', me), mentions: [mention(bob)],
    content: `<p>${atHtml(bob)} see you at 3</p>`, media_attachments: [photo],
  }
  await page.route('**/api/v1/statuses/3/context', (r) =>
    r.fulfill({ json: { ancestors: [], descendants: [] } }),
  )
  await page.route('**/api/v1/statuses/3/source', (r) =>
    r.fulfill({ json: { id: '3', text: '@bob see you at 3', spoiler_text: '' } }),
  )
  let sent: Record<string, unknown> | undefined
  await page.route('**/api/v1/statuses/3', async (r) => {
    if (r.request().method() === 'PUT') {
      sent = r.request().postDataJSON()
      return r.fulfill({ json: {
        ...mineMsg, edited_at: '2026-01-01T00:10:00.000Z',
        content: `<p>${atHtml(bob)} see you at 4</p>`,
      } })
    }
    return r.fulfill({ json: mineMsg })
  })

  await page.goto('/@alice/3')
  const bubble = page.locator('[data-message="3"] [data-bubble]')
  await expect(bubble).toHaveText('see you at 3')
  await bubble.hover()
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Edit' }).click()
  const box = page.locator('textarea:not([aria-label="Write a message"])')
  await expect(box).toHaveValue('@bob see you at 3')
  await box.fill('@bob see you at 4')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(bubble).toContainText('see you at 4')
  await expect(bubble).toContainText('(edited)')
  // The edit keeps the picture, and whom the message is with.
  expect(sent).toMatchObject({ status: '@bob see you at 4', media_ids: ['9'], only_mention: ['3'] })
  // Nor does it lose a poll, or uncover what was hidden.
  expect(sent).toMatchObject({ keep_poll: true, sensitive: false })
  // Left out, so that the server keeps the one it has; there is no picker.
  expect(sent).not.toHaveProperty('language')
})

// As in a chat, a picture stands on its own, outside the bubble, and what
// was said about it goes in a bubble under it.
test('a message puts its media outside the bubble and its text under it', async ({ page }) => {
  await signedIn(page)
  const withPhoto = {
    ...status('3', 'look at this', 'direct', bob), mentions: [mention(me)],
    media_attachments: [{
      id: '9', type: 'image', url: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
      preview_url: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', remote_url: null,
      description: 'a photo', blurhash: null,
      meta: { original: { width: 100, height: 100 }, small: { width: 100, height: 100 } },
    }],
  }
  await page.route('**/api/v1/statuses/3/context', (r) =>
    r.fulfill({ json: { ancestors: [], descendants: [] } }),
  )
  await page.route('**/api/v1/statuses/3', (r) => r.fulfill({ json: withPhoto }))

  await page.goto('/@bob/3')
  const bubble = page.locator('[data-message="3"]')
  const image = bubble.getByRole('img', { name: 'a photo' }).or(bubble.getByRole('button', { name: /a photo/ })).first()
  const text = bubble.getByText('look at this')
  await expect(text).toBeVisible()
  const imageBox = await image.boundingBox()
  const textBox = await text.boundingBox()
  expect(textBox!.y).toBeGreaterThan(imageBox!.y)
  expect(await image.evaluate((el) => !!el.closest('[data-bubble]'))).toBe(false)
  expect(await text.evaluate((el) => !!el.closest('[data-bubble]'))).toBe(true)
})

// A thread is answered where it is read, as in a chat: the box at the foot
// sends on Enter, to the people the thread goes to, without showing their
// handles. A bubble's Reply points the box at that message instead.
test('a message thread is answered from the box at its foot', async ({ page }) => {
  await signedIn(page)
  const thread = [
    { ...status('1', 'x', 'direct', bob), created_at: '2026-01-01T09:00:00.000Z', mentions: [mention(me)],
      content: `<p>${atHtml(me)} lunch?</p>` },
    { ...status('2', 'x', 'direct', bob), created_at: '2026-01-01T09:01:00.000Z', mentions: [mention(me)],
      content: `<p>${atHtml(me)} or dinner</p>` },
  ]
  await page.route('**/api/v1/statuses/2/context', (r) =>
    r.fulfill({ json: { ancestors: thread.slice(0, 1), descendants: [] } }),
  )
  await page.route('**/api/v1/statuses/2', (r) => r.fulfill({ json: thread[1] }))
  const sent: Record<string, unknown>[] = []
  await page.route('**/api/v1/statuses', async (r) => {
    sent.push(r.request().postDataJSON())
    await r.fulfill({ json: { ...status('9', 'x', 'direct', me), created_at: '2026-01-01T09:02:00.000Z', mentions: [mention(bob)] } })
  })

  await page.goto('/@bob/2')
  const box = page.getByRole('textbox', { name: 'Write a message' })
  await expect(box).toHaveValue('')
  await box.fill('dinner')
  await box.press('Enter')
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ status: '@bob dinner', visibility: 'direct', in_reply_to_id: '2' })
  await expect(box).toHaveValue('')

  // Shift+Enter is a new line, not a send.
  await box.fill('line one')
  await box.press('Shift+Enter')
  expect(sent.length).toBe(1)

  await box.fill('')
  await page.locator('[data-message="1"]').hover()
  await page.getByRole('button', { name: 'Reply', exact: true }).first().click()
  await expect(page.getByText('Bob: lunch?')).toBeVisible()
  await expect(box).toBeFocused()
  await box.fill('yes')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => sent.length).toBe(2)
  expect(sent[1]).toMatchObject({ status: '@bob yes', in_reply_to_id: '1' })
})

// The tab bar is under a phone's keyboard, and the box is to be right above it,
// not above where the bar was. Playwright has no keyboard to raise: the page is
// told that what is seen of it has shrunk, as a phone tells it.
test.describe('on a phone', () => {
  test.use({ viewport: { width: 393, height: 740 }, hasTouch: true, isMobile: true })

  test('the box keeps no room for the tab bar while the keyboard is up', async ({ page }) => {
    await signedIn(page)
    const only = { ...status('1', 'lunch?', 'direct', bob), mentions: [mention(me)] }
    await page.route('**/api/v1/statuses/1/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
    await page.route('**/api/v1/statuses/1', (r) => r.fulfill({ json: only }))
    await page.goto('/@bob/1')
    await expect(page.getByRole('textbox', { name: 'Write a message' })).toBeVisible()
    const bar = page.locator('.tab-bar')
    const room = () => page.evaluate(() => {
      const probe = document.createElement('div')
      probe.style.cssText = 'position:fixed;height:var(--tab-bar-height)'
      document.body.append(probe)
      const { height } = probe.getBoundingClientRect()
      probe.remove()
      return height
    })
    const see = (part: number) => page.evaluate((part) => {
      Object.defineProperty(visualViewport!, 'height', { configurable: true, value: innerHeight * part })
      visualViewport!.dispatchEvent(new Event('resize'))
    }, part)

    await expect(bar).toBeVisible()
    expect(await room()).toBeGreaterThan(0)
    await see(0.5)
    await expect(bar).toBeHidden()
    expect(await room()).toBe(0)
    await see(1)
    await expect(bar).toBeVisible()
    expect(await room()).toBeGreaterThan(0)
  })
})

// `/messages/@acct`, where a profile's Message button leads, is the chat with
// that person: their conversation when there is one, opened as its thread.
test('the conversation with an account opens as its thread', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: bob }))
  const asked: string[][] = []
  await page.route('**/api/eunha/v1/chats?**', (r) => {
    const ids = new URL(r.request().url()).searchParams.getAll('account_ids[]')
    if (ids.length) asked.push(ids)
    return r.fulfill({
      json: [{ id: '7', unread: false, accounts: [bob], account_ids: [bob.id], last_status: { ...status('2', 'just us', 'direct'), mentions: [mention(me)] } }],
    })
  })
  await page.route('**/api/v1/statuses/2/context', (r) =>
    r.fulfill({ json: { ancestors: [], descendants: [] } }),
  )
  await page.route('**/api/v1/statuses/2', (r) =>
    r.fulfill({ json: { ...status('2', 'just us', 'direct'), mentions: [mention(me)] } }),
  )

  await page.goto('/messages/@bob')
  await expect(page).toHaveURL(/\/@bob\/2$/)
  expect(asked[0]).toEqual(['3'])
  await expect(page.getByText('just us')).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Write a message' })).toBeVisible()
})

// With no conversation yet, the same view waits empty, the box ready, and the
// first message starts the thread it then moves to.
test('a conversation with an account is started from its empty view', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: bob }))
  await page.route('**/api/eunha/v1/chats**', (r) => r.fulfill({ json: [] }))
  const sent: Record<string, unknown>[] = []
  await page.route('**/api/v1/statuses', async (r) => {
    sent.push(r.request().postDataJSON())
    await r.fulfill({ json: { ...status('9', 'hi', 'direct', me), mentions: [mention(bob)] } })
  })
  await page.route('**/api/v1/statuses/9/context', (r) =>
    r.fulfill({ json: { ancestors: [], descendants: [] } }),
  )
  await page.route('**/api/v1/statuses/9', (r) =>
    r.fulfill({ json: { ...status('9', 'hi', 'direct', me), mentions: [mention(bob)] } }),
  )

  await page.goto('/messages/@bob')
  await expect(page.getByRole('heading', { name: 'Bob', exact: true })).toBeVisible()
  await expect(page.getByText('No messages with Bob yet.')).toBeVisible()
  const box = page.getByRole('textbox', { name: 'Write a message' })
  await expect(box).toBeFocused()
  await box.fill('hi')
  await box.press('Enter')
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ status: '@bob hi', visibility: 'direct' })
  expect(sent[0].in_reply_to_id).toBeUndefined()
  await expect(page).toHaveURL(/\/@alice\/9$/)
})

// A chat is everything between the same people. A new message to somebody the
// reader already has a chat with goes on with it, and what either of them
// started afresh, as other apps do with every new message, is in it too.
test('a new message goes on with the chat its people have', async ({ page }) => {
  await signedIn(page)
  await searchable(page, [bob])
  const theirs = (id: string, text: string) => ({
    ...status(id, text, 'direct', bob), created_at: `2026-01-01T09:0${id}:00.000Z`, mentions: [mention(me)],
  })
  // Three threads, no message answering another.
  const chat = [theirs('4', 'and another'), theirs('3', 'a new thread'), theirs('2', 'the first thread')]
  const posted = {
    ...status('5', 'still here', 'direct', me), created_at: '2026-01-01T09:05:00.000Z',
    in_reply_to_id: '4', mentions: [mention(bob)],
  }
  await page.route('**/api/eunha/v1/chats?**', (r) =>
    r.fulfill({ json: [{ id: '7', unread: false, accounts: [bob], account_ids: [bob.id], last_status: chat[0] }] }),
  )
  await page.route('**/api/eunha/v1/chats/messages**', (r) => {
    const params = new URL(r.request().url()).searchParams
    expect(params.getAll('account_ids[]').sort()).toEqual(['1', '3'])
    if (params.get('max_id') === '2') return r.fulfill({ json: [theirs('1', 'long ago')] })
    return r.fulfill({
      json: chat,
      headers: { Link: '<http://localhost/api/eunha/v1/chats/messages?max_id=2>; rel="next"' },
    })
  })
  let sent: Record<string, unknown> | undefined
  await page.route('**/api/v1/statuses', async (r) => {
    sent = r.request().postDataJSON()
    await r.fulfill({ json: posted })
  })
  await page.route('**/api/v1/statuses/5/context', (r) =>
    r.fulfill({ json: { ancestors: [chat[0]], descendants: [] } }),
  )
  await page.route('**/api/v1/statuses/4/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.route('**/api/v1/statuses/4', (r) => r.fulfill({ json: chat[0] }))
  await page.route('**/api/v1/statuses/5', (r) => r.fulfill({ json: posted }))

  await page.goto('/messages')
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.getByRole('combobox', { name: 'Recipients' }).fill('bob')
  await page.getByRole('option', { name: /Bob/ }).click()
  await expect(page).toHaveURL(/\/@bob\/4$/)
  await page.getByRole('textbox', { name: 'Write a message' }).fill('still here')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => sent).toMatchObject({ in_reply_to_id: '4', only_mention: ['3'] })

  // The server has not filed the new message yet, and it is shown all the same.
  await expect(page.locator('[data-message]')).toHaveText([
    'the first thread', 'a new thread', 'and another', 'still here',
  ])
  await page.getByRole('button', { name: 'Show earlier messages' }).click()
  await expect(page.locator('[data-message]').first()).toHaveText('long ago')
  await expect(page.locator('[data-message]')).toHaveCount(5)
  await expect(page.getByRole('button', { name: 'Show earlier messages' })).toHaveCount(0)
})

// A chat is a conversation as it happens: what the other person says shows
// without a reload, and is read by being on screen. Messages and its badge
// hear of it too.
test('an open chat shows messages as they arrive', async ({ page }) => {
  await signedIn(page)
  const say = (n: number, who = bob) => ({
    ...status(String(n), `message ${n}`, 'direct', who),
    created_at: `2026-01-01T09:${String(n).padStart(2, '0')}:00.000Z`,
    mentions: [mention(who === me ? bob : me)],
  })
  const chat = Array.from({ length: 30 }, (_, i) => say(i + 1))
  let unread = false
  let reads = 0
  const row = () => ({ id: '7', unread, accounts: [bob], account_ids: [bob.id], last_status: chat.at(-1) })
  await page.route('**/api/eunha/v1/chats?**', (r) => r.fulfill({ json: [row()] }))
  await page.route('**/api/eunha/v1/chats/unread_count', (r) =>
    r.fulfill({ json: { count: unread ? 1 : 0 } }),
  )
  await page.route('**/api/eunha/v1/chats/read?**', (r) => {
    reads++
    unread = false
    return r.fulfill({ json: {} })
  })
  await page.route('**/api/eunha/v1/chats/messages**', (r) => r.fulfill({ json: [...chat].reverse() }))
  await page.route('**/api/v1/statuses/30/context', (r) =>
    r.fulfill({ json: { ancestors: [], descendants: [] } }),
  )
  await page.route('**/api/v1/statuses/30', (r) => r.fulfill({ json: chat[29] }))
  const streams = await streaming(page)
  const arrive = (n: number) => {
    chat.push(say(n))
    unread = true
    streams.send('direct', 'conversation', row())
  }

  await page.goto('/@bob/30')
  await expect(page.getByText('message 30', { exact: true })).toBeInViewport()
  await streams.ready('direct')
  await streams.ready('user')

  // At the newest message, the next one comes into view and is read.
  arrive(31)
  await expect(page.getByText('message 31', { exact: true })).toBeInViewport()
  await expect.poll(() => reads).toBe(1)

  // Further up, the page stays there, and the chat is unread until the
  // reader comes down to it.
  await page.mouse.move(600, 300)
  await page.mouse.wheel(0, -10_000)
  await expect(page.getByText('message 1', { exact: true })).toBeInViewport()
  arrive(32)
  await expect(page.getByText('message 32', { exact: true })).toBeAttached()
  await expect(page.getByText('message 1', { exact: true })).toBeInViewport()
  await expect(page.locator('aside').getByLabel('1 unread')).toBeVisible()
  expect(reads).toBe(1)
  await page.mouse.wheel(0, 20_000)
  await expect.poll(() => reads).toBe(2)
  await expect(page.locator('aside').getByLabel('1 unread')).toHaveCount(0)

  // An edit and a deletion show too, and the box no longer answers what is
  // gone.
  streams.send('user', 'status.update', { ...say(31), content: '<p>message 31, corrected</p>' })
  await expect(page.locator('[data-message="31"]')).toHaveText('message 31, corrected')
  streams.send('user', 'delete', '32')
  await expect(page.locator('[data-message="32"]')).toHaveCount(0)
})

// Who reacted to which message is said under it: in a chat of two as in a
// group, a plain like as a reaction, and as it happens.
test('a message shows who reacted to it', async ({ page }) => {
  await signedIn(page)
  const carol = account('4', 'carol@misskey.invalid', 'Carol')
  const say = (id: string, text: string, reactedBy?: unknown[]) => ({
    ...status(id, text, 'direct', me), created_at: `2026-01-01T09:0${id}:00.000Z`,
    mentions: [mention(bob), mention(carol)],
    ...(reactedBy ? { reacted_by: reactedBy, favourites_count: reactedBy.length } : {}),
  })
  const like = { name: null, account: bob }
  const chat = [
    say('1', 'lunch?', [like, { name: '👍', account: carol }, { name: '❤️', account: me }]),
    say('2', 'or dinner'),
  ]
  await page.route('**/api/eunha/v1/chats/messages**', (r) => r.fulfill({ json: [...chat].reverse() }))
  await page.route('**/api/v1/statuses/2/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.route('**/api/v1/statuses/2', (r) => r.fulfill({ json: chat[1] }))
  const streams = await streaming(page)

  await page.goto('/@alice/2')
  const on = (id: string) => page.locator(`[data-message="${id}"]`).getByRole('button', { name: /^Reactions/ })
  // A like is a red heart, as the reaction that looks like one is.
  await expect(on('1')).toHaveAccessibleName('Reactions: ❤️ Bob, You; 👍 Carol')
  await expect(on('2')).toHaveCount(0)

  // Pressing it lists them.
  await on('1').click()
  const list = page.getByRole('dialog', { name: 'Reactions' })
  await expect(list.getByRole('link')).toHaveCount(3)
  await expect(list.getByRole('link', { name: /Carol/ })).toHaveAttribute('href', '/@carol@misskey.invalid')
  await page.keyboard.press('Escape')
  await expect(list).toHaveCount(0)

  // One that comes while the chat is open shows, and so does its going.
  await streams.ready('user')
  const update = (changed: unknown) => streams.send('user', 'status.update', changed)
  update(say('2', 'or dinner', [like]))
  await expect(on('2')).toHaveAccessibleName('Reactions: ❤️ Bob')
  await expect(on('2')).toBeInViewport()
  update(say('2', 'or dinner'))
  await expect(on('2')).toHaveCount(0)
})

// A message is reacted to from the button beside it, or by holding a finger on
// it: a few emoji, and the picker for the rest. One reaction each, and the
// same emoji again takes it back.
test('a message is reacted to with any emoji', async ({ page }) => {
  await signedIn(page)
  let reacted: string | null = null
  const message = () => ({
    ...status('1', 'lunch?', 'direct', bob),
    mentions: [mention(me)],
    ...(reacted === null
      ? {}
      : { favourited: true, favourites_count: 1, reacted_by: [{ name: reacted, account: me }] }),
  })
  await page.route('**/api/v1/custom_emojis', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/eunha/v1/chats/messages**', (r) => r.fulfill({ json: [message()] }))
  await page.route('**/api/v1/statuses/1/context', (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.route('**/api/v1/statuses/1', (r) => r.fulfill({ json: message() }))
  await page.route('**/api/v1/statuses/1/unfavourite', (r) => {
    reacted = null
    return r.fulfill({ json: message() })
  })
  await page.route('**/api/v1/pleroma/statuses/1/reactions/**', (r) => {
    expect(r.request().method()).toBe('PUT')
    reacted = decodeURIComponent(new URL(r.request().url()).pathname.split('/').pop()!)
    return r.fulfill({ json: message() })
  })

  await page.goto('/@bob/1')
  const bubble = page.locator('[data-message="1"]')
  const reactions = bubble.getByRole('button', { name: /^Reactions/ })
  const react = page.getByRole('button', { name: 'React', exact: true })
  const bar = page.getByRole('dialog', { name: 'React', exact: true })
  await bubble.hover()
  await react.click()
  await bar.getByRole('button', { name: '👍' }).click()
  await expect(bar).toHaveCount(0)
  await expect(reactions).toHaveAccessibleName('Reactions: 👍 You')

  // Any other, from the picker, takes its place.
  await react.click()
  await bar.getByRole('button', { name: 'More emoji' }).click()
  await page.getByRole('searchbox', { name: 'Search emoji' }).fill('tada')
  await page.getByRole('region', { name: 'Search results' }).getByRole('button', { name: /^🎉 / }).click()
  await expect(bar).toHaveCount(0)
  await expect(reactions).toHaveAccessibleName('Reactions: 🎉 You')

  // The heart beside the message takes its place too, rather than undoing it.
  const heart = page.getByRole('button', { name: 'Like', exact: true })
  await expect(heart).toHaveAttribute('aria-pressed', 'false')
  await heart.click()
  await expect(reactions).toHaveAccessibleName('Reactions: ❤️ You')

  // A finger held on the message, and lifted, leaves the emoji open.
  const box = (await bubble.boundingBox())!
  const finger = {
    pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true,
    clientX: box.x + 5, clientY: box.y + 5,
  }
  await bubble.dispatchEvent('pointerdown', finger)
  await expect(bar).toBeVisible()
  await bubble.dispatchEvent('pointerup', finger)
  const own = bar.getByRole('button', { name: '❤️' })
  await expect(own).toHaveAttribute('aria-pressed', 'true')
  await own.click()
  await expect(reactions).toHaveCount(0)
})

test('deleting a chat asks first', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/eunha/v1/chats?**', (r) =>
    r.fulfill({ json: [{ id: '7', unread: false, accounts: [bob], account_ids: [bob.id], last_status: status('1', 'from bob', 'direct') }] }),
  )
  let deleted = 0
  await page.route('**/api/eunha/v1/chats?**', (r) => {
    if (r.request().method() !== 'DELETE') return r.fallback()
    // By whom it is with, not by the id of one of its conversations.
    expect(new URL(r.request().url()).searchParams.getAll('account_ids[]')).toEqual(['3'])
    deleted++
    return r.fulfill({ json: {} })
  })
  await page.goto('/messages')
  const row = page.getByRole('button', { name: 'Delete conversation with Bob' })
  await row.click()
  const question = page.getByRole('alertdialog', { name: 'Delete your conversation with Bob?' })
  await question.getByRole('button', { name: 'Cancel' }).click()
  await expect(question).toHaveCount(0)
  expect(deleted).toBe(0)

  await row.click()
  await question.getByRole('button', { name: 'Delete' }).click()
  await expect(row).toHaveCount(0)
  expect(deleted).toBe(1)
})

// The server may go on listing the chat for a moment after its last message.
test('deleting the last message of a chat goes back to the list without it', async ({ page }) => {
  await signedIn(page)
  const messages = ['1', '2'].map((id) => ({ ...status(id, `mine ${id}`, 'direct', me), mentions: [mention(bob)] }))
  await page.route('**/api/eunha/v1/chats?**', (r) =>
    r.fulfill({ json: [{ id: '7', unread: false, accounts: [bob], account_ids: [bob.id], last_status: messages[1] }] }),
  )
  await page.route('**/api/eunha/v1/chats/messages**', (r) => r.fulfill({ json: [...messages].reverse() }))
  await page.route('**/api/v1/statuses/2/context', (r) => r.fulfill({ json: { ancestors: [messages[0]], descendants: [] } }))
  await page.route('**/api/v1/statuses/*', (r) =>
    r.fulfill({ json: messages.find((m) => r.request().url().endsWith(`/${m.id}`)) }),
  )

  await page.goto('/messages')
  const row = page.locator('.page-frame').getByRole('link', { name: /mine 2/ })
  await row.click()
  const remove = async (id: string) => {
    const message = page.locator(`[data-message="${id}"]`)
    await message.locator('[data-bubble]').hover()
    // Its buttons are beside it.
    await message.locator('..').getByRole('button', { name: 'More', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await page.getByRole('alertdialog', { name: 'Delete this message?' }).getByRole('button', { name: 'Delete' }).click()
    await expect(page.locator(`[data-message="${id}"]`)).toHaveCount(0)
  }
  await remove('1')
  await expect(page).toHaveURL(/\/@alice\/2$/)
  await remove('2')
  await expect(page).toHaveURL(/\/messages$/)
  await expect(page.getByText('No messages yet.')).toBeVisible()
  await expect(row).toHaveCount(0)
})

test('the Messages list moves a chat to the top when a message arrives', async ({ page }) => {
  await signedIn(page)
  const carol = account('4', 'carol', 'Carol')
  let chats = [
    { id: '8', unread: false, accounts: [carol], account_ids: [carol.id], last_status: status('2', 'from carol', 'direct', carol) },
    { id: '7', unread: false, accounts: [bob], account_ids: [bob.id], last_status: status('1', 'from bob', 'direct') },
  ]
  await page.route('**/api/eunha/v1/chats?**', (r) => r.fulfill({ json: chats }))
  const streams = await streaming(page)
  await page.goto('/messages')
  const names = page.getByRole('button', { name: /^Delete conversation with/ })
  await expect(names).toHaveCount(2)
  await expect(names.first()).toHaveAccessibleName('Delete conversation with Carol')
  await streams.ready('direct')

  // Bob starts a new thread, which is still his one chat.
  const next = { id: '9', unread: true, accounts: [bob], account_ids: [bob.id], last_status: status('3', 'from bob again', 'direct') }
  chats = [next, chats[0]]
  streams.send('direct', 'conversation', next)
  await expect(page.getByText('from bob again')).toBeVisible()
  await expect(names).toHaveCount(2)
  await expect(names.first()).toHaveAccessibleName('Delete conversation with Bob')
})

// Other people are another chat: writing to more of them from a group starts
// a conversation, and answers nothing said in the group.
test('a chat with more people is a new conversation', async ({ page }) => {
  await signedIn(page)
  const carol = account('4', 'carol', 'Carol')
  const dave = account('5', 'dave', 'Dave')
  await searchable(page, [bob, carol, dave])
  const old = {
    ...status('1', 'just us three', 'direct', bob), created_at: '2026-01-01T09:00:00.000Z',
    mentions: [mention(me), mention(carol)],
  }
  const posted = {
    ...status('2', 'welcome', 'direct', me), created_at: '2026-01-01T09:01:00.000Z',
    mentions: [mention(bob), mention(carol), mention(dave)],
  }
  await page.route('**/api/v1/accounts?**', (r) => r.fulfill({ json: [carol, bob] }))
  await page.route('**/api/eunha/v1/chats?**', (r) => {
    const ids = new URL(r.request().url()).searchParams.getAll('account_ids[]')
    return r.fulfill({ json: ids.includes('5') ? [] : [{ id: '7', unread: false, accounts: [bob, carol], account_ids: [bob.id, carol.id], last_status: old }] })
  })
  await page.route('**/api/eunha/v1/chats/messages**', (r) => {
    const ids = new URL(r.request().url()).searchParams.getAll('account_ids[]')
    return r.fulfill({ json: ids.includes('5') ? [posted] : [old] })
  })
  for (const s of [old, posted]) {
    await page.route(`**/api/v1/statuses/${s.id}/context`, (r) => r.fulfill({ json: { ancestors: [], descendants: [] } }))
    await page.route(`**/api/v1/statuses/${s.id}`, (r) => r.fulfill({ json: s }))
  }
  const sent: Record<string, unknown>[] = []
  await page.route('**/api/v1/statuses', async (r) => {
    sent.push(r.request().postDataJSON())
    await r.fulfill({ json: posted })
  })

  await page.goto('/@bob/1')
  await page.getByRole('button', { name: 'Start a new chat with more people' }).click()
  const dialog = page.getByRole('dialog', { name: 'Create group' })
  await expect(dialog.getByRole('button', { name: /^Remove/ })).toHaveCount(2)
  await dialog.getByRole('combobox', { name: 'Recipients' }).fill('dave')
  await page.getByRole('option', { name: /Dave/ }).click()
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page).toHaveURL(/\/messages\/@bob,@carol,@dave$/)
  // The address changes before the chat it was opened from is gone, with a box
  // of the same name.
  await expect(page.getByText(/^No messages with/)).toBeVisible()
  await page.getByRole('textbox', { name: 'Write a message' }).fill('welcome')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ status: '@bob @carol @dave welcome', only_mention: ['3', '4', '5'] })
  expect(sent[0].in_reply_to_id).toBeUndefined()
  await expect(page).toHaveURL(/\/@alice\/2$/)
  await expect(page.locator('[data-message]')).toHaveText(['welcome'])
})
