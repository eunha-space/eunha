import { expect, test } from '@playwright/test'

const account = (id: string, acct: string, name: string) => ({
  id,
  username: acct,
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
})

const me = account('1', 'alice', 'Alice')
const sage = account('3', 'sage', 'Sage')

const privateStatus = {
  id: '7',
  created_at: '2026-01-01T00:00:00.000Z',
  in_reply_to_id: null,
  in_reply_to_account_id: null,
  sensitive: false,
  spoiler_text: '',
  visibility: 'private',
  language: 'en',
  uri: 'https://example.invalid/users/sage/statuses/7',
  url: 'https://example.invalid/@sage/7',
  replies_count: 0,
  reblogs_count: 0,
  favourites_count: 0,
  edited_at: null,
  content: '<p>a followers-only thought</p>',
  reblog: null,
  account: sage,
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
}

async function signedIn(page: import('@playwright/test').Page, timeline: unknown[] = []) {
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
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: timeline }))
}

// Who will see the post, said where that is not simply everyone. Nothing in the
// composer changes it: the account's setting does.
const reach = (page: import('@playwright/test').Page) => page.getByTestId('compose-reach')

// An account as `verify_credentials` gives it.
const signedInAs = (page: import('@playwright/test').Page, extra: object, source: object) =>
  page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...me, ...extra, source } }),
  )
const protectedAccount = (page: import('@playwright/test').Page) =>
  signedInAs(page, { locked: true }, { privacy: 'private', protected: true })

const followedBy = (page: import('@playwright/test').Page, follows: boolean) =>
  page.route('**/api/v1/accounts/relationships**', (r) =>
    r.fulfill({ json: [{ id: sage.id, following: true, followed_by: follows }] }),
  )

// What the composer sends, in order.
async function sentPosts(page: import('@playwright/test').Page) {
  const sent: Record<string, unknown>[] = []
  await page.route('**/api/v1/statuses', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: { ...privateStatus, id: '9' } })
  })
  return sent
}

// What an account whose default is a message opens the composer as.
const newMessage = async (page: import('@playwright/test').Page) => {
  await signedInAs(page, {}, { privacy: 'direct' })
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'New message' })).toBeVisible()
}

