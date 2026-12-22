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

const audience = (page: import('@playwright/test').Page) =>
  page.getByRole('button', { name: 'Who can see this' })

// The M shortcut opens the composer as a message.
const newMessage = async (page: import('@playwright/test').Page) => {
  await expect(page.getByRole('button', { name: 'New post', exact: true })).toBeVisible()
  await page.keyboard.press('m')
  await expect(page.getByRole('heading', { name: 'New message' })).toBeVisible()
}

// Quiet public is not offered for a new post: the menu has two choices.
test('a new post is public or for followers', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await audience(page).click()
  const choices = page.getByLabel('Visibility').getByRole('menuitemradio')
  await expect(choices).toHaveText(['Public', 'Followers'])
  await expect(page.getByRole('menuitem')).toHaveCount(0)
})

// Answering a quiet public post does not make the answer louder than it, and
// the menu says so and lets the writer choose otherwise.
test('a reply to a quiet public post is quiet public', async ({ page }) => {
  await signedIn(page, [{ ...privateStatus, visibility: 'unlisted' }])
  let posted: Record<string, unknown> | null = null
  await page.route('**/api/v1/statuses', async (route) => {
    posted = route.request().postDataJSON()
    await route.fulfill({ json: { ...privateStatus, id: '9' } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Reply' }).first().click()
  await expect(audience(page)).toContainText('Quiet public')

  await audience(page).click()
  const quiet = page.getByRole('menuitemradio', { name: /Quiet public/ })
  await expect(quiet).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('menuitemradio', { name: 'Public', exact: true }).click()
  await expect(audience(page)).toHaveText('Public')
  // Still there to go back to.
  await quiet.click()
  await page.keyboard.press('Escape')

  await page.getByRole('textbox').fill('quietly')
  await page.getByRole('textbox').press('ControlOrMeta+Enter')
  await expect.poll(() => posted).toMatchObject({ visibility: 'unlisted' })
})

test('an account that posts quiet public by default keeps the choice', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...me, source: { privacy: 'unlisted' } } }),
  )
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await expect(audience(page)).toContainText('Quiet public')
  await audience(page).click()
  await expect(page.getByLabel('Visibility').getByRole('menuitemradio')).toHaveCount(3)
})

// A protected account has no wider audience to choose, whatever it answers.
test('a protected account posts to followers alone', async ({ page }) => {
  await signedIn(page, [{ ...privateStatus, visibility: 'unlisted' }])
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...me, locked: true, source: { privacy: 'private', protected: true } } }),
  )
  await page.goto('/')
  await page.getByRole('button', { name: 'Reply' }).first().click()
  await expect(audience(page)).toContainText('Your followers')
  await audience(page).click()
  const choices = page.getByLabel('Visibility').getByRole('menuitemradio')
  await expect(choices).toHaveCount(1)
  await expect(choices).toContainText('Your posts are protected')
})

// Followers-only posts cannot be quoted by others.
test('choosing Followers disables quoting', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await audience(page).click()
  await page
    .getByLabel('Visibility')
    .getByRole('menuitemradio', { name: 'Followers' })
    .click()

  // The menu stays open after a choice, for the next one, and Escape closes
  // it rather than the composer.
  await expect(page.getByRole('menuitemradio', { name: 'Followers' })).toHaveAttribute(
    'aria-checked',
    'true',
  )
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.getByRole('button', { name: 'Post settings' }).click()
  const quotes = page.getByLabel('Who can quote')
  await expect(quotes.getByRole('menuitemradio', { name: 'Anyone' })).toBeDisabled()
  const justMe = quotes.getByRole('menuitemradio', { name: /Just me/ })
  await expect(justMe).toHaveAttribute('aria-checked', 'true')
  await expect(justMe).toContainText("When your post's visibility is set to Followers, it can only be quoted by you.")
})

// A message cannot be quoted by anyone but its author, so Mastodon offers
// no choice there at all.
test('a message has no quote policy to choose', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await newMessage(page)
  await page.getByRole('button', { name: 'Post settings' }).click()
  await expect(page.getByRole('menuitemcheckbox', { name: 'Content warning' })).toBeVisible()
  await expect(page.getByText('Who can quote')).toHaveCount(0)
})

