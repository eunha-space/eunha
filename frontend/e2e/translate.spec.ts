import { expect, test, type Page } from '@playwright/test'

const person = (id: string, name: string) => ({
  id, username: name.toLowerCase(), acct: name.toLowerCase(), display_name: name, note: '', url: `https://example.invalid/@${name.toLowerCase()}`,
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 1, following_count: 0, statuses_count: 1, created_at: '2026-01-01T00:00:00Z',
  locked: false, bot: false, group: false,
})
const alice = person('1', 'Alice')
const post = (id: string, language: string, text: string) => ({
  id, uri: `https://example.invalid/${id}`, url: `https://example.invalid/@bob/${id}`, created_at: '2026-01-01T00:00:00Z',
  account: person('2', 'Bob'), content: `<p>${text}</p>`, visibility: 'public', sensitive: false, spoiler_text: '', language,
  media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
  reblog: null, poll: null, card: null, favourited: true, bookmarked: false,
})
const korean = post('10', 'ko', '안녕하세요')
const english = post('11', 'en', 'good evening')

async function open(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/verify_credentials**', (r) => r.fulfill({ json: { ...alice, source: { privacy: 'public' } } }))
  await page.route('**/api/v2/instance', (r) => r.fulfill({ json: {
    domain: 'community.example', title: 'Community', registrations: { enabled: false }, configuration: { translation: { enabled: true } },
  } }))
  await page.route('**/api/v1/instance/translation_languages', (r) => r.fulfill({ json: { ko: ['en'], en: ['ko'] } }))
  await page.route('**/api/v1/favourites**', (r) => r.fulfill({ json: [korean, english] }))
  await page.goto('/favourites')
}

test('a post in another language is translated in place, and put back', async ({ page }) => {
  let calls = 0
  await open(page)
  await page.route('**/api/v1/statuses/10/translate', (r) => {
    calls++
    return r.fulfill({ json: {
      detected_source_language: 'ko', language: 'en', provider: 'Claude', content: '<p>hello</p>', spoiler_text: '', poll: null, media_attachments: [],
    } })
  })
  const card = page.locator('[data-post]').filter({ hasText: 'Bob' }).first()
  await expect(card.getByText('안녕하세요')).toBeVisible()
  await card.getByRole('button', { name: 'Translate post' }).click()
  await expect(card.getByText('hello')).toBeVisible()
  await expect(card.getByText('안녕하세요')).toHaveCount(0)
  await expect(card.getByText('Translated from Korean', { exact: true })).toBeVisible()

  await card.getByRole('button', { name: 'Show original' }).click()
  await expect(card.getByText('안녕하세요')).toBeVisible()
  await expect(card.getByText(/Translated from/)).toHaveCount(0)

  // It is kept, not asked for again.
  await card.getByRole('button', { name: 'Translate post' }).click()
  await expect(card.getByText('hello')).toBeVisible()
  expect(calls).toBe(1)
})

test('a post is offered by the language of its text before its tag', async ({ page }) => {
  await open(page)
  await page.route('**/api/v1/favourites**', (r) => r.fulfill({ json: [
    { ...post('12', 'en', '반갑습니다'), detected_language: 'ko' },
    { ...post('13', 'ko', 'see you soon'), detected_language: 'en' },
  ] }))
  await page.reload()
  const card = (text: string) => page.locator('[data-post]').filter({ hasText: text })
  await expect(card('반갑습니다').getByRole('button', { name: 'Translate post' })).toBeVisible()
  await expect(card('see you soon')).toBeVisible()
  await expect(card('see you soon').getByRole('button', { name: 'Translate post' })).toHaveCount(0)
})