// The setting for the whole account decides, as on X, and an open account's
// posts are public, which needs no saying.
test('a post is public, with no audience to choose', async ({ page }) => {
  await signedIn(page)
  const sent = await sentPosts(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('textbox').fill('for all')
  await expect(page.locator('.compose-panel').getByText(/Visible to|Followers|Quiet public/)).toHaveCount(0)
  await expect(reach(page)).toHaveCount(0)
  await page.getByRole('textbox').press('ControlOrMeta+Enter')
  await expect.poll(() => sent).toMatchObject([{ visibility: 'public', quote_approval_policy: 'public' }])
})

test('a protected account posts to followers alone, and is told so', async ({ page }) => {
  await signedIn(page)
  await protectedAccount(page)
  const sent = await sentPosts(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await expect(reach(page)).toHaveText('Only your followers can see this.')
  await expect(reach(page).getByRole('button')).toHaveCount(0)
  await page.getByRole('textbox').fill('for followers')
  await page.getByRole('textbox').press('ControlOrMeta+Enter')
  await expect.poll(() => sent).toMatchObject([{ visibility: 'private', quote_approval_policy: 'nobody' }])
})

// A followers-only post reaches nobody it only names, so whoever is answered
// may never see the answer, which the writer would not guess.
for (const follows of [false, true]) {
  test(`a protected account answering someone who ${follows ? 'follows it is told nothing more' : 'does not follow it is told so'}`, async ({ page }) => {
    await signedIn(page, [{ ...privateStatus, visibility: 'unlisted' }])
    await protectedAccount(page)
    await followedBy(page, follows)
    const sent = await sentPosts(page)
    await page.goto('/')
    const asked = page.waitForResponse('**/api/v1/accounts/relationships**')
    await page.getByRole('button', { name: 'Reply' }).first().click()
    await asked
    await expect(reach(page)).toHaveText(
      follows
        ? 'Only your followers can see this.'
        : 'Only your followers can see this. Sage does not follow you, so they will not see your reply.',
    )
    await page.getByRole('textbox').fill('@sage hello')
    await page.getByRole('textbox').press('ControlOrMeta+Enter')
    await expect.poll(() => sent).toMatchObject([{ visibility: 'private' }])
  })
}

// Answering a quiet public post does not make the answer louder than it.
test('a reply to a quiet public post is quiet public', async ({ page }) => {
  await signedIn(page, [{ ...privateStatus, visibility: 'unlisted' }])
  const sent = await sentPosts(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Reply' }).first().click()
  await expect(reach(page)).toHaveText(/stays out of public feeds and search/)
  await page.getByRole('textbox').fill('quietly')
  await page.getByRole('textbox').press('ControlOrMeta+Enter')
  await expect.poll(() => sent).toMatchObject([{ visibility: 'unlisted' }])
})

// A default set on Mastodon or in another app is not made any wider here.
for (const [privacy, says] of [
  ['unlisted', /stays out of public feeds and search/],
  ['private', 'Only your followers can see this.'],
] as const) {
  test(`an account whose default is ${privacy} keeps it`, async ({ page }) => {
    await signedIn(page)
    await signedInAs(page, {}, { privacy })
    const sent = await sentPosts(page)
    await page.goto('/')
    await page.getByRole('button', { name: 'New post', exact: true }).click()
    await expect(reach(page)).toHaveText(says)
    await page.getByRole('textbox').fill('as before')
    await page.getByRole('textbox').press('ControlOrMeta+Enter')
    await expect.poll(() => sent).toMatchObject([{ visibility: privacy }])
  })
}

// Turning one into a post could publish something written in private.
test('a message cannot be turned into a post', async ({ page }) => {
  await signedIn(page)
  await newMessage(page)
  await expect(page.locator('.compose-panel').getByRole('button', { name: 'More', exact: true })).toHaveCount(0)
})

// As on X, a reply follows its own author's setting. Kept to the followers of
// whoever answers, it would not reach the author of the post, who may not be
// one of them.
test('a reply to a followers-only post is public, and says so', async ({ page }) => {
  await signedIn(page, [privateStatus])
  const sent = await sentPosts(page)
  await page.goto('/')

  await page.getByRole('button', { name: 'Reply' }).first().click()
  await expect(reach(page)).toHaveText(
    "Anyone can see your reply. Only people following @sage can see the post you're replying to.",
  )
  await page.getByRole('textbox').fill('@sage congratulations')
  await page.getByRole('textbox').press('ControlOrMeta+Enter')
  await expect.poll(() => sent).toMatchObject([{ visibility: 'public', in_reply_to_id: '7' }])
})

test('a protected account answers a followers-only post for its own followers', async ({ page }) => {
  await signedIn(page, [privateStatus])
  await protectedAccount(page)
  const sent = await sentPosts(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Reply' }).first().click()
  await expect(reach(page)).toContainText('Only your followers can see this.')
  await page.getByRole('textbox').fill('@sage congratulations')
  await page.getByRole('textbox').press('ControlOrMeta+Enter')
  await expect.poll(() => sent).toMatchObject([{ visibility: 'private' }])
})

// Whose followers see one's own post needs no saying.
test('a reply to your own followers-only post says only who sees the reply', async ({ page }) => {
  await signedIn(page, [{ ...privateStatus, account: me }])
  await page.goto('/')

  await page.getByRole('button', { name: 'Reply' }).first().click()
  await expect(reach(page)).toHaveText('Anyone can see your reply.')
})

// Minimising sets the composer aside without discarding it — that is the only
// reason to have the state at all, so the draft is what the test checks.
// Closing a draft asks first, as x.com does: from the close button, the
// dimmed page or Escape. An empty one closes at once.
test('closing a post asks whether to save it', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('textbox')).toHaveCount(0)

  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('textbox').fill('a draft worth keeping')
  await page.locator('.compose-backdrop').click({ position: { x: 5, y: 5 } })
  const prompt = page.getByRole('alertdialog', { name: 'Save this post?' })
  await expect(prompt).toBeVisible()
  await prompt.getByRole('button', { name: 'Resume draft' }).click()
  await expect(page.getByRole('textbox')).toHaveValue('a draft worth keeping')

  await page.keyboard.press('Escape')
  await expect(prompt).toBeVisible()
  await prompt.getByRole('button', { name: 'Discard' }).click()
  await expect(page.getByRole('textbox')).toHaveCount(0)
  await expect(page.locator('.compose-backdrop')).toHaveCount(0)
})

test('the composer posts its content warning and sensitivity', async ({ page }) => {
  await signedIn(page)
  let posted: Record<string, unknown> | null = null
  await page.route('**/api/v1/statuses', async (route) => {
    posted = route.request().postDataJSON()
    await route.fulfill({ json: { ...privateStatus, id: '9' } })
  })

  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('button', { name: 'Content warning', exact: true }).click()
  await page.getByRole('textbox', { name: 'Content warning' }).fill('Plot details')
  await page.getByPlaceholder('What would you like to say?').fill('The ending')

  // Marking media sensitive is offered once there is some.
  const sensitive = page.getByRole('checkbox', { name: 'Mark media as sensitive' })
  await expect(sensitive).toHaveCount(0)
  const media = {
    id: 'm1', type: 'image', url: 'https://example.invalid/m1.png', preview_url: 'https://example.invalid/m1.png',
    remote_url: null, meta: null, description: null, blurhash: null,
  }
  await page.route('**/api/v2/media', (route) => route.fulfill({ json: media }))
  // masto.js asks after an upload whether it is processed, and only then
  // hands the attachment to the composer.
  await page.route('**/api/v1/media/m1', (route) => route.fulfill({ json: media }))
  await page.locator('input[type=file]').setInputFiles({ name: 'm1.png', mimeType: 'image/png', buffer: Buffer.from('png') })
  await sensitive.click()
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  await expect.poll(() => posted).toMatchObject({
    status: 'The ending',
    spoiler_text: 'Plot details',
    sensitive: true,
  })
})

// Form data has no `undefined`: a caption passed as one was saved, and posted,
// as the word "undefined".
test('an attached image starts with no caption', async ({ page }) => {
  await signedIn(page)
  let upload = ''
  const media = {
    id: 'm1', type: 'image', url: 'https://example.invalid/m1.png', preview_url: 'https://example.invalid/m1.png',
    remote_url: null, meta: null, description: null as string | null, blurhash: null,
  }
  // The server keeps the caption it is sent, whatever it says.
  await page.route('**/api/v2/media', (route) => {
    upload = route.request().postDataBuffer()?.toString('latin1') ?? ''
    media.description = /name="description"\r\n\r\n(.*)\r\n/.exec(upload)?.[1] ?? null
    return route.fulfill({ json: media })
  })
  await page.route('**/api/v1/media/m1', (route) => route.fulfill({ json: media }))

  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.locator('input[type=file]').setInputFiles({ name: 'm1.png', mimeType: 'image/png', buffer: Buffer.from('png') })

  await expect(page.getByPlaceholder('Describe for the visually impaired')).toHaveValue('')
  expect(upload).toContain('name="file"')
  expect(upload).not.toContain('name="description"')
})

test('the sidebar button opens a post directly, with no corner button', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Compose' })).toHaveCount(0)
  await page.getByRole('button', { name: 'New post', exact: true }).click()

  await expect(page.getByRole('heading', { name: 'New post' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Post', exact: true })).toBeVisible()
})

test('the composer on a phone has nothing dimmed behind it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await signedIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.waitForFunction(() => {
    const panel = [...document.querySelectorAll('h2')].find((h) => h.textContent === 'New post')?.closest('.fixed')
    return !!panel && getComputedStyle(panel).transform === 'none'
  })

  await expect(page.locator('.compose-backdrop')).toBeHidden()
})

// The placeholder changes with the mode.
test('the placeholder tells a post from a message', async ({
  page,
}) => {
  await signedIn(page)
  await page.goto('/')

  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await expect(page.getByRole('textbox')).toHaveAttribute(
    'placeholder',
    'What would you like to say?',
  )

  await newMessage(page)
  await expect(page.locator('.compose-panel textarea')).toHaveAttribute('placeholder', 'Write a message')
})

// The field draws no outline with the caret in it, and an empty field keeps
// its placeholder: the caret says it is live, the placeholder what it is for.
test('the focused field has no outline and keeps its placeholder', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  const field = page.getByRole('textbox')
  await expect(field).toBeFocused()
  await expect(field).toHaveCSS('outline-style', 'none')
  const placeholder = await field.evaluate((el) => getComputedStyle(el, '::placeholder').color)
  expect(placeholder).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/)
})

