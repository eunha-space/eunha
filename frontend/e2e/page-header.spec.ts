import { expect, test } from '@playwright/test'

// A page one goes back from (a profile, a post, a list) keeps its header and
// the way back on screen however far it is scrolled: under the phone's top
// bar, and at the top of the window on a wider screen.
const acct = (id: string, username: string, name: string) => ({
  id, username, acct: username, display_name: name, note: '<p>hello</p>',
  url: `https://example.invalid/@${username}`, uri: `https://example.invalid/users/${username}`,
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 3, following_count: 0, statuses_count: 20, created_at: '2026-01-01T00:00:00Z', last_status_at: '2026-01-01',
  locked: false, bot: false, group: false, discoverable: true,
})
const mira = acct('6', 'mira', 'Mira')
const post = (id: string) => ({
  id, account: mira, content: `<p>post number ${id}, with a few words to make it a line or two long.</p>`, created_at: '2026-01-01T00:00:00Z',
  in_reply_to_id: null, in_reply_to_account_id: null, sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: `https://example.invalid/${id}`, url: `https://example.invalid/@mira/${id}`, replies_count: 0, reblogs_count: 0, favourites_count: 0,
  edited_at: null, media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
})

for (const { name, width, top } of [
  { name: 'on a phone, under the top bar', width: 390, top: 'bar' },
  { name: 'on a wide screen, at the top of the window', width: 1280, top: 'window' },
] as const) {
  test(`a profile keeps its way back on screen ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: mira }))
    await page.route('**/api/v1/accounts/6/statuses**', (r) =>
      r.fulfill({ json: new URL(r.request().url()).searchParams.get('max_id') ? [] : Array.from({ length: 20 }, (_, i) => post(String(200 - i))) }))
    await page.route('**/api/v1/accounts/6/featured_tags**', (r) => r.fulfill({ json: [] }))
    await page.goto('/@mira')
    await expect(page.getByText('post number 181')).toBeAttached()

    await page.mouse.wheel(0, 1500)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000)
    const back = page.getByRole('button', { name: 'Back' })
    await expect(back).toBeInViewport()
    const box = (await back.boundingBox())!
    const bar = top === 'bar' ? (await page.locator('.mobile-header').boundingBox())! : null
    // Just under the bar, or near the top of the window, and not hidden by it.
    const below = bar ? bar.y + bar.height : 0
    expect(box.y).toBeGreaterThanOrEqual(below)
    expect(box.y).toBeLessThan(below + 24)
  })
}