// The menu offers no message, which has a page of its own; a message turned
// into a post asks first, as that can publish something written in private.
test('switching a message back to a post asks first', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await newMessage(page)
  await expect(page.getByRole('heading', { name: 'New message' })).toBeVisible()
  await expect(page.getByText(/not end-to-end encrypted/)).toBeVisible()

  await audience(page).click()
  await page.getByRole('menuitem', { name: 'Compose a post instead' }).click()
  await expect(page.getByText('Convert to post?')).toBeVisible()

  // Backing out leaves it a message — the confirmation is a real gate, not a
  // notice shown on the way through. (The heading itself is inert while the
  // dialog is open, which is why it is checked after closing it.)
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByRole('heading', { name: 'New message' })).toBeVisible()

  await audience(page).click()
  await page.getByRole('menuitem', { name: 'Compose a post instead' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('heading', { name: 'New post' })).toBeVisible()
})

// The label names who is about to receive this, and a reply leads with the
// account replied to — that is the consequence it exists to surface.
test('a reply to a followers-only post inherits its visibility and warns', async ({
  page,
}) => {
  await signedIn(page, [privateStatus])
  await page.goto('/')

  await page.getByRole('button', { name: 'Reply' }).first().click()
  await expect(page.getByText(/can see the post you're replying to/)).toBeVisible()
  // Upstream's `privacyPreference`: the more private of parent and default.
  await expect(audience(page)).toContainText('Sage, Your followers')
})

// Replying to one's own followers-only post reaches the same followers who
// saw it, so the note would say nothing; Mastodon leaves it out too.
test('a reply to your own followers-only post has no note', async ({ page }) => {
  await signedIn(page, [{ ...privateStatus, account: me }])
  await page.goto('/')

  await page.getByRole('button', { name: 'Reply' }).first().click()
  await expect(page.getByRole('textbox')).toBeVisible()
  await expect(page.getByText(/can see the post you're replying to/)).toHaveCount(0)
})

// Minimising sets the composer aside without discarding it — that is the only
// reason to have the state at all, so the draft is what the test checks.
// Closing a draft asks first, as x.com does: from the close button, the
// dimmed page or Escape. An empty one closes at once.
test('closing a draft asks before discarding it', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('textbox')).toHaveCount(0)

  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('textbox').fill('a draft worth keeping')
  await page.locator('.compose-backdrop').click({ position: { x: 5, y: 5 } })
  const prompt = page.getByRole('alertdialog', { name: 'Discard your draft post?' })
  await expect(prompt).toBeVisible()
  await prompt.getByRole('button', { name: 'Resume draft' }).click()
  await expect(page.getByRole('textbox')).toHaveValue('a draft worth keeping')

  await page.keyboard.press('Escape')
  await expect(prompt).toBeVisible()
  await prompt.getByRole('button', { name: 'Discard and continue' }).click()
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
  await page.getByRole('button', { name: 'Post settings' }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Content warning' }).click()
  await page.keyboard.press('Escape')
  await page.getByRole('textbox', { name: 'Content warning' }).fill('Plot details')
  await page.getByPlaceholder('What would you like to say?').fill('The ending')

  await page.getByRole('button', { name: 'Post settings' }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Mark media as sensitive' }).click()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Publish' }).click()
  await expect.poll(() => posted).toMatchObject({
    status: 'The ending',
    spoiler_text: 'Plot details',
    sensitive: true,
  })
})

test('the sidebar button opens a post directly, with no corner button', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Compose' })).toHaveCount(0)
  await page.getByRole('button', { name: 'New post', exact: true }).click()

  await expect(page.getByRole('heading', { name: 'New post' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Publish' })).toBeVisible()
})

test('the composer fills a phone screen, with nothing dimmed behind it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await signedIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.waitForFunction(() => {
    const panel = [...document.querySelectorAll('h2')].find((h) => h.textContent === 'New post')?.closest('.fixed')
    return !!panel && getComputedStyle(panel).transform === 'none'
  })

  const rect = await page.getByRole('heading', { name: 'New post' }).evaluate((h) => {
    const { top, left, right, bottom } = h.closest('.fixed')!.getBoundingClientRect()
    return { top, left, right, bottom }
  })
  expect(rect).toEqual({ top: 0, left: 0, right: 390, bottom: 844 })
  await expect(page.locator('.compose-backdrop')).toBeHidden()
})

// The placeholder changes with the mode, because a message needs to say the
// thing a Mastodon DM cannot show: there is no To: field, so the recipients
// are typed into the text like any other mention.
test('the placeholder tells a message writer where the recipients go', async ({
  page,
}) => {
  await signedIn(page)
  await page.goto('/')

  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await expect(page.getByRole('textbox')).toHaveAttribute(
    'placeholder',
    'What would you like to say?',
  )

  await page.goto('/')
  await newMessage(page)
  await expect(page.getByRole('textbox')).toHaveAttribute(
    'placeholder',
    'Add your recipients and your message.',
  )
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

test('the writing area grows with its content and then scrolls', async ({ page }) => {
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
        textareaScrolls: textarea.scrollHeight > textarea.clientHeight,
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
  expect(full.textareaScrolls).toBe(true)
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
  await page.route('**/api/v1/accounts/3/follow', (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ reblogs: false })
    sageRelationship.showing_reblogs = false
    return route.fulfill({ json: sageRelationship })
  })

  await page.goto('/')
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: /^Mute boosts from @/ }).click()
  await expect(page.getByRole('menuitem', { name: /^Unmute boosts from @/ })).toBeVisible()
  await page.getByRole('menuitem', { name: /^Mute @/ }).click()
  await expect(page.getByText(/^Muted @.*still mention you and react to your posts/)).toBeVisible()
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: /^Unmute @/ })).toBeVisible()

  await page.getByRole('menuitem', { name: 'Follow hashtags' }).hover()
  await page.getByRole('menuitem', { name: 'Follow #eunha', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Unfollow #eunha', exact: true })).toBeVisible()

  await page.goto('/tags/eunha')
  await expect(page.getByRole('button', { name: 'Unfollow', exact: true })).toBeEnabled()
})

