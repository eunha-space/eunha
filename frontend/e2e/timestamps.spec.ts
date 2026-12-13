import { expect, test } from '@playwright/test'

// A post's "2 minutes ago" gives its exact time on hover, in the reader's own
// timezone.
const account = {
  id: '2', username: 'bob', acct: 'bob@troll.example', display_name: 'Bob', note: '',
  url: 'https://troll.example/@bob', uri: 'https://troll.example/users/bob',
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', last_status_at: null, locked: false, bot: false, group: false,
}
const status = {
  id: '10', account, content: '<p>hello</p>', created_at: '2026-03-05T08:00:00Z', sensitive: false,
  spoiler_text: '', visibility: 'public', language: 'en', uri: 'https://troll.example/users/bob/statuses/10',
  url: 'https://troll.example/@bob/10', replies_count: 0, reblogs_count: 0, favourites_count: 0,
  edited_at: null, media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null,
  card: null, poll: null,
}

test.use({ timezoneId: 'Asia/Seoul', locale: 'en-US' })

test('hovering a post’s time shows it in local time', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-03-05T08:02:00Z'))
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [status] }))
  await page.goto('/')

  const time = page.locator('time[datetime="2026-03-05T08:00:00.000Z"]')
  await expect(time).toHaveText('2 minutes ago')
  await time.hover()
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveText('March 5, 2026 at 5:00 PM GMT+9')
})