test('the writing area grows with its content, which the window then scrolls', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()

  // The panel zooms in on open, so a measurement taken during that reads a
  // scaled box. Wait for the transform to go before believing any number.
  const settled = () =>
    page.waitForFunction(() => {
      const panel = [...document.querySelectorAll('h2')].find((h) => h.textContent === 'New post')?.closest('.fixed')
      return !!panel && getComputedStyle(panel).transform === 'none'
    })

  const geometry = async () => {
    await settled()
    return page.evaluate(() => {
      const panel = [...document.querySelectorAll('h2')].find((h) => h.textContent === 'New post')!.closest('.fixed')!
      const scroller = panel.querySelector('.overflow-y-auto')!
      const content = scroller.firstElementChild!
      const textarea = panel.querySelector('textarea')!
      return {
        textarea: textarea.getBoundingClientRect().height,
        // One thing scrolls, not the field within what scrolls around it.
        textareaScrolls: textarea.scrollHeight > textarea.clientHeight + 1,
        windowScrolls: scroller.scrollHeight > scroller.clientHeight + 1,
        slack:
          scroller.getBoundingClientRect().bottom -
          content.getBoundingClientRect().bottom,
      }
    })
  }

  const empty = await geometry()
  expect(empty.textarea).toBeLessThan(150)
  expect(empty.slack).toBeLessThanOrEqual(1)

  await page.getByRole('textbox').fill('a line\n'.repeat(8))
  const grown = await geometry()
  expect(grown.textarea).toBeGreaterThan(empty.textarea)

  await page.getByRole('textbox').fill('a line\n'.repeat(60))
  const full = await geometry()
  expect(full.textarea).toBeGreaterThan(grown.textarea)
  expect(full.textareaScrolls).toBe(false)
  expect(full.windowScrolls).toBe(true)
})