test('the composer suggests a language and publishes a poll with the selected language', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/v1/preferences', (route) =>
    route.fulfill({ json: { 'posting:default:language': 'en' } }),
  )
  await page.route('**/api/eunha/v1/preferences/languages', (route) =>
    route.fulfill({ json: [['en', 'English', 'English'], ['ko', 'Korean', '한국어']] }),
  )
  let posted: Record<string, unknown> | null = null
  await page.route('**/api/v1/statuses', (route) => {
    posted = route.request().postDataJSON()
    return route.fulfill({ json: { ...privateStatus, id: '9' } })
  })

  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  const language = page.getByRole('button', { name: 'Post language', exact: true })
  await expect(language).toHaveText('English')
  await page.getByPlaceholder('What would you like to say?').fill('오늘은 서울의 날씨가 정말 좋네요. 여러분은 주말에 무엇을 하실 건가요?')
  await expect(page.getByRole('button', { name: /Switch post language to Korean/ })).toBeVisible()
  await expect(language).toHaveText('English')
  await language.click()
  await page.getByRole('textbox', { name: 'Search languages' }).fill('한국어')
  await page.getByRole('button', { name: 'Korean · 한국어' }).click()
  await expect(language).toHaveText('Korean')

  await page.getByRole('button', { name: 'Add a poll' }).click()
  await expect(page.getByRole('button', { name: 'Add media' })).toBeDisabled()
  await page.getByRole('textbox', { name: 'Poll option 1' }).fill('산책')
  await page.getByRole('textbox', { name: 'Poll option 2' }).fill('독서')
  await page.getByRole('switch', { name: 'Allow multiple choices' }).click()
  await page.getByRole('button', { name: 'Publish' }).click()
  await expect.poll(() => posted).toMatchObject({
    language: 'ko',
    poll: { options: ['산책', '독서'], expires_in: 86400, multiple: true },
  })
})