test('a post in the reader’s language offers no translation', async ({ page }) => {
  await open(page)
  await expect(page.getByText('good evening')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Translate post' })).toHaveCount(1)
})

test('a post that is only a link offers no translation', async ({ page }) => {
  await open(page)
  const link = '<a href="https://news.example/story"><span class="invisible">https://</span><span>news.example/story</span></a>'
  await page.route('**/api/v1/favourites**', (r) => r.fulfill({ json: [
    post('14', 'ko', link),
    post('15', 'ko', `읽어 보세요 ${link}`),
  ] }))
  await page.reload()
  await expect(page.getByText('news.example/story')).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Translate post' })).toHaveCount(1)
})

test('a profile in another language is translated in place, and put back', async ({ page }) => {
  await open(page)
  const bio = { ...person('2', 'Bob'), note: '<p>고양이를 좋아합니다</p>', detected_language: 'ko', fields: [{ name: '사는 곳', value: '서울', verified_at: null }] }
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: bio }))
  await page.route('**/api/eunha/v1/accounts/2/translate', (r) => r.fulfill({ json: {
    detected_source_language: 'ko', language: 'en', provider: 'Claude', content: '<p>I like cats</p>', fields: [{ name: 'Lives in', value: 'Seoul' }],
  } }))
  await page.goto('/@bob')
  await page.getByRole('button', { name: 'Translate profile' }).click()
  await expect(page.getByText('I like cats')).toBeVisible()
  await expect(page.getByText('Lives in')).toBeVisible()
  await expect(page.getByText('Seoul')).toBeVisible()
  await expect(page.getByText('고양이를 좋아합니다')).toHaveCount(0)
  await page.getByRole('button', { name: 'Show original' }).click()
  await expect(page.getByText('고양이를 좋아합니다')).toBeVisible()
})

test('a bio in the reader’s language, or that may be, offers no translation', async ({ page }) => {
  await open(page)
  await page.route('**/api/v1/instance/translation_languages', (r) => r.fulfill({ json: { ko: ['en'], en: ['ko'], und: ['en', 'ko'] } }))
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: { ...person('2', 'Bob'), note: '<p>cats, coffee</p>' } }))
  const listed = page.waitForResponse('**/api/v1/instance/translation_languages')
  await page.goto('/@bob')
  await listed
  await expect(page.getByText('cats, coffee')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Translate profile' })).toHaveCount(0)
})

test('the card shown over a name translates the bio', async ({ page }) => {
  await open(page)
  const bob = { ...person('2', 'Bob'), note: '<p>고양이를 좋아합니다</p>' }
  await page.route('**/api/v1/favourites**', (r) => r.fulfill({ json: [{ ...english, account: bob }] }))
  // Only an account asked for by itself says what language it is in.
  await page.route('**/api/v1/accounts/2', (r) => r.fulfill({ json: { ...bob, detected_language: 'ko' } }))
  await page.route('**/api/eunha/v1/accounts/2/translate', (r) => r.fulfill({ json: {
    detected_source_language: 'ko', language: 'en', provider: 'Claude', content: '<p>I like cats</p>', fields: [],
  } }))
  await page.reload()
  await page.locator('[data-post]').getByRole('link', { name: 'Bob' }).first().hover()
  await page.getByRole('button', { name: 'Translate profile' }).click()
  await expect(page.getByText('I like cats')).toBeVisible()
})

test('a reader who may not have a post translated is told who may', async ({ page }) => {
  await open(page)
  await page.route('**/api/v1/statuses/10/translate', (r) => r.fulfill({ status: 403, json: {
    error: 'For supporters', notice: 'For supporters', code: 'translation_restricted', url: 'https://example.com/support',
  } }))
  await page.getByRole('button', { name: 'Translate post' }).click()
  await expect(page.getByText('For supporters')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Learn more' })).toBeVisible()
  await expect(page.getByText('안녕하세요')).toBeVisible()
})

test('a page opened again offers translations from the first, moving nothing later', async ({ page }) => {
  await open(page)
  await page.route('**/api/v1/notifications?**', (r) => r.fulfill({ json: [{
    id: '1', type: 'mention', created_at: '2026-01-01T00:00:00Z', account: person('2', 'Bob'),
    status: { ...post('12', 'en', '반갑습니다'), detected_language: 'ko' },
  }] }))
  await expect(page.getByRole('button', { name: 'Translate post' })).toHaveCount(1)
  // The server has yet to say what it translates.
  await page.route('**/api/v1/instance/translation_languages', () => {})
  await page.goto('/notifications')
  const card = page.locator('[data-post]').filter({ hasText: '반갑습니다' })
  await expect(card.getByRole('button', { name: 'Translate post' })).toBeVisible()
})
