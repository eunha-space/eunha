import { expect, test, type Page } from '@playwright/test'

// Mastodon `UserRole::FLAGS`.
const ADMINISTRATOR = 1 << 0
const MANAGE_REPORTS = 1 << 4

const account = (id: string, acct: string) => ({
  id,
  username: acct.split('@')[0],
  acct,
  display_name: acct,
  note: '',
  url: `https://example.com/@${acct}`,
  uri: `https://example.com/users/${acct}`,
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

const adminAccount = (id: string, acct: string, extra: Record<string, unknown> = {}) => ({
  id,
  username: acct.split('@')[0],
  domain: acct.includes('@') ? acct.split('@')[1] : null,
  created_at: '2026-01-01T00:00:00.000Z',
  email: `${acct.split('@')[0]}@example.com`,
  ip: '192.0.2.1',
  ips: [],
  role: { id: '-99', name: '' },
  confirmed: true,
  suspended: false,
  silenced: false,
  sensitized: false,
  disabled: false,
  approved: true,
  locale: 'en',
  invite_request: null,
  account: account(id, acct),
  ...extra,
})

const report = {
  id: '7',
  action_taken: false,
  action_taken_at: null,
  category: 'spam',
  comment: 'Selling things in replies',
  forwarded: false,
  created_at: '2026-09-30T00:00:00.000Z',
  updated_at: '2026-09-30T00:00:00.000Z',
  account: adminAccount('2', 'carol'),
  target_account: adminAccount('3', 'spammer'),
  assigned_account: null,
  action_taken_by_account: null,
  statuses: [],
  rules: [],
}

async function signIn(page: Page, permissions: number) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({
      json: {
        ...account('1', 'alice'),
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

// Administration is in the account menu, which the rail's card opens.
test('the rail offers moderation only to a role that has it', async ({ page }) => {
  await signIn(page, 1 << 16) // invite_users alone
  await page.goto('/')
  const rail = page.locator('aside')
  await expect(rail.getByRole('link', { name: 'Home' })).toBeVisible()
  await rail.getByRole('button', { name: 'Account menu' }).click()
  await expect(page.getByRole('menuitem', { name: 'Settings' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Administration' })).toHaveCount(0)
})

// A profile leads straight to the account's page here, for a role that may
// open it.
for (const [who, permissions, suspended, offered] of [
  ['one who manages users', ADMINISTRATOR, false, true],
  ['one who manages users, once it is suspended', ADMINISTRATOR, true, true],
  ['no one else', MANAGE_REPORTS, false, false],
] as const) {
  test(`a profile leads to its moderation page for ${who}`, async ({ page }) => {
    await signIn(page, permissions)
    await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: { ...account('3', 'spammer'), suspended } }))
    await page.route('**/api/v1/accounts/relationships**', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/v1/accounts/3/**', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/v1/admin/accounts/3', (r) => r.fulfill({ json: adminAccount('3', 'spammer', { suspended }) }))
    await page.goto('/@spammer')
    if (suspended) await expect(page.getByRole('heading', { name: 'Account suspended' })).toBeVisible()
    else await expect(page.getByRole('button', { name: 'Copy handle' })).toBeVisible()
    const moderate = page.getByRole('link', { name: /^Open moderation interface for @spammer/ })
    if (!offered) {
      await expect(moderate).toHaveCount(0)
      return
    }
    await moderate.click()
    await expect(page).toHaveURL(/\/admin\/accounts\/3$/)
    await expect(page.getByRole('link', { name: 'View profile' })).toHaveAttribute('href', '/@spammer')
  })
}

test('a profile’s menu hides it from recommendations and allows it again', async ({ page }) => {
  await signIn(page, ADMINISTRATOR)
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: account('3', 'spammer') }))
  await page.route('**/api/v1/accounts/3/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/relationships**', (r) =>
    r.fulfill({ json: [{ id: '3', following: false, followed_by: false, requested: false }] }))
  let suppressed = false
  const details = () => ({ registration_application: null, trendable: false, follow_recommendation_suppressed: suppressed })
  await page.route('**/api/v1/admin/accounts/3/details', (r) => r.fulfill({ json: details() }))
  await page.route('**/api/v1/admin/accounts/3/follow_recommendations/suppression', (r) => {
    suppressed = r.request().method() === 'POST'
    return r.fulfill({ json: details() })
  })
  await page.goto('/@spammer')
  const menu = page.getByRole('button', { name: 'More actions for @spammer' })
  await menu.click()
  await page.getByRole('menuitem', { name: 'Hide from everyone’s recommendations' }).click()
  await expect.poll(() => suppressed).toBe(true)

  // Still known once the page is loaded again.
  await page.reload()
  await menu.click()
  await page.getByRole('menuitem', { name: 'Allow in recommendations' }).click()
  await expect.poll(() => suppressed).toBe(false)
})

test('a profile’s menu limits the account, and lifts the limit', async ({ page }) => {
  await signIn(page, ADMINISTRATOR)
  let limited = false
  let action: unknown = null
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: { ...account('3', 'spammer'), limited } }))
  await page.route('**/api/v1/accounts/3/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/relationships**', (r) =>
    r.fulfill({ json: [{ id: '3', following: false, followed_by: false, requested: false }] }))
  await page.route('**/api/v1/admin/warning_presets', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/admin/accounts/3', (r) => r.fulfill({ json: adminAccount('3', 'spammer', { silenced: limited }) }))
  await page.route('**/api/v1/admin/accounts/3/action', (r) => {
    action = r.request().postDataJSON()
    limited = true
    return r.fulfill({ json: {} })
  })
  await page.route('**/api/v1/admin/accounts/3/unsilence', (r) => {
    limited = false
    return r.fulfill({ json: adminAccount('3', 'spammer') })
  })
  await page.goto('/@spammer')
  const menu = page.getByRole('button', { name: 'More actions for @spammer' })
  await menu.click()
  await page.getByRole('menuitem', { name: 'Limit or suspend…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Limit', exact: true }).click()
  await expect.poll(() => action).toMatchObject({ type: 'silence', send_email_notification: false })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page).toHaveURL(/\/@spammer$/)

  await menu.click()
  await page.getByRole('menuitem', { name: 'Undo limit' }).click()
  await expect.poll(() => limited).toBe(false)
})

test('a moderator opens the report queue from the sections and works a report', async ({ page }) => {
  await signIn(page, MANAGE_REPORTS)
  await page.route(/\/api\/v1\/admin\/reports(\?.*)?$/, (r) => r.fulfill({ json: [report] }))
  await page.route('**/api/v1/admin/reports/7', (r) => r.fulfill({ json: report }))
  await page.route('**/api/v1/admin/accounts/3', (r) =>
    r.fulfill({ json: adminAccount('3', 'spammer') }),
  )
  await page.route('**/api/v1/instance/rules', (r) => r.fulfill({ json: [] }))
  let assigned = false
  await page.route('**/api/v1/admin/reports/7/assign_to_self', (r) => {
    assigned = true
    return r.fulfill({
      json: { ...report, assigned_account: adminAccount('1', 'alice') },
    })
  })
  let action: Record<string, unknown> | null = null
  await page.route('**/api/v1/admin/accounts/3/action', async (r) => {
    action = r.request().postDataJSON()
    await r.fulfill({ json: {} })
  })

  await page.goto('/')
  await page.locator('aside').getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('menuitem', { name: 'Administration' }).click()
  // `/admin` is the dashboard, which this role may not see: it goes on to
  // the first section it may open, and the side lists only what it may.
  await expect(page).toHaveURL(/\/admin\/reports$/)
  const sections = page.getByRole('navigation', { name: 'Administration sections' })
  await expect(sections.getByRole('link', { name: 'Reports' })).toBeVisible()
  await expect(sections.getByRole('link', { name: 'Dashboard' })).toHaveCount(0)
  await expect(page.getByText('Selling things in replies').filter({ visible: true })).toBeVisible()

  await page.getByRole('link', { name: /#7/ }).click()
  await expect(page).toHaveURL(/\/admin\/reports\/7$/)
  await page.getByRole('button', { name: 'Assign to me' }).click()
  await expect(page.getByRole('button', { name: 'Unassign' })).toBeVisible()
  expect(assigned).toBe(true)

  await page.getByRole('button', { name: 'Limit', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Moderate @spammer')).toBeVisible()
  await dialog.getByRole('button', { name: 'Limit', exact: true }).click()
  // No email unless the moderator asks for one (`moderation-email-opt-in`).
  await expect.poll(() => action).toMatchObject({
    type: 'silence',
    report_id: '7',
    send_email_notification: false,
  })
})

test('a remote account is offered no warning or freeze', async ({ page }) => {
  await signIn(page, ADMINISTRATOR)
  await page.route('**/api/v1/admin/accounts/9', (r) =>
    r.fulfill({ json: adminAccount('9', 'far@remote.example', { email: null, ip: null }) }),
  )
  await page.goto('/admin/accounts/9')
  await page.getByRole('button', { name: 'Moderate…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Suspend', { exact: true })).toBeVisible()
  await expect(dialog.getByText('Warning', { exact: true })).toHaveCount(0)
  await expect(dialog.getByText('Freeze', { exact: true })).toHaveCount(0)
})

test('a deleted local account renders without IP history or sign-in controls', async ({ page }) => {
  await signIn(page, ADMINISTRATOR)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/api/v1/admin/accounts/9', (r) =>
    r.fulfill({ json: adminAccount('9', 'deleted', {
      email: null, ip: null, ips: null, role: null,
      confirmed: null, disabled: null, approved: null, suspended: true,
    }) }),
  )
  await page.route('**/api/v1/admin/account_moderation_notes?target_account_id=9', (r) => r.fulfill({ json: [] }))
  await page.goto('/admin/accounts/9')
  await expect(page.getByRole('heading', { name: '@deleted', exact: true })).toBeVisible()
  await expect(page.getByText('Recent IPs', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Sign-in and role', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Reject', exact: true })).toHaveCount(0)
  expect(errors).toEqual([])
})

test('the account list distinguishes deleted, suspended, remote and pending accounts', async ({ page }) => {
  await signIn(page, ADMINISTRATOR)
  await page.route('**/api/v2/admin/accounts**', (r) => r.fulfill({ json: [
    adminAccount('9', 'deleted', { email: null, ips: null, approved: null, confirmed: null }),
    adminAccount('10', 'suspended', { suspended: true, approved: null, confirmed: null }),
    adminAccount('11', 'far@remote.example', { approved: null, confirmed: null }),
    adminAccount('12', 'pending', { approved: false, confirmed: false }),
    adminAccount('13', 'deleting', { account: { ...account('13', 'deleting'), suspended: true } }),
  ] }))
  await page.goto('/admin/accounts')
  const row = (id: string) => page.getByRole('row').filter({ has: page.locator(`a[href="/admin/accounts/${id}"]`) })
  await expect(row('9').getByRole('cell', { name: 'Deleted', exact: true })).toBeVisible()
  await expect(row('9').getByText('Pending', { exact: true })).toHaveCount(0)
  await expect(row('9').getByText('Unconfirmed', { exact: true })).toHaveCount(0)
  await expect(row('9')).toHaveClass(/opacity-60/)
  await expect(row('10').getByRole('cell', { name: 'Suspended', exact: true })).toBeVisible()
  await expect(row('10').getByText('Deleted', { exact: true })).toHaveCount(0)
  await expect(row('11').getByText('Deleted', { exact: true })).toHaveCount(0)
  await expect(row('12').getByRole('cell', { name: 'Pending Unconfirmed', exact: true })).toBeVisible()
  expect((await row('11').boundingBox())!.height).toBeLessThan(40)
  await expect(row('13').getByRole('cell', { name: 'Deleted', exact: true })).toBeVisible()
})

test('the account filters reach the v2 admin account list', async ({ page }) => {
  await signIn(page, ADMINISTRATOR)
  const queries: string[] = []
  await page.route('**/api/v2/admin/accounts**', (r) => {
    queries.push(new URL(r.request().url()).search)
    return r.fulfill({
      json: [adminAccount('4', 'newbie', { approved: false, invite_request: 'Hi!' })],
    })
  })
  await page.goto('/admin/accounts?status=pending')
  await expect(page.getByText('“Hi!”')).toBeVisible()
  expect(queries.some((q) => q.includes('status=pending'))).toBe(true)
})

test('a domain block that already exists is offered for editing', async ({ page }) => {
  await signIn(page, ADMINISTRATOR)
  const existing = {
    id: '5',
    domain: 'bad.example',
    digest: '',
    created_at: '2026-09-01T00:00:00.000Z',
    severity: 'suspend',
    reject_media: false,
    reject_reports: false,
    private_comment: null,
    public_comment: null,
    obfuscate: false,
  }
  await page.route(/\/api\/v1\/admin\/domain_blocks(\?|$)/, (r) =>
    r.request().method() === 'POST'
      ? r.fulfill({
          status: 422,
          json: { error: 'A domain block already exists', existing_domain_block: existing },
        })
      : r.fulfill({ json: [] }),
  )
  let patched: Record<string, unknown> | null = null
  await page.route('**/api/v1/admin/domain_blocks/5', async (r) => {
    patched = r.request().postDataJSON()
    await r.fulfill({ json: { ...existing, ...patched } })
  })

  await page.goto('/admin/domain_blocks')
  await page.getByRole('button', { name: 'Add domain block' }).click()
  await page.getByRole('textbox', { name: 'Domain' }).fill('bad.example')
  await page.getByRole('button', { name: 'Block domain' }).click()
  await page.getByRole('button', { name: 'Edit the existing block instead' }).click()
  await page.getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => patched).toMatchObject({ severity: 'silence' })
  await expect(page.getByText('bad.example', { exact: true })).toBeVisible()
})

test('domain blocks are listed one line each, with their comments', async ({ page }) => {
  await signIn(page, ADMINISTRATOR)
  const block = (id: string, domain: string, rest = {}) => ({
    id, domain, digest: '', created_at: '2026-09-01T00:00:00.000Z', severity: 'suspend',
    reject_media: false, reject_reports: false, private_comment: null, public_comment: null,
    obfuscate: false, ...rest,
  })
  const blocks = [
    block('1', 'bad.example', { moderation_subscription: { id: '4', name: 'IFTAS DNI' } }),
    block('2', 'loud.example', { severity: 'silence', reject_media: true, public_comment: 'Spam', private_comment: 'Ask again in May', created_by: { id: '1', username: 'alice' } }),
    block('3', 'old.example', { moderation_subscription: null, created_by: null }),
  ]
  await page.route('**/api/v1/admin/domain_blocks?with_origins=true', (r) => r.fulfill({ json: blocks }))
  let deleted = false
  await page.route('**/api/v1/admin/domain_blocks/1', async (r) => {
    deleted = r.request().method() === 'DELETE'
    await r.fulfill({ json: {} })
  })

  await page.goto('/admin/domain_blocks')
  const bad = page.getByRole('row').filter({ hasText: 'bad.example' })
  const loud = page.getByRole('row').filter({ hasText: 'loud.example' })
  await expect(loud.getByRole('cell', { name: 'Limit No media' })).toBeVisible()
  await expect(loud.getByText('Ask again in May')).toBeVisible()
  await expect(bad.getByRole('link', { name: 'IFTAS DNI' })).toHaveAttribute('href', '/admin/moderation_subscriptions/4')
  await expect(loud.getByRole('link', { name: '@alice' })).toHaveAttribute('href', '/admin/accounts/1')
  await expect(page.getByRole('row').filter({ hasText: 'old.example' }).getByRole('cell', { name: 'Unknown', exact: true })).toBeVisible()
  expect((await bad.boundingBox())!.height).toBeLessThan(40)

  // A phone has room for one column, so the rest goes under the domain.
  await page.setViewportSize({ width: 375, height: 800 })
  await expect(loud.getByRole('link', { name: '@alice' })).toBeVisible()
  await expect(bad.getByRole('button', { name: 'Unblock' })).toBeInViewport({ ratio: 1 })

  await bad.getByRole('button', { name: 'Unblock' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Unblock' }).click()
  await expect(bad).toHaveCount(0)
  expect(deleted).toBe(true)
})

test('reports are listed in a line, linking to the report and to who it is about', async ({ page }) => {
  await signIn(page, MANAGE_REPORTS)
  await page.route('**/api/v1/admin/reports?**', (r) => r.fulfill({ json: [report] }))
  await page.route('**/api/v1/admin/reports', (r) => r.fulfill({ json: [report] }))
  await page.goto('/admin/reports')
  const row = page.getByRole('row').filter({ hasText: 'spammer' })
  await expect(row.getByRole('cell', { name: 'Selling things in replies', exact: true })).toBeVisible()
  await expect(row.getByRole('cell', { name: '@carol', exact: true })).toBeVisible()
  expect((await row.boundingBox())!.height).toBeLessThan(40)
  await expect(row.getByRole('link', { name: /@spammer$/ }).first()).toHaveAttribute('href', '/admin/accounts/3')
  // Anywhere else in the row opens the report.
  await row.click()
  await expect(page).toHaveURL(/\/admin\/reports\/7$/)
})

test('a report notification links to the report', async ({ page }) => {
  await signIn(page, MANAGE_REPORTS)
  await page.route('**/api/v1/notifications?**', (r) =>
    r.fulfill({
      json: [
        {
          id: '100',
          type: 'admin.report',
          created_at: '2026-09-30T00:00:00.000Z',
          account: account('2', 'carol'),
          report: {
            id: '7',
            action_taken: false,
            category: 'spam',
            comment: 'Selling things',
            forwarded: false,
            created_at: '2026-09-30T00:00:00.000Z',
            status_ids: ['11'],
            rule_ids: [],
            target_account: account('3', 'spammer'),
          },
        },
      ],
    }),
  )
  await page.route('**/api/v1/markers**', (r) => r.fulfill({ json: {} }))
  await page.goto('/notifications')
  const link = page.getByRole('link', { name: /Report on @spammer ·/ })
  await expect(link).toHaveAttribute('href', '/admin/reports/7')
})

test('moderation notifications shorten only local handles', async ({ page }) => {
  await signIn(page, MANAGE_REPORTS)
  const report = (id: string, target: string) => ({
    id: `10${id}`,
    type: 'admin.report',
    created_at: '2026-09-30T00:00:00.000Z',
    account: account('2', 'carol'),
    report: {
      id, action_taken: false, category: 'spam', comment: '', forwarded: false,
      created_at: '2026-09-30T00:00:00.000Z', status_ids: [], rule_ids: [],
      target_account: { ...account(id, target.split('@')[0]), acct: target },
    },
  })
  await page.route('**/api/v1/notifications?**', (r) =>
    r.fulfill({
      json: [
        report('4', 'dave'),
        report('8', 'erin@remote.example'),
      ],
    }),
  )
  await page.route('**/api/v1/markers**', (r) => r.fulfill({ json: {} }))
  await page.goto('/notifications')
  await expect(page.getByRole('link', { name: /Report on @dave ·/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Report on @erin@remote\.example ·/ })).toBeVisible()
})

test('Notifications has a Moderation tab of reports and sign-ups for staff', async ({ page }) => {
  await signIn(page, MANAGE_REPORTS)
  const marked: unknown[] = []
  await page.route('**/api/v1/markers**', async (r) => {
    if (r.request().method() === 'POST') marked.push(r.request().postDataJSON())
    await r.fulfill({ json: {} })
  })
  const signUp = { id: '200', type: 'admin.sign_up', created_at: '2026-09-30T00:00:00.000Z', account: account('4', 'dave') }
  const follow = { id: '201', type: 'follow', created_at: '2026-09-30T00:00:00.000Z', account: account('5', 'erin') }
  await page.route('**/api/v1/notifications?**', (r) => {
    const types = new URL(r.request().url()).searchParams.getAll('types[]')
    if (types.length) expect(types).toEqual(['admin.report', 'admin.sign_up'])
    return r.fulfill({ json: types.length ? [signUp] : [follow, signUp] })
  })
  await page.goto('/notifications/moderation')
  await expect(page.getByText('dave signed up')).toBeVisible()
  await expect(page.getByText('followed you')).toHaveCount(0)
  // It says nothing of what else has come, so it leaves that unread.
  expect(marked).toEqual([])

  const frame = page.locator('.page-frame')
  await frame.getByRole('link', { name: 'All', exact: true }).click()
  await expect(page.getByText('followed you')).toBeVisible()
  await expect(frame.getByRole('link', { name: 'Moderation', exact: true })).toBeVisible()
})

test('Notifications has no Moderation tab for anyone else', async ({ page }) => {
  await signIn(page, 1 << 16) // invite_users alone
  await page.route('**/api/v1/markers**', (r) => r.fulfill({ json: {} }))
  await page.route('**/api/v1/notifications?**', (r) => r.fulfill({ json: [] }))
  await page.goto('/notifications/moderation')
  await expect(page).toHaveURL(/\/notifications$/)
  const frame = page.locator('.page-frame')
  await expect(frame.getByRole('link', { name: 'Mentions', exact: true })).toBeVisible()
  await expect(frame.getByRole('link', { name: 'Moderation', exact: true })).toHaveCount(0)
})

test('the audit log words each entry and links its target', async ({ page }) => {
  await signIn(page, ADMINISTRATOR)
  await page.route('**/api/v1/admin/action_logs/filters', (r) =>
    r.fulfill({
      json: {
        accounts: [{ key: '1', label: 'alice' }],
        action_types: [{ key: 'silence_account', label: 'Limit Account' }],
      },
    }),
  )
  await page.route(/\/api\/v1\/admin\/action_logs(\?.*)?$/, (r) =>
    r.fulfill({
      json: [
        {
          id: '40',
          action: 'silence',
          action_type: 'silence_account',
          target_type: 'Account',
          target_id: '3',
          created_at: '2026-09-30T00:00:00.000Z',
          account: account('1', 'alice'),
          template: "%{name} limited %{target}'s account",
          target: { text: 'spammer', href: '/admin/accounts/3' },
          changes: null,
          text: "alice limited spammer's account",
        },
      ],
    }),
  )
  await page.goto('/admin/action_logs')
  await expect(page.getByText("limited", { exact: false })).toBeVisible()
  await expect(page.getByRole('link', { name: 'spammer' })).toHaveAttribute(
    'href',
    '/admin/accounts/3',
  )
})

test('the moderation form offers warning presets', async ({ page }) => {
  await signIn(page, ADMINISTRATOR)
  await page.route('**/api/v1/admin/accounts/3', (r) =>
    r.fulfill({ json: adminAccount('3', 'spammer') }),
  )
  await page.route('**/api/v1/admin/account_moderation_notes**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/admin/roles', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/admin/warning_presets', (r) =>
    r.fulfill({
      json: [
        {
          id: '8',
          title: 'Spam',
          text: 'Stop spamming.',
          action_category: 'all_actions',
          created_at: '2026-09-01T00:00:00Z',
        },
      ],
    }),
  )
  let action: Record<string, unknown> | null = null
  await page.route('**/api/v1/admin/accounts/3/action', async (r) => {
    action = r.request().postDataJSON()
    await r.fulfill({ json: {} })
  })
  await page.goto('/admin/accounts/3')
  await page.getByRole('button', { name: 'Moderate…' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox', { name: 'Notify the user by email' }).click()
  await dialog.getByRole('combobox', { name: 'Warning preset' }).click()
  await page.getByRole('option', { name: 'Spam' }).click()
  await expect(dialog.getByText('Stop spamming.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Warning', exact: true }).click()
  await expect.poll(() => action).toMatchObject({ type: 'none', warning_preset_id: '8' })
})

test('a user appeals a strike against them', async ({ page }) => {
  await signIn(page, 1 << 16)
  const strike = {
    id: '21',
    action: 'silence',
    text: 'Too loud.',
    status_ids: null,
    created_at: '2026-09-30T00:00:00.000Z',
    target_account: account('1', 'alice'),
    appeal: null,
    overruled_at: null,
    appeal_eligible: true,
    appeal_deadline: '2026-10-20T00:00:00.000Z',
    can_appeal: true,
    statuses: [],
  }
  let appealed: Record<string, unknown> | null = null
  await page.route('**/api/v1/disputes/strikes/21', (r) => r.fulfill({ json: strike }))
  await page.route('**/api/v1/disputes/strikes/21/appeal', async (r) => {
    appealed = r.request().postDataJSON()
    await r.fulfill({
      json: {
        ...strike,
        can_appeal: false,
        appeal: {
          id: '5',
          text: 'I was quiet',
          state: 'pending',
          created_at: '2026-10-01T00:00:00.000Z',
          approved_at: null,
          rejected_at: null,
        },
      },
    })
  })
  await page.goto('/disputes/strikes/21')
  await expect(page.getByRole('heading', { name: /Limitation of account/ })).toBeVisible()
  await page.getByRole('textbox').fill('I was quiet')
  await page.getByRole('button', { name: 'Submit appeal' }).click()
  await expect.poll(() => appealed).toMatchObject({ text: 'I was quiet' })
  await expect(page.getByRole('heading', { name: 'Appeal', exact: true })).toBeVisible()
})

for (const [name, position] of [['equal', 100], ['higher', 200], ['lower', 10]] as const) {
  test(`role changes respect the ${name}-ranked user's current role`, async ({ page }) => {
    await signIn(page, ADMINISTRATOR)
    const targetRole = { id: '4', name: 'Target role', position }
    await page.route('**/api/v1/admin/accounts/3', (r) =>
      r.fulfill({ json: adminAccount('3', 'bob', { role: targetRole }) }),
    )
    await page.route('**/api/v1/admin/account_moderation_notes**', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/v1/admin/roles', (r) => r.fulfill({ json: [
      { id: '3', name: 'Owner', position: 100 },
      targetRole,
      { id: '5', name: 'Higher role', position: 300 },
    ] }))
    await page.goto('/admin/accounts/3')
    if (name !== 'lower') {
      await expect(page.getByText('You can only change roles for users whose role is below yours.')).toBeVisible()
      await expect(page.getByRole('combobox', { name: 'Role', exact: true })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Change role', exact: true })).toHaveCount(0)
    } else {
      await page.getByRole('combobox', { name: 'Role', exact: true }).click()
      await expect(page.getByRole('option', { name: 'Higher role', exact: true })).toHaveCount(0)
      await page.getByRole('option', { name: 'No role', exact: true }).click()
      await page.route('**/api/v1/admin/accounts/3/role', (r) => {
        expect(r.request().method()).toBe('PUT')
        expect(r.request().postDataJSON()).toEqual({ role_id: '' })
        return r.fulfill({ json: adminAccount('3', 'bob') })
      })
      await page.getByRole('button', { name: 'Change role', exact: true }).click()
      await expect(page.getByText('Role changed.', { exact: true })).toBeVisible()
    }
  })
}

// The administration has a window of its own: a bar with the way back, every
// section down the side with what waits in it, and `/admin` the dashboard.
test('on a phone the sections drawer scrolls to its last page', async ({ page }) => {
  // Short enough that the drawer's rows overflow it, as they do on any phone.
  await page.setViewportSize({ width: 390, height: 600 })
  await signIn(page, ADMINISTRATOR)
  await page.route('**/api/v1/admin/dashboard', (r) => r.fulfill({ json: {
    pending_appeals_count: 0, pending_reports_count: 0, pending_tags_count: 0, pending_users_count: 0, pending_server_checks: 0,
  } }))
  await page.route('**/api/v1/admin/measures', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/admin/dimensions', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/admin/retention', (r) => r.fulfill({ json: [] }))
  await page.route(/\/api\/v1\/admin\/action_logs(\?.*)?$/, (r) => r.fulfill({ json: [] }))
  await page.goto('/admin')
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()

  await page.getByRole('button', { name: 'Toggle Sidebar' }).click()
  const drawer = page.locator('[data-slot="sidebar"][data-mobile="true"]')
  const sections = drawer.getByRole('navigation', { name: 'Administration sections' })
  await expect(sections.getByRole('link', { name: 'Dashboard' })).toBeVisible()

  // The drawer stays within the screen, and the rows scroll inside it.
  const box = await drawer.boundingBox()
  expect(box!.y + box!.height).toBeLessThanOrEqual(600)
  const content = drawer.locator('[data-sidebar="content"]')
  const overflow = await content.evaluate((el) => el.scrollHeight - el.clientHeight)
  expect(overflow).toBeGreaterThan(0)

  // So the last page can be reached and opened, and the theme switch below
  // the rows is on screen all along.
  await expect(drawer.getByRole('group', { name: 'Theme' })).toBeInViewport()
  const last = sections.getByRole('link').last()
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeInViewport()
  expect(await content.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  const href = await last.getAttribute('href')
  await last.click()
  await expect(page).toHaveURL(new RegExp(`${href}$`))
})

// The folded groups used to be kept as a list; a browser that has one keeps
// its folds, and still starts with the technical pages folded.
test('the top bar reaches the edge of the window', async ({ page }) => {
  await signIn(page, MANAGE_REPORTS)
  await page.route('**/api/v1/admin/reports**', (r) => r.fulfill({ json: [] }))
  await page.goto('/admin/reports')
  await expect(page.getByText('Nothing to review.')).toBeVisible()
  const bar = (await page.getByRole('banner').boundingBox())!
  expect(bar.x + bar.width).toBe(page.viewportSize()!.width)
})

test('folds kept by an older version still hold', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  await signIn(page, ADMINISTRATOR)
  await page.addInitScript(() => localStorage.setItem('eunha:admin-folded', '["blocks","system"]'))
  await page.route('**/api/v1/admin/webhooks**', (r) => r.fulfill({ json: [] }))
  await page.goto('/admin/webhooks')
  const sections = page.getByRole('navigation', { name: 'Administration sections' })
  await expect(sections.getByRole('button', { name: /^Blocks/ })).toHaveAttribute('aria-expanded', 'false')
  await expect(sections.getByRole('button', { name: /^Moderation/ })).toHaveAttribute('aria-expanded', 'true')
  await expect(sections.getByRole('button', { name: /^Advanced/ })).toHaveAttribute('aria-expanded', 'false')
  await expect(sections.getByRole('link', { name: 'Webhooks' })).toBeVisible()
  await expect(sections.getByRole('link', { name: 'Relays' })).toHaveCount(0)
})

test('the administration opens on the dashboard, with every section beside it', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  await signIn(page, ADMINISTRATOR)
  await page.route('**/api/v1/admin/dashboard', (r) => r.fulfill({ json: {
    pending_appeals_count: 1, pending_reports_count: 3, pending_tags_count: 0, pending_users_count: 2, pending_server_checks: 4,
  } }))
  await page.route('**/api/v1/admin/measures', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/admin/dimensions', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/admin/retention', (r) => r.fulfill({ json: [] }))
  await page.route(/\/api\/v1\/admin\/action_logs(\?.*)?$/, (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v2/instance', (r) =>
    r.fulfill({ json: { domain: 'example.com', title: 'Galaxy', registrations: { enabled: false }, configuration: {} } }),
  )
  await page.goto('/admin')

  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
  await expect(page.locator('aside.sidebar-frame')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Back to Galaxy' })).toHaveAttribute('href', '/')
  const sections = page.getByRole('navigation', { name: 'Administration sections' })
  await expect(sections.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('data-active')
  await expect(sections.getByRole('listitem').filter({ hasText: 'Reports' }).first()).toContainText('3')
  await expect(page.getByRole('complementary', { name: 'Waiting for review' })).toContainText('Pending users')

  // What the server is to its visitors comes first, right under the dashboard.
  await expect(sections.getByRole('link').first()).toHaveText('Dashboard')
  for (const [at, name] of ['Branding', 'Visitors', 'Appearance', 'About'].entries()) {
    await expect(sections.getByRole('link').nth(at + 1)).toHaveText(name)
  }

  // Every page is a row of its own, under a heading that folds, and stays
  // folded from one page to the next.
  await expect(sections.getByRole('link', { name: 'Usernames' })).toBeVisible()
  const blocks = sections.getByRole('button', { name: /^Blocks/ })
  await expect(blocks).toHaveAttribute('aria-expanded', 'true')
  await blocks.click()
  await expect(blocks).toHaveAttribute('aria-expanded', 'false')
  await expect(blocks).toContainText('4 pages')
  await expect(sections.getByRole('link', { name: 'Usernames' })).toHaveCount(0)
  await page.route('**/api/v1/admin/domain_allows**', (r) => r.fulfill({ json: [] }))
  await sections.getByRole('link', { name: 'Domain allows' }).click()
  await expect(page).toHaveURL(/\/admin\/domain_allows$/)
  await expect(sections.getByRole('button', { name: /^Blocks/ })).toHaveAttribute('aria-expanded', 'false')
  // A folded group still shows the page that is open.
  await page.route('**/api/v1/admin/ip_blocks**', (r) => r.fulfill({ json: [] }))
  await page.goto('/admin/ip_blocks')
  await expect(sections.getByRole('link', { name: 'IP rules' })).toBeVisible()
  await expect(sections.getByRole('link', { name: 'Usernames' })).toHaveCount(0)

  // The technical pages start folded, and their heading says what waits in
  // them; once opened they stay open, whatever else is folded.
  const advanced = sections.getByRole('button', { name: /^Advanced/ })
  await expect(advanced).toHaveAttribute('aria-expanded', 'false')
  await expect(advanced.getByLabel('4 waiting')).toBeVisible()
  await expect(sections.getByRole('link', { name: 'Webhooks' })).toHaveCount(0)
  await advanced.click()
  await expect(sections.getByRole('link', { name: 'Webhooks' })).toBeVisible()
  await expect(sections.getByRole('listitem').filter({ hasText: 'Server health' })).toContainText('4')
  await expect(advanced.getByLabel('4 waiting')).toHaveCount(0)
  await page.reload()
  await expect(advanced).toHaveAttribute('aria-expanded', 'true')
  await expect(sections.getByRole('button', { name: /^Blocks/ })).toHaveAttribute('aria-expanded', 'false')

  // Finding a page looks in folded groups too.
  await page.getByRole('searchbox', { name: 'Find a page' }).fill('usernames')
  await expect(sections.getByRole('link', { name: 'Usernames' })).toBeVisible()
  await expect(sections.getByRole('link', { name: 'Reports' })).toHaveCount(0)

  // The theme is switched here too, as the account menu does elsewhere.
  await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'Dark' }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  // And the language.
  await page.getByRole('button', { name: 'Language' }).click()
  await page.getByRole('menuitemradio', { name: /한국어/ }).click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko')
  await expect(page.getByRole('link', { name: '대시보드' })).toBeVisible()
})

// Mastodon #40567 and #40398: the admin account page names the app the
// account signed up through, and says whether its posts may trend and whether
// it is recommended, with the controls for a role that manages taxonomies.
test('the account page shows the registration app, trends and recommendations', async ({ page }) => {
  await signIn(page, ADMINISTRATOR)
  await page.route('**/api/v1/admin/accounts/3', (r) =>
    r.fulfill({ json: adminAccount('3', 'spammer', { created_by_application_id: '12' }) }),
  )
  const details = {
    registration_application: { id: '12', name: 'Tusky' },
    trendable: true,
    follow_recommendation_suppressed: false,
  }
  await page.route('**/api/v1/admin/accounts/3/details', (r) => r.fulfill({ json: details }))
  const calls: string[] = []
  await page.route('**/api/v1/admin/accounts/3/trends/approval', (r) => {
    calls.push(`${r.request().method()} trends`)
    return r.fulfill({ json: { ...details, trendable: false } })
  })
  await page.route('**/api/v1/admin/accounts/3/follow_recommendations/suppression', (r) => {
    calls.push(`${r.request().method()} suppression`)
    return r.fulfill({ json: { ...details, trendable: false, follow_recommendation_suppressed: true } })
  })
  await page.goto('/admin/accounts/3')

  await expect(page.getByText('Registration app')).toBeVisible()
  await expect(page.getByText('Tusky')).toBeVisible()
  const trends = page.locator('div', { has: page.getByText('Trending posts', { exact: true }) }).last()
  await expect(page.getByText('Allowed', { exact: true })).toHaveCount(2)
  await expect(trends.getByText('Allowed', { exact: true })).toBeVisible()

  await trends.getByRole('button', { name: 'Disallow' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Disallow' }).click()
  await expect(trends.getByText('Disallowed', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Suppress any follow recommendation' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Suppress any follow recommendation' }).click()
  await expect(page.getByText('Suppressed', { exact: true })).toBeVisible()
  expect(calls).toEqual(['DELETE trends', 'POST suppression'])
})

test('a role without manage_taxonomies sees the trends row without its control', async ({ page }) => {
  await signIn(page, 1 << 10) // manage_users
  await page.route('**/api/v1/admin/accounts/3', (r) => r.fulfill({ json: adminAccount('3', 'spammer') }))
  await page.route('**/api/v1/admin/accounts/3/details', (r) =>
    r.fulfill({ json: { registration_application: null, trendable: false, follow_recommendation_suppressed: false } }),
  )
  await page.goto('/admin/accounts/3')
  await expect(page.getByText('Disallowed', { exact: true })).toBeVisible()
  await expect(page.getByText('Registration app')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Allow' })).toHaveCount(0)
})

// Mastodon #41186: staff who handle appeals see who decided one.
test('a decided appeal names who handled it', async ({ page }) => {
  await signIn(page, 1 << 9) // manage_appeals
  await page.route('**/api/v1/disputes/strikes/22', (r) =>
    r.fulfill({
      json: {
        id: '22',
        action: 'silence',
        text: '',
        status_ids: null,
        created_at: '2026-09-30T00:00:00.000Z',
        target_account: account('3', 'spammer'),
        appeal: {
          id: '6',
          text: 'Please',
          state: 'rejected',
          created_at: '2026-10-01T00:00:00.000Z',
          approved_at: null,
          rejected_at: '2026-10-02T00:00:00.000Z',
          handled_by: account('4', 'bob'),
        },
        overruled_at: null,
        appeal_eligible: true,
        appeal_deadline: '2026-10-20T00:00:00.000Z',
        can_appeal: false,
        statuses: [],
      },
    }),
  )
  await page.goto('/disputes/strikes/22')
  await expect(page.getByText('Appeal handled by')).toBeVisible()
  await expect(page.getByRole('link', { name: 'bob', exact: true })).toHaveAttribute('href', '/admin/accounts/4')
})

// On an iPhone a focused text field brings up the keyboard over half the
// drawer, where a drag no longer scrolls the list: the drawer opens with
// itself focused, and Tab goes on to Find a page.
test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 600 } })

  test('the sections drawer opens without focusing its search field', async ({ page }) => {
    await signIn(page, ADMINISTRATOR)
    await page.route('**/api/v1/admin/dashboard', (r) => r.fulfill({ json: {
      pending_appeals_count: 0, pending_reports_count: 0, pending_tags_count: 0, pending_users_count: 0, pending_server_checks: 0,
    } }))
    await page.route('**/api/v1/admin/measures', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/v1/admin/dimensions', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/v1/admin/retention', (r) => r.fulfill({ json: [] }))
    await page.route(/\/api\/v1\/admin\/action_logs(\?.*)?$/, (r) => r.fulfill({ json: [] }))
    await page.goto('/admin')
    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()

    await page.getByRole('button', { name: 'Toggle Sidebar' }).tap()
    const drawer = page.locator('[data-slot="sidebar"][data-mobile="true"]')
    const search = drawer.getByRole('searchbox', { name: 'Find a page' })
    await expect(drawer).toBeFocused()
    await expect(search).not.toBeFocused()
    await page.keyboard.press('Tab')
    await expect(search).toBeFocused()
  })
})

test('the suggestions that take no decision are applied together', async ({ page }) => {
  await signIn(page, ADMINISTRATOR)
  let left = [
    // key, in force, suggested, with follows
    ['bad.example', 'accept', ['reject'], false],
    ['meh.example', 'accept', ['limit'], false],
    ['friends.example', 'accept', ['reject'], true],
    ['harder.example', 'reject', ['limit'], false],
    ['both.example', 'accept', ['reject', 'limit'], false],
  ].map(([target_key, current_state, actions, has_follows], index) => ({
    target_type: 'domain',
    target_key,
    current_state,
    has_follows,
    suggestions: (actions as string[]).map((action, n) => ({ id: `${index}${n}`, action, state: 'mailed', subscription: { id: '1', name: 'Shared list' } })),
    advisories: (actions as string[]).map((action) => ({ action, subscription: { id: '1', name: 'Shared list' }, comment: null, labels: [] })),
  }))
  const sent: unknown[] = []
  await page.route('**/api/v1/admin/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/admin/moderation_suggestions', (r) => r.fulfill({ json: left }))
  await page.route('**/api/v1/admin/moderation_suggestions/apply', (r) => {
    const body = r.request().postDataJSON()
    sent.push(body)
    left = left.filter((target) => !body.ids.includes(target.suggestions[0].id))
    return r.fulfill({ json: { applied: body.ids.length } })
  })
  await page.goto('/admin/moderation_suggestions')
  await page.getByRole('button', { name: 'Apply all' }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('1 domain will be suspended')
  await expect(dialog).toContainText('1 domain will be limited')
  await expect(dialog).toContainText('3 domains stay here')
  await dialog.getByRole('checkbox', { name: /Also suspend 1 domain with follows/ }).click()
  await expect(dialog).toContainText('2 domains will be suspended')
  await dialog.getByRole('checkbox').click()
  await dialog.getByRole('button', { name: 'Apply 2' }).click()
  await expect(page.getByText('Applied 2 suggestions.')).toBeVisible()
  expect(sent).toEqual([{ ids: ['00', '10'], break_follows: false }])
  await expect(page.getByRole('link', { name: 'bad.example' })).toHaveCount(0)

  // Only the followed one can still go with the others, once asked for.
  await page.getByRole('button', { name: 'Apply all' }).click()
  await expect(dialog.getByRole('button', { name: 'Apply 0' })).toBeDisabled()
  await dialog.getByRole('checkbox').click()
  await dialog.getByRole('button', { name: 'Apply 1' }).click()
  await expect.poll(() => sent[1]).toEqual({ ids: ['20'], break_follows: true })
  await expect(page.getByRole('link', { name: 'harder.example' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Apply all' })).toHaveCount(0)
})

// The way back names the server: 으로 after a consonant, 로 after a vowel or ㄹ,
// and both where the spelling does not say how the name ends.
test.describe('in Korean', () => {
  test.use({ locale: 'ko-KR' })

  for (const [title, back] of [
    ['나루 소셜', '나루 소셜로 돌아가기'],
    ['은하', '은하로 돌아가기'],
    ['우리 모임', '우리 모임으로 돌아가기'],
    ['모임 7', '모임 7로 돌아가기'],
    ['Mastodon', 'Mastodon으로 돌아가기'],
    ['Space', 'Space(으)로 돌아가기'],
  ]) {
    test(`the way back from the administration names the server: ${title}`, async ({ page }) => {
      await signIn(page, ADMINISTRATOR)
      await page.route('**/api/v1/admin/**', (r) => r.fulfill({ json: [] }))
      await page.route('**/api/v2/instance', (r) =>
        r.fulfill({ json: { domain: 'example.com', title, registrations: { enabled: false }, configuration: {} } }),
      )
      await page.goto('/admin/reports')
      await expect(page.getByRole('link', { name: back, exact: true })).toHaveAttribute('href', '/')
    })
  }
})
