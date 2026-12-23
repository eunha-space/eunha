import { expect, test, type Page } from '@playwright/test'

// Mastodon `UserRole::FLAGS`.
const MANAGE_SETTINGS = 1 << 6
const MANAGE_RULES = 1 << 12

const account = {
  id: '1',
  username: 'alice',
  acct: 'alice',
  display_name: 'alice',
  note: '',
  url: 'https://example.com/@alice',
  uri: 'https://example.com/users/alice',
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

async function signIn(page: Page, permissions: number) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({
      json: {
        ...account,
        source: { privacy: 'public' },
        role: { id: '3', name: 'Admin', permissions: String(permissions) },
      },
    }),
  )
  await page.route('**/api/v1/notifications/unread_count**', (r) =>
    r.fulfill({ json: { count: 0 } }),
  )
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
}

const settings = {
  site_title: 'Galaxy',
  site_contact_username: '',
  site_contact_email: '',
  site_short_description: '',
  site_extended_description: '',
  site_terms: '',
  registrations_mode: 'open',
  closed_registrations_message: '',
  bootstrap_timeline_accounts: '',
  theme: 'default',
  require_invite_text: false,
  captcha_enabled: false,
  min_age: null,
  thumbnail: null,
  mascot: null,
  app_icon: null,
  favicon: null,
  overridden: [],
}

test('a settings page saves its own keys and no others', async ({ page }) => {
  await signIn(page, MANAGE_SETTINGS)
  let saved: string | null = null
  await page.route('**/api/v1/admin/settings', async (r) => {
    if (r.request().method() === 'PATCH') {
      saved = r.request().postData()
      await r.fulfill({ json: { ...settings, require_invite_text: true } })
    } else {
      await r.fulfill({ json: settings })
    }
  })

  await page.goto('/admin/settings/registrations')
  await expect(page.getByRole('heading', { name: /Registrations/ })).toBeVisible()
  await page.getByText('Require a reason to join').click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(() => saved).toContain('name="require_invite_text"')
  expect(saved).toContain('name="registrations_mode"')
  expect(saved).not.toContain('name="site_title"')
})

// Mastodon 5.0's crawler controls: the custom robots.txt is offered only
// once the override is on, and saved with it and `noindex`.
test('the crawlers page overrides robots.txt', async ({ page }) => {
  await signIn(page, MANAGE_SETTINGS)
  let saved: string | null = null
  await page.route('**/api/v1/admin/settings', async (r) => {
    if (r.request().method() === 'PATCH') {
      saved = r.request().postData()
      await r.fulfill({ json: { ...settings, override_robots: true, custom_robots: 'User-agent: *' } })
    } else {
      await r.fulfill({ json: { ...settings, override_robots: false, custom_robots: '', noindex: false } })
    }
  })

  await page.goto('/admin/settings/crawlers')
  await expect(page.getByRole('heading', { name: /Crawler controls/ })).toBeVisible()
  await expect(page.getByLabel('Custom robots.txt')).toHaveCount(0)
  await page.getByText('Override default robots.txt').click()
  await page.getByLabel('Custom robots.txt').fill('User-agent: *')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(() => saved).toContain('name="custom_robots"')
  expect(saved).toContain('name="override_robots"')
  expect(saved).toContain('name="noindex"')
  expect(saved).not.toContain('name="site_title"')
})

// The settings about other servers sit on a page of their own, and in
// limited federation mode the ones that do nothing are dimmed with a note.
test('the federation settings say what limited federation mode does', async ({ page }) => {
  await signIn(page, MANAGE_SETTINGS)
  await page.route('**/api/v2/instance', (r) =>
    r.fulfill({ json: { domain: 'example.com', title: 'Galaxy', configuration: { limited_federation: true } } }),
  )
  let saved: string | null = null
  await page.route('**/api/v1/admin/settings', async (r) => {
    if (r.request().method() === 'PATCH') {
      saved = r.request().postData()
      await r.fulfill({ json: settings })
    } else {
      await r.fulfill({ json: { ...settings, peers_api_enabled: true, show_domain_blocks: 'all' } })
    }
  })

  await page.goto('/admin/settings/federation')
  await expect(page.getByRole('heading', { name: /Federation/ })).toBeVisible()
  await expect(page.getByText('The settings that do nothing in this mode are dimmed.')).toBeVisible()
  await expect(page.getByText('Not published in limited federation mode, whatever this says.')).toBeVisible()
  await expect(page.getByText(/so this reaches signed-in users at most/).first()).toBeVisible()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(() => saved).toContain('name="peers_api_enabled"')
  expect(saved).toContain('name="show_domain_blocks"')
  // The feeds are under Visitors.
  expect(saved).not.toContain('name="remote_live_feed_access"')
  expect(saved).not.toContain('name="trends"')

  // The About page no longer has them.
  await page.goto('/admin/settings/about')
  await expect(page.getByRole('heading', { name: /About/ })).toBeVisible()
  await expect(page.getByText('Show domain blocks')).toHaveCount(0)
})