test('the composer rejects an oversized attachment before uploading', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/v2/instance', (route) =>
    route.fulfill({ json: {
      registrations: { enabled: false },
      configuration: { media_attachments: { image_size_limit: 1024, video_size_limit: 4096 } },
    } }),
  )
  let uploads = 0
  await page.route('**/api/v2/media', (route) => {
    uploads += 1
    return route.abort()
  })

  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.locator('input[type=file]').setInputFiles({
    name: 'large.png',
    mimeType: 'image/png',
    buffer: Buffer.alloc(1025),
  })
  await expect(page.getByText(/large.png exceeds/)).toBeVisible()
  expect(uploads).toBe(0)
})

test('a conversation that notifies the member can be muted from a post’s menu', async ({ page }) => {
  let muted = false
  const reply = { ...privateStatus, mentions: [{ id: '1', username: 'alice', acct: 'alice', url: 'https://example.invalid/@alice' }] }
  await signedIn(page, [reply])
  await page.route('**/api/v1/accounts/relationships?*', (route) => route.fulfill({ json: [] }))
  for (const on of [true, false]) {
    await page.route(`**/api/v1/statuses/${reply.id}/${on ? 'mute' : 'unmute'}`, (route) => {
      muted = on
      return route.fulfill({ json: { ...reply, muted } })
    })
  }

  await page.goto('/')
  const more = page.getByRole('button', { name: 'More', exact: true })
  await more.click()
  await page.getByRole('menuitem', { name: 'Mute conversation', exact: true }).click()
  await expect(page.getByText('Conversation muted.')).toBeVisible()
  expect(muted).toBe(true)
  await more.click()
  await page.getByRole('menuitem', { name: 'Unmute conversation', exact: true }).click()
  await expect(page.getByText('Conversation unmuted.')).toBeVisible()
  expect(muted).toBe(false)
})

test('someone else’s conversation offers no mute', async ({ page }) => {
  await signedIn(page, [{ ...privateStatus, mentions: [] }])
  await page.route('**/api/v1/accounts/relationships?*', (route) => route.fulfill({ json: [] }))
  await page.goto('/')
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Copy link' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Mute conversation' })).toHaveCount(0)
})

test('post menus update hashtag follows, boost preferences and mutes', async ({ page }) => {
  await signedIn(page, [{ ...privateStatus, tags: [{ name: 'eunha', url: '/tags/eunha' }] }])
  let followingTag = false
  const tag = () => ({ name: 'eunha', url: '/tags/eunha', history: [], following: followingTag })
  await page.route('**/api/v1/tags/eunha', (route) => route.fulfill({ json: tag() }))
  await page.route('**/api/v1/tags/eunha/follow', (route) => {
    followingTag = true
    return route.fulfill({ json: tag() })
  })
  const sageRelationship = { id: sage.id, following: true, showing_reblogs: true, muting: false }
  await page.route('**/api/v1/accounts/relationships?*', (route) =>
    route.fulfill({ json: [sageRelationship] }),
  )
  await page.route('**/api/v1/accounts/3/mute', (route) => {
    sageRelationship.muting = true
    return route.fulfill({ json: sageRelationship })
  })
  await page.route('**/api/v1/accounts/3/unmute', (route) => {
    sageRelationship.muting = false
    return route.fulfill({ json: sageRelationship })
  })
  await page.route('**/api/v1/accounts/3/follow', (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ reblogs: false })
    sageRelationship.showing_reblogs = false
    return route.fulfill({ json: sageRelationship })
  })

  await page.goto('/')
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Turn off reposts for @sage', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Turn on reposts for @sage', exact: true })).toBeVisible()
  await page.getByRole('menuitem', { name: 'Mute @sage', exact: true }).click()
  await expect(page.getByText(/^Muted @.*but you still get notifications from them/)).toBeVisible()
  // The post is gone with its menu, so the way back is on the message.
  await expect(page.getByRole('button', { name: 'More', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Undo' }).click()
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Mute @sage', exact: true })).toBeVisible()

  await page.getByRole('menuitem', { name: 'Follow hashtags' }).hover()
  await page.getByRole('menuitem', { name: 'Follow #eunha', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Unfollow #eunha', exact: true })).toBeVisible()

  await page.goto('/tags/eunha')
  await expect(page.getByRole('button', { name: 'Unfollow', exact: true })).toBeEnabled()
})

test('the composer publishes a poll in the account’s language, with no choice of another', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/v1/preferences', (route) =>
    route.fulfill({ json: { 'posting:default:language': 'ko' } }),
  )
  let posted: Record<string, unknown> | null = null
  await page.route('**/api/v1/statuses', (route) => {
    posted = route.request().postDataJSON()
    return route.fulfill({ json: { ...privateStatus, id: '9' } })
  })

  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByPlaceholder('What would you like to say?').fill('The weather in Seoul is lovely today. What are you all doing this weekend?')

  // Neither a picker nor an offer to switch to what the text reads as.
  await page.waitForTimeout(1000)
  await expect(page.getByRole('button', { name: /post language/i })).toHaveCount(0)

  await page.getByRole('button', { name: 'Add a poll' }).click()
  await expect(page.getByRole('button', { name: 'Add media' })).toBeDisabled()
  await page.getByRole('textbox', { name: 'Poll option 1' }).fill('산책')
  await page.getByRole('textbox', { name: 'Poll option 2' }).fill('독서')
  await page.getByRole('switch', { name: 'Allow multiple choices' }).click()
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  await expect.poll(() => posted).toMatchObject({
    language: 'ko',
    poll: { options: ['산책', '독서'], expires_in: 86400, multiple: true },
  })
})

test('the character counter uses graphemes, the URL budget and the content warning', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('button', { name: 'Content warning', exact: true }).click()
  await page.getByRole('textbox', { name: 'Content warning' }).fill('CW')
  await page.getByPlaceholder('What would you like to say?').fill('👩‍💻 https://example.com/long-path')
  await expect(page.getByLabel('Post character count')).toHaveText('27/500')
})

