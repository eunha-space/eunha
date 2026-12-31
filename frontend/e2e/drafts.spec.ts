import { expect, test, type Page } from '@playwright/test'

// Posts saved to finish later: saved on closing the composer, and chosen or
// deleted in the window of drafts. Every request is stubbed.
const me = {
  id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', note: '',
  url: 'https://example.invalid/@alice', uri: 'https://example.invalid/users/alice',
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 0,
  created_at: '2026-01-01T00:00:00.000Z', last_status_at: null, locked: false, bot: false, group: false,
}

type Stub = { id: string; text: string; [key: string]: unknown }

const draft = (id: string, text: string, more = {}): Stub => ({
  id, text, spoiler_text: null, visibility: 'public', sensitive: null, poll: null, scheduled_at: null,
  in_reply_to_id: null, quoted_status_id: null, media_attachments: [], updated_at: '2026-01-01T00:00:00.000Z',
  ...more,
})

// Answers with `drafts`, and gives every request that changed them.
async function signedIn(page: Page, drafts: Stub[] = []) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...me, source: { privacy: 'public' } } }),
  )
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/scheduled_statuses**', (r) => r.fulfill({ json: [] }))
  const calls: string[] = []
  await page.route('**/api/eunha/v1/drafts**', async (route) => {
    const request = route.request()
    const id = new URL(request.url()).pathname.split('/')[5]
    if (request.method() === 'GET') return route.fulfill({ json: drafts })
    calls.push(`${request.method()} ${id ?? ''}`.trim())
    if (id) drafts.splice(drafts.findIndex((d) => d.id === id), 1)
    if (request.method() === 'DELETE') return route.fulfill({ json: {} })
    const saved = draft(id ?? '9', request.postDataJSON().text)
    drafts.unshift(saved)
    return route.fulfill({ json: saved })
  })
  return calls
}

const composer = (page: Page) => page.locator('.compose-panel')
const drafts = (page: Page) => page.getByRole('dialog', { name: 'Drafts' })

test('a post saved on closing is finished from the drafts', async ({ page }) => {
  const calls = await signedIn(page)
  const sent: Record<string, unknown>[] = []
  await page.route('**/api/v1/statuses', (r) => {
    sent.push(r.request().postDataJSON())
    return r.fulfill({ json: {
      id: '5', content: '', account: me, visibility: 'public', created_at: '2026-01-01T00:00:00.000Z',
      media_attachments: [], mentions: [], tags: [], emojis: [], spoiler_text: '', url: '', uri: '',
    } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('textbox').fill('half a thought')
  // What is written cannot be lost to another draft.
  await expect(composer(page).getByRole('button', { name: 'Drafts' })).toHaveCount(0)
  await composer(page).getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('alertdialog', { name: 'Save this post?' }).getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved to your drafts.')).toBeVisible()
  await expect(composer(page)).toHaveCount(0)
  expect(calls).toEqual(['POST'])

  // The composer starts empty again, and the draft is in the list.
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await expect(page.getByRole('textbox')).toHaveValue('')
  await composer(page).getByRole('button', { name: 'Drafts' }).click()
  await drafts(page).getByRole('button', { name: 'half a thought' }).click()
  await expect(page.getByRole('textbox')).toHaveValue('half a thought')
  await expect(page.getByRole('textbox')).toBeFocused()

  await composer(page).getByRole('button', { name: 'Post', exact: true }).click()
  await expect.poll(() => sent).toMatchObject([{ status: 'half a thought' }])
  await expect.poll(() => calls).toEqual(['POST', 'DELETE 9'])
})

test('an opened draft asks only once it is changed, and is saved over', async ({ page }) => {
  const calls = await signedIn(page, [draft('3', 'as it was')])
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'New post', exact: true })).toBeVisible()
  const open = async () => {
    await page.keyboard.press('g')
    await page.keyboard.press('f')
    await drafts(page).getByTestId('draft').getByRole('button').click()
    await expect(page.getByRole('textbox')).toHaveValue('as it was')
  }
  await open()
  await composer(page).getByRole('button', { name: 'Close', exact: true }).click()
  await expect(composer(page)).toHaveCount(0)

  // Discarding the changes leaves the draft.
  await open()
  await page.getByRole('textbox').fill('something else')
  await page.keyboard.press('Escape')
  const prompt = page.getByRole('alertdialog', { name: 'Save your changes?' })
  await prompt.getByRole('button', { name: 'Discard' }).click()
  await expect(composer(page)).toHaveCount(0)
  expect(calls).toEqual([])

  await open()
  await page.getByRole('textbox').fill('as it is')
  await page.keyboard.press('Escape')
  const saving = page.waitForRequest((r) => r.method() === 'PUT')
  await prompt.getByRole('button', { name: 'Save' }).click()
  // What the draft has none of is said, or it would stay as it was.
  expect((await saving).postDataJSON()).toMatchObject({
    text: 'as it is', spoiler_text: null, poll: null, scheduled_at: null, in_reply_to_id: null, media_ids: [],
  })
  await expect.poll(() => calls).toEqual(['PUT 3'])
})

test('a post that could not be saved stays in the composer', async ({ page }) => {
  await signedIn(page)
  await page.route('**/api/eunha/v1/drafts', (r) => r.fulfill({ status: 500, json: {} }))
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await page.getByRole('textbox').fill('half a thought')
  await page.keyboard.press('Escape')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Could not save the draft.')).toBeVisible()
  await expect(page.getByRole('textbox')).toHaveValue('half a thought')
})

test('drafts are selected and deleted', async ({ page }) => {
  const calls = await signedIn(page, [draft('3', 'the third'), draft('2', 'the second'), draft('1', 'the first')])
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await composer(page).getByRole('button', { name: 'Drafts' }).click()
  await drafts(page).getByRole('button', { name: 'Edit' }).click()
  await expect(drafts(page).getByRole('button', { name: 'Delete' })).toBeDisabled()
  await drafts(page).getByText('the second').click()
  await drafts(page).getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('alertdialog', { name: 'Delete this draft?' }).getByRole('button', { name: 'Delete' }).click()
  await expect(drafts(page).getByTestId('draft')).toHaveText(['the third', 'the first'])
  expect(calls).toEqual(['DELETE 2'])

  await drafts(page).getByRole('button', { name: 'Edit' }).click()
  await drafts(page).getByRole('button', { name: 'Select all' }).click()
  await drafts(page).getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('alertdialog', { name: 'Delete 2 drafts?' }).getByRole('button', { name: 'Delete' }).click()
  await expect(drafts(page).getByText('No drafts yet.')).toBeVisible()

  await drafts(page).getByRole('tab', { name: 'Scheduled' }).click()
  await expect(drafts(page).getByText('No posts are waiting.')).toBeVisible()
})
