import { expect, test, type Page } from '@playwright/test'

// What reaches past the side of a phone's screen lets a finger drag the page
// there, and aslant. Messages hold whatever people write and call themselves,
// so here they do so at length and without a space to break a line at.

test.use({
  viewport: { width: 375, height: 740 },
  hasTouch: true,
  isMobile: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
})

const LONG = 'Anamewithnospacetobreakalineatwhichgoesonandonandonand'
const account = (id: string, acct: string, name: string) => ({
  id, username: acct.split('@')[0], acct, display_name: name, note: '', url: `https://example.invalid/@${acct}`,
  uri: `https://example.invalid/users/${acct}`, avatar: '', avatar_static: '', header: '', header_static: '',
  followers_count: 0, following_count: 0, statuses_count: 0, created_at: '2026-01-01T00:00:00.000Z', last_status_at: null,
  emojis: [], fields: [], locked: false, bot: false, group: false, discoverable: true, indexable: true,
})
const me = account('1', 'alice', 'Alice')
const bob = account('3', `${LONG}@${LONG}.example`, `Bob${LONG}`)
const carol = account('4', 'carol', `캐롤 ${LONG}`)

const picture = (id: string, type: string) => ({
  id, type, url: '/icons/android-chrome-96x96.png', preview_url: '/icons/android-chrome-96x96.png', remote_url: null,
  description: LONG, blurhash: null, meta: { original: { width: 1600, height: 300 }, small: { width: 1600, height: 300 } },
})
const poll = (voted: boolean) => ({
  id: voted ? '1' : '2', expires_at: null, expired: false, multiple: false, votes_count: 1, voters_count: 1, voted,
  own_votes: voted ? [0] : [], options: [{ title: LONG, votes_count: 1 }, { title: 'No', votes_count: 0 }], emojis: [],
})
const card = {
  url: 'https://example.invalid/', title: LONG, description: LONG, type: 'link', author_name: LONG, author_url: '',
  provider_name: LONG, provider_url: '', html: '', width: 0, height: 0, image: null, embed_url: '', blurhash: null,
  language: 'en', published_at: null, authors: [],
}
const link = `<a href="https://example.invalid/${LONG}"><span class="invisible">https://</span>` +
  `<span class="ellipsis">example.invalid/${LONG.slice(0, 14)}</span><span class="invisible">${LONG}</span></a>`

const contents: object[] = [
  { content: `<p>${LONG}${LONG}</p>` },
  { content: `<p>${'띄어쓰기없이이어지는말'.repeat(6)}</p>` },
  { content: `<p>${link}</p>` },
  { content: `<p><code>${LONG}</code></p><pre><code>${LONG} ${LONG}</code></pre><ul><li>${LONG}</li></ul>` },
  { spoiler_text: LONG },
  { content: '', media_attachments: [picture('1', 'image')] },
  { content: '', media_attachments: [picture('2', 'image'), picture('3', 'video'), picture('4', 'audio')] },
  { poll: poll(false) },
  { poll: poll(true) },
  { card },
  { edited_at: '2026-01-02T00:00:00.000Z', favourites_count: 8, reacted_by: [...'👍🎉😮😢🔥🙏💯🐟'].map((name, i) => ({ name, account: i % 2 ? bob : carol })) },
]
// Each said by the reader and by both of the others.
const chat = contents.flatMap((content) => [me, bob, carol].map((who) => ({ who, content }))).map(({ who, content }, i) => ({
  id: String(i + 1), created_at: `2026-01-01T09:${String(i).padStart(2, '0')}:00.000Z`, in_reply_to_id: i > 5 ? '2' : null,
  in_reply_to_account_id: null, sensitive: false, spoiler_text: '', visibility: 'direct', language: 'en',
  uri: `https://example.invalid/s/${i + 1}`, url: `https://example.invalid/s/${i + 1}`, replies_count: 0, reblogs_count: 0,
  favourites_count: 0, edited_at: null, content: '<p>x</p>', reblog: null, account: who, media_attachments: [],
  mentions: [me, bob, carol].filter((a) => a !== who).map(({ id, username, acct, url }) => ({ id, username, acct, url })),
  tags: [], emojis: [], card: null, poll: null, favourited: false, reblogged: false, muted: false, bookmarked: false, ...content,
}))
const last = chat.at(-1)!

async function signIn(page: Page, locale: string) {
  await page.addInitScript((locale) => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    localStorage.setItem('eunha:locale', locale)
  }, locale)
  await page.route('**/api/**', (r) => {
    const { pathname, searchParams } = new URL(r.request().url())
    const json = (body: unknown) => r.fulfill({ json: body })
    if (pathname.endsWith('/verify_credentials')) return json({ ...me, source: { privacy: 'public' } })
    if (pathname.endsWith('/api/v2/instance')) {
      return json({ domain: 'example.invalid', title: 'Example', configuration: {}, registrations: { enabled: false } })
    }
    if (pathname.endsWith('/unread_count')) return json({ count: 1 })
    if (pathname.endsWith('/chats/name')) return json({ name: LONG.slice(0, 50), own: false })
    if (pathname.endsWith('/chats')) return json(searchParams.has('account_ids[]') ? [] : [
      { id: '9', unread: true, accounts: [bob], account_ids: [bob.id], last_status: chat[0] },
      { id: '8', unread: false, accounts: [bob, carol], account_ids: [bob.id, carol.id], last_status: last, name: LONG.slice(0, 50) },
    ])
    if (pathname.endsWith('/chats/messages')) return json([...chat].reverse())
    if (pathname.endsWith('/context')) return json({ ancestors: [], descendants: [] })
    if (/\/statuses\/\d+$/.test(pathname)) return json(last)
    if (pathname.endsWith('/following')) return json([bob, carol])
    return json([])
  })
}

/** What a finger could drag sideways: the page, or what scrolls in it. */
const sideways = (page: Page) => page.evaluate(() => {
  const root = document.documentElement
  const wide = [root, ...document.querySelectorAll('body, body *')].filter((el) =>
    el.clientWidth > 0 && el.scrollWidth > el.clientWidth &&
    (el === root || /auto|scroll/.test(getComputedStyle(el).overflowX)))
  return wide.map((el) => `${el.tagName} ${el.className}: ${el.scrollWidth} in ${el.clientWidth}`)
})

for (const locale of ['ko', 'en']) {
  test(`Messages cannot be dragged sideways (${locale})`, async ({ page }) => {
    await signIn(page, locale)
    const still = async (where: string) => {
      // Once whatever comes in has come.
      await page.waitForTimeout(250)
      expect(await sideways(page), where).toEqual([])
    }
    await page.goto('/messages')
    await expect(page.getByRole('link', { name: new RegExp(LONG.slice(0, 20)) })).toHaveCount(2)
    await still('the list')

    await page.locator('.compose-fab').click()
    const window = page.getByRole('dialog')
    await still('the new message window')
    await window.getByRole('button', { name: /^(그룹 만들기|Create group)$/ }).click()
    await window.getByRole('option').first().click()
    await expect(window.locator('[data-slot=combobox-chip]')).toHaveCount(1)
    await still('creating a group')

    await page.goto(`/@carol/${last.id}`)
    await expect(page.locator('[data-message]')).toHaveCount(chat.length)
    await still('a chat')
    await page.locator('textarea').fill(`${LONG}${LONG}\n`.repeat(9))
    await still('a message being written')
    await page.locator('.page-header-sticky button').nth(1).click()
    await expect(page.locator('.page-header-sticky input[maxlength]')).toBeVisible()
    await still('a group being renamed')
  })
}