// Who can quote is not a choice here (`quote-policy-not-offered`): anyone may
// quote a public post, whatever another app made the account's default, and
// nobody one for followers.
// Said outright, since another app may have set the account's default.
test('a public post can be quoted by anyone, whatever the default', async ({ page }) => {
  await signedIn(page)
  await signedInAs(page, {}, { privacy: 'public', quote_policy: 'followers' })
  const sent = await sentPosts(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByPlaceholder('What would you like to say?').fill('for all')
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  await expect.poll(() => sent).toMatchObject([{ visibility: 'public', quote_approval_policy: 'public' }])
})

// eunha shows the card a post will get while it is written; Mastodon's
// composer shows none. The server picks the link, so the whole text is sent.
test('the composer previews the card a link will get, and drops it for media', async ({ page }) => {
  await signedIn(page)
  const asked: string[] = []
  await page.route('**/api/eunha/v1/link_card', (route) => {
    const { text } = route.request().postDataJSON() as { text: string }
    asked.push(text)
    return route.fulfill({ json: text.includes('https://news.example/story') ? {
      url: 'https://news.example/story', title: 'A story worth reading', description: 'What happened next',
      type: 'link', author_name: '', author_url: '', provider_name: 'News Example', provider_url: '',
      html: '', width: 400, height: 200, image: '/cards/story.png', image_description: 'A harbour',
      embed_url: '', blurhash: null, published_at: null, authors: [],
    } : null })
  })
  await page.route(/\/cards\//, (r) => r.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
  }))
  await page.route('**/api/v2/media', (r) => r.fulfill({ json: {
    id: '5', type: 'image', url: '/media/a.png', preview_url: '/media/a.png', description: null, meta: null, blurhash: null,
  } }))
  await page.route(/\/media\//, (r) => r.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
  }))

  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  const preview = page.getByTestId('compose-link-card')

  // Text without a link asks nothing.
  await page.getByRole('textbox').fill('just words')
  await page.waitForTimeout(900)
  expect(asked).toEqual([])

  await page.getByRole('textbox').fill('Look at https://news.example/story today')
  await expect(preview.getByText('A story worth reading')).toBeVisible()
  await expect(preview.locator('img[src="/cards/story.png"]')).toBeVisible()
  expect(asked).toEqual(['Look at https://news.example/story today'])

  // Words around the same link do not ask again.
  await page.getByRole('textbox').fill('Look at https://news.example/story tonight')
  await page.waitForTimeout(900)
  expect(asked).toHaveLength(1)
  await expect(preview).toBeVisible()

  // A post with media gets no card.
  await page.locator('input[type=file]').setInputFiles({
    name: 'a.png', mimeType: 'image/png', buffer: Buffer.alloc(16),
  })
  await expect(preview).toBeHidden()
})