test('the landing page and who may read the feeds are saved together', async ({ page }) => {
  await signIn(page, MANAGE_SETTINGS)
  let saved: string | null = null
  await page.route('**/api/v1/admin/settings', async (r) => {
    if (r.request().method() === 'PATCH') saved = r.request().postData()
    await r.fulfill({ json: { ...settings, landing_page: 'overview', local_live_feed_access: 'public' } })
  })
  await page.goto('/admin/settings/visitors')
  await page.getByRole('combobox', { name: 'Access to live feeds featuring local posts' }).click()
  await page.getByRole('option', { name: 'Authenticated users only' }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(() => saved).toMatch(/name="local_live_feed_access"\r\n\r\nauthenticated/)
  expect(saved).toMatch(/name="landing_page"\r\n\r\noverview/)
  expect(saved).not.toContain('name="site_title"')
})

test('a rule is added and moved', async ({ page }) => {
  await signIn(page, MANAGE_RULES)
  const rule = (id: string, text: string) => ({
    id,
    text,
    hint: '',
    priority: 0,
    translations: [],
    created_at: '2026-09-30T00:00:00.000Z',
    updated_at: '2026-09-30T00:00:00.000Z',
  })
  let rules = [rule('1', 'Be kind')]
  let created: Record<string, unknown> | null = null
  await page.route('**/api/v1/admin/rules', async (r) => {
    if (r.request().method() === 'POST') {
      created = r.request().postDataJSON()
      rules = [...rules, rule('2', 'No spam')]
      await r.fulfill({ json: rules[1] })
    } else {
      await r.fulfill({ json: rules })
    }
  })
  await page.route('**/api/v1/admin/rules/2/move_up', async (r) => {
    rules = [rules[1], rules[0]]
    await r.fulfill({ json: rules })
  })

  await page.goto('/admin/rules')
  await expect(page.getByText('Be kind')).toBeVisible()
  await page.getByRole('textbox', { name: 'Rule', exact: true }).fill('No spam')
  await page.getByRole('button', { name: 'Add rule' }).click()
  await expect.poll(() => created).toMatchObject({ text: 'No spam' })
  await expect(page.getByText('No spam')).toBeVisible()
  await page.getByRole('button', { name: 'Move up' }).nth(1).click()
  await expect(page.locator('ol li').first()).toContainText('No spam')
})

// eunha's background: the Appearance page saves how it is drawn, and its
// preview draws the draft through the page's own background layer.
test('the appearance page sets how the background is drawn', async ({ page }) => {
  await signIn(page, MANAGE_SETTINGS)
  await page.route('**/media/sky.svg', (r) =>
    r.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#5b4f9a"/></svg>',
    }),
  )
  const background = { id: '7', var: 'background', url: '/media/sky.svg', content_type: 'image/svg+xml', file_size: 120, blurhash: null, meta: { width: 160, height: 90 }, updated_at: '2026-12-01T00:00:00Z' }
  const current = {
    ...settings,
    theme_color: 'mint',
    custom_css: '',
    background,
    background_dark: null,
    background_portrait: null,
    background_fit: 'cover',
    background_focal_point: '50,50',
    background_tile_width: null,
    background_fill: '',
    background_fade: 0,
    background_dark_fade: null,
    background_blur: 0,
    background_phones: 'drawer',
  }
  let saved: string | null = null
  await page.route('**/api/v1/admin/settings', async (r) => {
    if (r.request().method() === 'PATCH') {
      saved = r.request().postData()
      await r.fulfill({ json: current })
    } else {
      await r.fulfill({ json: current })
    }
  })

  await page.goto('/admin/settings/appearance')
  const preview = page.locator('.site-background-layer[data-preview]')
  await expect(preview).toHaveCSS('background-size', /auto, cover/)

  await page.getByRole('button', { name: 'Tile', exact: true }).click()
  await page.getByLabel('Tile width').fill('80')
  await expect(preview).toHaveCSS('background-size', /auto, 80px/)
  await expect(preview).toHaveCSS('background-repeat', /repeat, repeat/)

  // A click on the picture sets the focal point; its fields follow.
  const picture = page.getByRole('button', { name: 'Focal point' })
  const box = (await picture.locator('img').boundingBox())!
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.75)
  await expect(page.getByLabel('From the left')).toHaveValue('25')
  await expect(page.getByLabel('From the top')).toHaveValue('75')
  await expect(preview).toHaveCSS('background-position', /25% 75%/)

  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(() => saved).toContain('name="background_fit"')
  expect(saved).toMatch(/name="background_fit"\r\n\r\ntile/)
  expect(saved).toMatch(/name="background_tile_width"\r\n\r\n80/)
  expect(saved).toMatch(/name="background_focal_point"\r\n\r\n25,75/)
  expect(saved).toContain('name="background_phones"')
  expect(saved).not.toContain('name="site_title"')
})

