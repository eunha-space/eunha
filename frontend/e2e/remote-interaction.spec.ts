import { expect, test } from '@playwright/test'

const account = { id: '1', username: 'carol', acct: 'carol@remote.example', display_name: 'Carol' }

async function signIn(page: import('@playwright/test').Page) {
  await page.addInitScript((me) => {
    localStorage.setItem('eunha:active-account', me.id)
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 't', account: me }]))
  }, { id: '9', username: 'alice', acct: 'alice' })
}

test('the remote follow page shows the account it was sent to', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v2/search**', (r) =>
    r.fulfill({ json: { accounts: [account], statuses: [], hashtags: [] } }),
  )

  await page.goto('/authorize_interaction?uri=carol%40remote.example')
  await expect(page).toHaveURL(/\/@carol@remote\.example$/)
})

test('the remote follow page says so when it finds nothing', async ({ page }) => {
  await signIn(page)
  await page.route('**/api/v2/search**', (r) =>
    r.fulfill({ json: { accounts: [], statuses: [], hashtags: [] } }),
  )

  await page.goto('/authorize_interaction?uri=https%3A%2F%2Fremote.example%2Fnope')
  await expect(page.getByText('Nothing was found at that address.')).toBeVisible()
})

test('sharing opens the composer with what was shared', async ({ page }) => {
  await signIn(page)

  await page.goto('/share?title=A%20title&text=Some%20text&url=https%3A%2F%2Fexample.com%2F')
  await expect(page.getByRole('textbox').first()).toHaveValue(
    'A title Some text https://example.com/',
  )
})

// A visitor who is not signed in is asked for their own server, which is
// looked up by WebFinger from `/remote_interaction_helper`, and sent there.
const bob = {
  id: '2', username: 'bob', acct: 'bob@troll.example', display_name: 'Bob', note: '',
  url: 'https://troll.example/@bob', uri: 'https://troll.example/users/bob',
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', last_status_at: null, locked: false, bot: false, group: false,
}
const post = {
  id: '10', account: bob, content: '<p>Hello</p>', created_at: '2026-01-01T00:00:00Z',
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: 'https://troll.example/users/bob/statuses/10', url: 'https://troll.example/@bob/10',
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
  media_attachments: [], mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
}

async function visitBob(page: import('@playwright/test').Page) {
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: bob }))
  await page.route('**/api/v1/accounts/2/statuses**', (r) =>
    r.fulfill({ json: new URL(r.request().url()).searchParams.get('pinned') ? [] : [post] }),
  )
  await page.goto('/@bob@troll.example')
}

// What the visitor's server answers: CORS-readable, as servers serve it.
const jrd = (links: unknown[]) => ({
  json: { subject: 'acct:me@home.example', links },
  headers: { 'Access-Control-Allow-Origin': '*' },
})

test('a visitor follows from their own server, by its FEP-3b86 handler', async ({ page }) => {
  await page.route('https://home.example/.well-known/webfinger**', (r) =>
    r.fulfill(jrd([
      { rel: 'https://w3id.org/fep/3b86/Follow', template: 'https://home.example/follow?target={object}' },
      { rel: 'http://ostatus.org/schema/1.0/subscribe', template: 'https://home.example/authorize_interaction?uri={uri}' },
    ])),
  )
  await page.route('https://home.example/follow**', (r) => r.fulfill({ body: 'home', contentType: 'text/html' }))
  await visitBob(page)

  await page.getByRole('button', { name: 'Follow', exact: true }).click()
  const dialog = page.getByTestId('interaction-dialog')
  await expect(dialog.getByText('To follow Bob, sign in where you have an account')).toBeVisible()
  await dialog.getByTestId('interaction-server').fill('me@home.example')
  await dialog.getByRole('button', { name: 'Go' }).click()

  await expect(page).toHaveURL(
    'https://home.example/follow?target=https%3A%2F%2Ftroll.example%2F%40bob',
  )
  // Back here, the dialog offers the same server again.
  await page.goto('/@bob@troll.example')
  await page.getByRole('button', { name: 'Follow', exact: true }).click()
  await expect(page.getByTestId('interaction-server')).toHaveValue('me@home.example')
})

test('a visitor favourites from a server that has no handler, on its authorize page', async ({ page }) => {
  await page.route('https://home.example/.well-known/webfinger**', (r) =>
    r.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' } }),
  )
  await page.route('https://home.example/authorize_interaction**', (r) =>
    r.fulfill({ body: 'home', contentType: 'text/html' }),
  )
  await visitBob(page)

  await page.getByRole('button', { name: 'Like', exact: true }).click()
  const dialog = page.getByTestId('interaction-dialog')
  await expect(dialog.getByText('To interact with this post by Bob')).toBeVisible()
  await dialog.getByTestId('interaction-server').fill('home.example')
  await dialog.getByRole('button', { name: 'Go' }).click()

  await expect(page).toHaveURL(
    'https://home.example/authorize_interaction?uri=https%3A%2F%2Ftroll.example%2Fusers%2Fbob%2Fstatuses%2F10',
  )
})

test('a visitor whose server is this one is asked to sign in here', async ({ page }) => {
  await page.route('**/api/v1/apps', (r) =>
    r.fulfill({ json: { client_id: 'c', client_secret: 's', id: '1', name: 'eunha' } }),
  )
  await page.route('**/oauth/authorize**', (r) => r.fulfill({ body: 'sign in', contentType: 'text/html' }))
  await visitBob(page)

  await page.getByRole('button', { name: 'Repost' }).click()
  const host = new URL(page.url()).host
  await page.getByTestId('interaction-server').fill(`me@${host}`)
  await page.getByRole('button', { name: 'Go' }).click()
  await expect(page).toHaveURL(/\/oauth\/authorize\?/)
})

test('an address that cannot name a server is refused', async ({ page }) => {
  await visitBob(page)
  await page.getByRole('button', { name: 'Reply' }).click()
  await page.getByTestId('interaction-server').fill('/nope')
  await expect(page.getByRole('alert')).toContainText('Could not find that site')
  await expect(page.getByRole('button', { name: 'Go' })).toBeDisabled()
})

test('a visitor chooses in a poll, and votes from their own server', async ({ page }) => {
  await page.route('**/api/v1/accounts/lookup**', (r) => r.fulfill({ json: bob }))
  await page.route('**/api/v1/accounts/2/statuses**', (r) =>
    r.fulfill({
      json: new URL(r.request().url()).searchParams.get('pinned') ? [] : [{
        ...post,
        poll: {
          id: '5', expires_at: '2099-01-01T00:00:00Z', expired: false, multiple: false,
          votes_count: 0, voters_count: 0, voted: false, own_votes: [], emojis: [],
          options: [{ title: 'Tea', votes_count: 0 }, { title: 'Coffee', votes_count: 0 }],
        },
      }],
    }),
  )
  await page.goto('/@bob@troll.example')
  await page.getByText('Tea').click()
  await page.getByRole('button', { name: 'Vote' }).click()
  await expect(page.getByTestId('interaction-dialog')).toBeVisible()
})