// On a phone the window fills the screen: it takes the caret as it opens, so
// the keyboard comes up, and its count and button stay on screen.
test.describe('on a phone', () => {
  test.use({ viewport: { width: 393, height: 740 }, hasTouch: true, isMobile: true })

  test('the composer takes the caret and keeps its button on screen', async ({ page }) => {
    await signedIn(page)
    await page.goto('/')
    await page.getByRole('button', { name: 'New post', exact: true }).first().click()
    await expect(page.getByPlaceholder('What would you like to say?')).toBeFocused()
    await page.getByPlaceholder('What would you like to say?').fill('x'.repeat(1234))

    const count = page.getByLabel('Post character count')
    await expect(count).toHaveText('1234/500')
    await expect(count).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('button', { name: 'Post', exact: true })).toBeInViewport({ ratio: 1 })
  })

  // Playwright has no keyboard to raise: the page is told that what is seen of
  // it has shrunk, as a phone tells it.
  test('the controls stay above the keyboard, however much is written', async ({ page }) => {
    await signedIn(page)
    await page.goto('/')
    await page.getByRole('button', { name: 'New post', exact: true }).first().click()
    const field = page.getByPlaceholder('What would you like to say?')
    await expect(field).toBeFocused()
    const seen = await page.evaluate(() => {
      const height = innerHeight / 2
      Object.defineProperty(visualViewport!, 'height', { configurable: true, value: height })
      visualViewport!.dispatchEvent(new Event('resize'))
      return height
    })
    const controls = page.getByTestId('compose-controls')
    const wholeAbove = () => controls.evaluate((el, seen) => {
      const { top, bottom } = el.getBoundingClientRect()
      return top >= 0 && bottom <= seen + 1
    }, seen)
    // Nothing of the window but the controls is between the text and the
    // keyboard: they are at its foot, not under the text.
    const atFoot = () => controls.evaluate((el, seen) =>
      el.contains(document.elementFromPoint(innerWidth / 2, seen - 4)), seen)

    await expect.poll(wholeAbove).toBe(true)
    await expect.poll(atFoot).toBe(true)
    await field.fill('a line\n'.repeat(60))
    await expect.poll(wholeAbove).toBe(true)
    await expect.poll(atFoot).toBe(true)
    await expect(controls.getByRole('button', { name: 'Post', exact: true })).toBeVisible()
    await expect(controls.getByRole('button', { name: 'Add media' })).toBeVisible()
  })

  test('the controls are clear of the home indicator, and keep no room for it above the keyboard', async ({ page }) => {
    const inset = 34
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: inset, bottomMax: inset } })
    await signedIn(page)
    await page.goto('/')
    await page.getByRole('button', { name: 'New post', exact: true }).first().click()
    const post = page.getByTestId('compose-controls').getByRole('button', { name: 'Post', exact: true })
    const roomUnder = () => post.evaluate((el) => visualViewport!.height - el.getBoundingClientRect().bottom)

    await expect.poll(roomUnder).toBeGreaterThanOrEqual(inset)
    await page.evaluate(() => {
      Object.defineProperty(visualViewport!, 'height', { configurable: true, value: innerHeight / 2 })
      visualViewport!.dispatchEvent(new Event('resize'))
    })
    await expect.poll(roomUnder).toBeLessThan(inset)
    expect(await roomUnder()).toBeGreaterThanOrEqual(0)
  })

  // An app's web view ends at the keyboard, which the page is told of first as
  // less of it being seen, and then by becoming shorter itself, with what is
  // seen as it was.
  test('the keyboard is not taken from the window twice where the page ends at it', async ({ page }) => {
    await page.addInitScript(() => {
      // Ahead of the page's own listeners.
      visualViewport!.addEventListener('resize', (event) => {
        if (event.isTrusted) event.stopImmediatePropagation()
      })
    })
    await signedIn(page)
    await page.goto('/')
    await page.getByRole('button', { name: 'New post', exact: true }).first().click()
    const field = page.getByPlaceholder('What would you like to say?')
    await field.fill('a line\n'.repeat(60))
    const size = page.viewportSize()!
    const height = Math.round(size.height / 2)
    await page.evaluate((height) => {
      Object.defineProperty(visualViewport!, 'height', { configurable: true, value: height })
      visualViewport!.dispatchEvent(new Event('resize'))
    }, height)
    await page.setViewportSize({ width: size.width, height })

    const controls = page.getByTestId('compose-controls')
    await expect.poll(() => controls.evaluate((el) =>
      el.contains(document.elementFromPoint(innerWidth / 2, innerHeight - 4)))).toBe(true)
    // There is text above them, not the window's title.
    await expect.poll(() => field.evaluate((el) => {
      const { top } = document.querySelector('[data-testid="compose-controls"]')!.getBoundingClientRect()
      return document.elementFromPoint(innerWidth / 2, top - 30) === el
    })).toBe(true)
  })

  test('the line being written stays in sight above the controls as the keyboard comes and grows', async ({ page }) => {
    await signedIn(page)
    await page.goto('/')
    await page.getByRole('button', { name: 'New post', exact: true }).first().click()
    const field = page.getByPlaceholder('What would you like to say?')
    await field.fill('a line\n'.repeat(60) + 'the last')
    const see = (part: number) => page.evaluate((part) => {
      Object.defineProperty(visualViewport!, 'height', { configurable: true, value: innerHeight * part })
      visualViewport!.dispatchEvent(new Event('resize'))
    }, part)
    // The caret is on the last line, at the field's foot.
    const lastSeen = () => field.evaluate((el) => {
      const { left, bottom } = el.getBoundingClientRect()
      return document.elementFromPoint(left + 20, bottom - 20) === el
    })

    for (const part of [0.6, 0.5]) {
      await see(part)
      await expect.poll(lastSeen).toBe(true)
    }
    await field.press('Enter')
    await field.pressSequentially('and one more')
    await expect.poll(lastSeen).toBe(true)
  })

  // As the keyboard goes, a phone shows more of the page before it lays out
  // anew what is fixed over it: each window is held as it was until then.
  for (const [name, path] of [['New post', '/'], ['New message', '/messages']]) {
    test(`nothing of the page is seen under ${name} as the keyboard goes`, async ({ page }) => {
      await signedIn(page)
      await page.goto(path)
      await page.getByRole('button', { name, exact: true }).first().click()
      const panel = page.locator('.compose-panel').or(page.getByRole('dialog', { name }))
      await expect(panel).toBeVisible()
      await page.evaluate(() => {
        Object.defineProperty(visualViewport!, 'height', { configurable: true, value: innerHeight / 2 })
        visualViewport!.dispatchEvent(new Event('resize'))
      })
      await panel.evaluate((el) => {
        el.style.cssText += 'bottom: auto; min-height: 0; height: 50%'
      })
      await expect.poll(() => panel.evaluate((el) =>
        [0.6, 0.8, 0.99].map((part) => document.elementFromPoint(innerWidth / 2, innerHeight * part) === el),
      )).toEqual([true, true, true])
    })
  }

  test('a post that fails says so above the keyboard', async ({ page }) => {
    await signedIn(page)
    await page.route('**/api/v1/statuses', (r) => r.fulfill({ status: 422, json: { error: 'That is too much' } }))
    await page.goto('/')
    await page.getByRole('button', { name: 'New post', exact: true }).first().click()
    await page.getByPlaceholder('What would you like to say?').fill('worth keeping')
    await page.getByRole('button', { name: 'Post', exact: true }).click()
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Could not post.' })
    await expect(toast).toBeVisible()
    await expect(toast).toHaveAttribute('data-y-position', 'top')
    await expect(page.getByPlaceholder('What would you like to say?')).toHaveValue('worth keeping')
  })
})