// eunha's own look: an accent of the administrator's, page colours, a font
// and links of their own, saved from the Appearance page (`site_look`).
test('the appearance page saves an accent, page colours, a font and links', async ({ page }) => {
  await signIn(page, MANAGE_SETTINGS)
  const current = {
    ...settings,
    theme_color: 'mint',
    accent_color: '',
    background_color: '',
    background_color_dark: '',
    font_family: 'default',
    sidebar_links: '',
    custom_css: '',
    background: null,
    background_dark: null,
    background_portrait: null,
    background_fit: 'cover',
    background_focal_point: '50,50',
    background_tile_width: null,
    background_fill: '',
    background_fade: 0,
    background_dark_fade: null,
    background_blur: 0,
    background_phones: 'drawer',
  }
  let saved: string | null = null
  await page.route('**/api/v1/admin/settings', async (r) => {
    if (r.request().method() === 'PATCH') saved = r.request().postData()
    await r.fulfill({ json: current })
  })

  await page.goto('/admin/settings/appearance')
  // The accent's field shows only for a colour of one's own.
  await expect(page.getByLabel('Accent colour', { exact: true })).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Theme color' }).click()
  await page.getByRole('option', { name: 'A colour of your own' }).click()
  await page.getByLabel('Accent colour', { exact: true }).fill('#ff6600')

  // A page colour starts as eunha's own, until switched to one's own.
  await expect(page.getByLabel('Page colour, light theme', { exact: true })).toHaveCount(0)
  await page.getByRole('switch', { name: 'Eunha’s cream' }).click()
  await page.getByLabel('Page colour, light theme', { exact: true }).fill('#fdf6e3')

  await page.getByRole('combobox', { name: 'Font' }).click()
  await page.getByRole('option', { name: 'Serif', exact: true }).click()
  await page.getByLabel('Links in the navigation').fill('Blog | https://blog.example/')

  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(() => saved).toContain('name="theme_color"')
  expect(saved).toMatch(/name="theme_color"\r\n\r\ncustom/)
  expect(saved).toMatch(/name="accent_color"\r\n\r\n#ff6600/)
  expect(saved).toMatch(/name="background_color"\r\n\r\n#fdf6e3/)
  expect(saved).toMatch(/name="background_color_dark"\r\n\r\n\r\n/)
  expect(saved).toMatch(/name="font_family"\r\n\r\nserif/)
  expect(saved).toMatch(/name="sidebar_links"\r\n\r\nBlog \| https:\/\/blog.example\//)
})

// The feed access choices are named in the reader's language on every select,
// the hashtag and link feeds' too, whose two choices are a subset of the rest.
test.describe('in Korean', () => {
  test.use({ locale: 'ko-KR' })

  test('the visitors page names feed access in Korean', async ({ page }) => {
    await signIn(page, MANAGE_SETTINGS)
    await page.route('**/api/v1/admin/settings', (r) =>
      r.fulfill({ json: { ...settings, landing_page: 'overview', local_live_feed_access: 'public', local_topic_feed_access: 'public', remote_live_feed_access: 'public', remote_topic_feed_access: 'public' } }),
    )
    await page.goto('/admin/settings/visitors')
    await expect(page.getByRole('heading', { name: '서버 설정 · 방문자' })).toBeVisible()
    await expect(page.getByRole('combobox')).toHaveCount(5)
    const [landing, ...feeds] = await page.getByRole('combobox').all()
    await expect(landing).toContainText('개요')
    for (const select of feeds) {
      await expect(select).toContainText('모두')
    }
    await expect(page.getByText('Everyone')).toHaveCount(0)
  })
})

const MANAGE_FEDERATION = 1 << 5

const relay = {
  id: '1',
  uri: 'https://relay.invalid/actor',
  inbox_url: 'https://relay.invalid/inbox',
  account_id: '9',
  display_name: 'On relay',
  direction: 'bidirectional',
  requires_opt_in: false,
  state: 'accepted',
  enabled: true,
  follow_activity_id: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
}

// `[instance] relays = false`, which the server says as `relays: false`.
for (const off of [false, true]) {
  test(`relays turned ${off ? 'off can only be disabled and deleted' : 'on can be added and enabled'}`, async ({ page }) => {
    await signIn(page, MANAGE_FEDERATION)
    await page.route('**/api/eunha/v1/instance', (r) =>
      r.fulfill({ json: { hosting_provider: null, background: null, ...(off ? { relays: false } : {}) } }),
    )
    await page.route('**/api/v1/admin/relays', (r) =>
      r.fulfill({
        json: [relay, { ...relay, id: '2', uri: 'https://idle.invalid/actor', display_name: 'Idle relay', state: 'idle', enabled: false }],
      }),
    )
    await page.goto('/admin/relays')
    await expect(page.getByText('On relay', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Disable', exact: true })).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(2)
    await expect(page.getByText('has turned relays off')).toHaveCount(off ? 1 : 0)
    await expect(page.getByLabel('Handle of the relay')).toHaveCount(off ? 0 : 1)
    await expect(page.getByRole('button', { name: 'Enable', exact: true })).toHaveCount(off ? 0 : 1)
  })
}