// There is no page of posting defaults: the composer keeps the language and
// the quote policy it was last given, but never the audience.
test('the composer keeps the language and quote policy last used', async ({ page }) => {
  await signedIn(page)
  let account: Record<string, unknown> = { ...me }
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: account }))
  await page.route('**/api/v1/preferences', (route) =>
    route.fulfill({ json: { 'posting:default:language': 'en' } }),
  )
  await page.route('**/api/eunha/v1/preferences/languages', (route) =>
    route.fulfill({ json: [['en', 'English', 'English'], ['ko', 'Korean', '한국어']] }),
  )
  const kept: unknown[] = []
  await page.route('**/api/eunha/v1/preferences', (route) => {
    if (route.request().method() === 'PATCH') {
      kept.push(route.request().postDataJSON())
      account = { ...me, source: { ...me.source, quote_policy: 'nobody' } }
    }
    return route.fulfill({ json: { show_application: true, notification_emails: {} } })
  })
  await page.route('**/api/v1/statuses', (route) =>
    route.fulfill({ json: { ...privateStatus, id: '9' } }))

  await page.goto('/')
  const publish = async (text: string) => {
    const posted = page.waitForRequest((r) => r.url().endsWith('/api/v1/statuses') && r.method() === 'POST')
    await page.getByPlaceholder('What would you like to say?').fill(text)
    await page.getByRole('button', { name: 'Publish' }).click()
    return (await posted).postDataJSON()
  }
  const newPost = () => page.getByRole('button', { name: 'New post', exact: true }).click()

  await newPost()
  await page.getByRole('button', { name: 'Post language', exact: true }).click()
  await page.getByRole('button', { name: 'Korean · 한국어' }).click()
  await page.getByRole('button', { name: 'Post settings' }).click()
  await page.getByLabel('Who can quote').getByRole('menuitemradio', { name: /Just me/ }).click()
  await page.keyboard.press('Escape')
  await publish('one')
  await expect.poll(() => kept).toEqual([{ default_language: 'ko', default_quote_policy: 'nobody' }])

  // Followers for one post is for that one alone.
  await expect.poll(() => page.evaluate(() =>
    JSON.parse(localStorage.getItem('eunha:me-account') ?? '{}').defaultQuotePolicy)).toBe('nobody')
  await newPost()
  await audience(page).click()
  await page.getByLabel('Visibility').getByRole('menuitemradio', { name: 'Followers' }).click()
  await page.keyboard.press('Escape')
  await publish('two')
  await newPost()
  expect(await publish('three')).toMatchObject({ visibility: 'public', quote_approval_policy: 'nobody' })
  expect(kept).toHaveLength(1)
})

test('the character counter uses graphemes, the URL budget and the content warning', async ({ page }) => {
  await signedIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('button', { name: 'Post settings' }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Content warning' }).click()
  await page.keyboard.press('Escape')
  await page.getByRole('textbox', { name: 'Content warning' }).fill('CW')
  await page.getByPlaceholder('What would you like to say?').fill('👩‍💻 https://example.com/long-path')
  await expect(page.getByLabel('Post character count')).toHaveText('27/500')
})

// Mastodon's `default_quote_policy`: a new post lets quote whom the account
// says by default, not always anyone.
test('a new post starts with the account’s default quote policy', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...me, source: { privacy: 'public', quote_policy: 'followers' } } }),
  )
  let posted: Record<string, unknown> | null = null
  await page.route('**/api/v1/statuses', async (route) => {
    posted = route.request().postDataJSON()
    await route.fulfill({ json: { ...privateStatus, id: '9' } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('button', { name: 'Post settings' }).click()
  await expect(
    page.getByLabel('Who can quote').getByRole('menuitemradio', { name: 'Followers' }),
  ).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
  await page.getByPlaceholder('What would you like to say?').fill('for followers to quote')
  await page.getByRole('button', { name: 'Publish' }).click()
  await expect.poll(() => posted).toMatchObject({ quote_approval_policy: 'followers' })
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
// the keyboard comes up, and its tools, count and button keep to one row.
test.describe('on a phone', () => {
  test.use({ viewport: { width: 393, height: 740 }, hasTouch: true, isMobile: true })

  test('the composer takes the caret and keeps its toolbar to one row', async ({ page }) => {
    await signedIn(page)
    await page.goto('/')
    await page.getByRole('button', { name: 'New post', exact: true }).first().click()
    await expect(page.getByPlaceholder('What would you like to say?')).toBeFocused()
    await page.getByPlaceholder('What would you like to say?').fill('x'.repeat(1234))

    const count = page.getByLabel('Post character count')
    await expect(count).toHaveText('1234/500')
    const box = (await count.boundingBox())!
    const media = (await page.getByRole('button', { name: 'Add media' }).boundingBox())!
    const publish = (await page.getByRole('button', { name: 'Publish' }).boundingBox())!
    // One line of text, on the row the tools are on.
    expect(box.height).toBeLessThan(24)
    expect(Math.abs(box.y + box.height / 2 - (media.y + media.height / 2))).toBeLessThan(4)
    expect(Math.abs(publish.y + publish.height / 2 - (media.y + media.height / 2))).toBeLessThan(4)
  })
})