const writing = 'What would you like to say?'

test('a content warning left empty holds the post back', async ({ page }) => {
  await signedIn(page)
  const posted: Record<string, unknown>[] = []
  await page.route('**/api/v1/statuses', async (route) => {
    posted.push(route.request().postDataJSON())
    await route.fulfill({ json: { ...privateStatus, id: '9' } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByPlaceholder(writing).fill('the ending')
  await page.getByRole('button', { name: 'Content warning', exact: true }).click()
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  await expect(page.getByText(/Write the content warning/)).toBeVisible()
  expect(posted).toHaveLength(0)

  await page.getByRole('textbox', { name: 'Content warning' }).fill('Spoilers')
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  await expect.poll(() => posted).toMatchObject([{ spoiler_text: 'Spoilers' }])
})

// A phone reloads a page it has put away, and a draft has to outlast that.
test('a draft is still there after a reload', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByPlaceholder(writing).fill('half a thought')

  await page.reload()
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await expect(page.getByPlaceholder(writing)).toHaveValue('half a thought')

  // Thrown away, it stays away.
  await page.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click()
  await expect(page.getByRole('textbox')).toHaveCount(0)
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await expect(page.getByPlaceholder(writing)).toHaveValue('')
})

// Protected, then not, and the other way round, with the draft left in between.
for (const [before, after] of [['private', 'public'], ['public', 'private']]) {
  test(`a draft written while posts were ${before} is not sent wider once they are ${after}`, async ({ page }) => {
    await signedIn(page)
    await signedInAs(page, {}, { privacy: before })
    const sent = await sentPosts(page)
    await page.goto('/')
    await page.getByRole('button', { name: 'New post', exact: true }).click()
    await expect(reach(page)).toHaveCount(before === 'private' ? 1 : 0)
    await page.getByPlaceholder(writing).fill('half a thought')

    await signedInAs(page, {}, { privacy: after })
    await page.reload()
    await page.getByRole('button', { name: 'New post', exact: true }).click()
    await expect(page.getByPlaceholder(writing)).toHaveValue('half a thought')
    await expect(reach(page)).toHaveText('Only your followers can see this.')
    await page.getByRole('button', { name: 'Post', exact: true }).click()
    await expect.poll(() => sent).toMatchObject([{ visibility: 'private' }])
  })
}

test('a reply starts with the content warning of the post it answers', async ({ page }) => {
  await signedIn(page, [{ ...privateStatus, visibility: 'public', spoiler_text: 'Plot details', sensitive: true }])
  const sent = await sentPosts(page)
  await page.goto('/')
  const panel = page.locator('.compose-panel')
  const warning = panel.getByRole('textbox', { name: 'Content warning' })
  const reply = page.getByRole('button', { name: 'Reply' }).first()

  // Nothing was written yet, so nothing is asked.
  await reply.click()
  await expect(warning).toHaveValue('Plot details')
  await panel.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(panel).toBeHidden()
  await expect(page.getByRole('alertdialog')).toBeHidden()

  await reply.click()
  await expect(warning).toHaveValue('Plot details')
  await panel.getByRole('button', { name: 'Reply', exact: true }).click()
  await expect.poll(() => sent).toMatchObject([{ spoiler_text: 'Plot details' }])

  // It can be taken off.
  await page.goto('/')
  await reply.click()
  await panel.getByRole('button', { name: 'Content warning', exact: true }).click()
  await expect(warning).toBeHidden()
  await panel.getByRole('button', { name: 'Reply', exact: true }).click()
  await expect.poll(() => sent.length).toBe(2)
  expect(sent[1]).not.toHaveProperty('spoiler_text')
})

test('cancelling a reply asks before its draft goes', async ({ page }) => {
  await signedIn(page, [privateStatus])
  await page.goto('/')
  await page.getByRole('button', { name: 'Reply' }).first().click()
  await page.getByRole('textbox').fill('@sage an answer worth keeping')
  await page.locator('.compose-panel').getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Resume draft' }).click()
  await expect(page.getByRole('textbox')).toHaveValue('@sage an answer worth keeping')
})

test('the composer says which account is posting', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await expect(page.getByTestId('posting-as')).toBeVisible()
  await expect(page.getByTestId('posting-as')).toHaveAccessibleName(/@alice$/)
})

// It used to open the post instead, everywhere but Home and Notifications.
test('Reply opens the composer from any timeline', async ({ page }) => {
  await signedIn(page)
  const open = { ...privateStatus, visibility: 'public', content: '<p>out in the open</p>' }
  await page.route('**/api/v1/timelines/public**', (r) => r.fulfill({ json: [open] }))
  await page.route('**/api/v1/statuses', (r) =>
    r.fulfill({ json: { ...privateStatus, id: '9', account: me, in_reply_to_id: '7' } }))
  await page.goto('/local')
  await page.getByRole('button', { name: 'Reply' }).first().click()
  await expect(page.getByRole('heading', { name: 'Reply' })).toBeVisible()
  await page.getByRole('textbox').fill('@sage so it is')
  await page.getByRole('textbox').press('ControlOrMeta+Enter')
  await expect(page.getByText('Reply posted.')).toBeVisible()
  await expect(page).toHaveURL(/\/local$/)
})

test('a post says that it went out, and where it is', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/v1/statuses', (r) =>
    r.fulfill({ json: { ...privateStatus, id: '9', account: me } }))
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByPlaceholder(writing).fill('out it goes')
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Posted.' })
  await expect(toast).toBeVisible()
  await toast.getByRole('button', { name: 'View' }).click()
  await expect(page).toHaveURL(/\/@alice\/9$/)
})

test('a post that fails says why and keeps what was written', async ({ page }) => {
  await signedIn(page)
  let refused = true
  await page.route('**/api/v1/statuses', (r) => refused
    ? r.fulfill({ status: 422, json: { error: 'That is too much' } })
    : r.fulfill({ json: { ...privateStatus, id: '9', account: me } }))
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByPlaceholder(writing).fill('worth keeping')
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  const toasts = page.locator('[data-sonner-toast]')
  await expect(toasts.filter({ hasText: 'Could not post.' })).toContainText('That is too much')
  await expect(page.getByPlaceholder(writing)).toHaveValue('worth keeping')
  // The reason stays by the text once the toast has gone.
  await expect(page.locator('.compose-panel').getByText('That is too much')).toBeVisible()

  refused = false
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  await expect(toasts.filter({ hasText: 'Posted.' })).toBeVisible()
  await expect(toasts.filter({ hasText: 'Could not post.' })).toHaveCount(0)
  await expect(page.locator('.compose-panel')).toHaveCount(0)
})

test('muting someone takes their posts off the timeline at once', async ({ page }) => {
  await signedIn(page, [privateStatus])
  const relationship = {
    id: '3', following: true, showing_reblogs: true, notifying: false, followed_by: false, blocking: false,
    blocked_by: false, muting: false, muting_notifications: false, requested: false, domain_blocking: false,
    endorsed: false, note: '', languages: null,
  }
  await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [relationship] }))
  await page.route('**/api/v1/accounts/3/mute', (r) => r.fulfill({ json: { ...relationship, muting: true } }))
  await page.goto('/')
  await expect(page.getByText('a followers-only thought')).toBeVisible()
  await page.getByRole('button', { name: 'More', exact: true }).first().click()
  // Blocking is offered beside it.
  await expect(page.getByRole('menuitem', { name: 'Block @sage', exact: true })).toBeVisible()
  await page.getByRole('menuitem', { name: 'Mute @sage', exact: true }).click()
  await expect(page.getByText('a followers-only thought')).toHaveCount(0)
})
