import { expect, test } from '@playwright/test'

import { streaming } from './streaming.ts'

// A suspended account is still served by the API — blanked, with
// `suspended: true` — so the profile page has to say so rather than render an
// empty shell. Stubbed here; no backend needed.
test('a suspended account shows a tombstone instead of a profile', async ({
  page,
}) => {
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: '1',
        username: 'ghost',
        acct: 'ghost',
        display_name: '',
        note: '',
        url: 'https://example.invalid/@ghost',
        uri: 'https://example.invalid/users/ghost',
        avatar: '/missing.png',
        avatar_static: '/missing.png',
        header: '/missing.png',
        header_static: '/missing.png',
        followers_count: 0,
        following_count: 0,
        statuses_count: 0,
        created_at: '2026-08-12T00:00:00.000Z',
        emojis: [],
        fields: [],
        locked: false,
        bot: false,
        group: false,
        discoverable: false,
        indexable: false,
        suspended: true,
      }),
    }),
  )

  await page.goto('/@ghost')

  await expect(
    page.getByRole('heading', { name: 'Account suspended' }),
  ).toBeVisible()
  // None of the normal profile furniture should be there.
  await expect(page.getByRole('button', { name: 'Follow' })).toBeHidden()
})

// Muting from a profile. Muting someone you follow keeps their notifications,
// which it does not for anyone else, so the page has to say which it did.
const account = {
  id: '2',
  username: 'bob',
  acct: 'bob',
  display_name: 'Bob',
  note: '',
  url: 'https://example.invalid/@bob',
  uri: 'https://example.invalid/users/bob',
  avatar: '/missing.png',
  avatar_static: '/missing.png',
  header: '/missing.png',
  header_static: '/missing.png',
  followers_count: 0,
  following_count: 0,
  statuses_count: 0,
  created_at: '2026-08-12T00:00:00.000Z',
  emojis: [],
  fields: [],
  locked: false,
  bot: false,
  group: false,
  discoverable: true,
  indexable: true,
}

const relationship = (muting: boolean, blocking = false, following = !blocking) => ({
  id: '2',
  // Blocking severs the follow, so a blocked account is not also followed.
  following,
  showing_reblogs: true,
  notifying: false,
  followed_by: false,
  blocking,
  blocked_by: false,
  muting,
  muting_notifications: muting && !following,
  requested: false,
  domain_blocking: false,
  endorsed: false,
  note: '',
})

for (const following of [true, false]) test(`a profile ${following ? 'you follow' : 'you do not follow'} can be muted, and says what the mute does`, async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })

  let muted = false
  let muteCalls = 0

  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: account }),
  )
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: { ...account, id: '1', username: 'alice', acct: 'alice' } }),
  )
  await page.route('**/api/v1/accounts/relationships**', (route) =>
    route.fulfill({ json: [relationship(muted, false, following)] }),
  )
  await page.route('**/api/v1/accounts/2/statuses**', (route) =>
    route.fulfill({ json: [] }),
  )
  await page.route('**/api/v1/accounts/2/mute', async (route) => {
    muteCalls += 1
    muted = true
    await route.fulfill({ json: relationship(true, false, following) })
  })

  await page.goto('/@bob')
  await expect(page.getByRole('button', { name: following ? 'Following' : 'Follow', exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'More actions for @bob' }).click()
  await page.getByRole('menuitem', { name: 'Mute', exact: true }).click()

  // The confirmation says whether notifications still come.
  const notifications = following ? 'but you still get notifications from them' : 'and you get no notifications from them'
  await expect(
    page.getByText(new RegExp(`^Muted @bob\\. .*${notifications}`)),
  ).toBeVisible()
  expect(muteCalls).toBe(1)

  // And the profile keeps saying so, for anyone arriving later.
  await expect(
    page.getByText(new RegExp(`^Muted\\. .*${notifications}`)),
  ).toBeVisible()
  await page.getByRole('button', { name: 'More actions for @bob' }).click()
  await expect(page.getByRole('menuitem', { name: 'Unmute', exact: true })).toBeVisible()
})

test("a followed profile's boosts are muted from its menu", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })

  let showingReblogs = true
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: account }),
  )
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: { ...account, id: '1', username: 'alice', acct: 'alice' } }),
  )
  await page.route('**/api/v1/accounts/relationships**', (route) =>
    route.fulfill({ json: [{ ...relationship(false), showing_reblogs: showingReblogs }] }),
  )
  await page.route('**/api/v1/accounts/2/statuses**', (route) =>
    route.fulfill({ json: [] }),
  )
  await page.route('**/api/v1/accounts/2/follow', async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ reblogs: !showingReblogs })
    showingReblogs = !showingReblogs
    await route.fulfill({ json: { ...relationship(false), showing_reblogs: showingReblogs } })
  })

  await page.goto('/@bob')
  await expect(page.getByRole('button', { name: 'Following' })).toBeVisible()
  // The setting is in the menu, not a switch beside the follow button.
  await expect(page.getByRole('switch', { name: 'Show reposts' })).toHaveCount(0)

  await page.getByRole('button', { name: 'More actions for @bob' }).click()
  await page.getByRole('menuitem', { name: 'Mute reposts', exact: true }).click()
  expect(showingReblogs).toBe(false)

  await page.getByRole('button', { name: 'More actions for @bob' }).click()
  await expect(page.getByRole('menuitem', { name: 'Unmute reposts', exact: true })).toBeVisible()
})

test('blocking a profile asks first, and says what the block undoes', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })

  let blocked = false
  let blockCalls = 0

  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: account }),
  )
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: { ...account, id: '1', username: 'alice', acct: 'alice' } }),
  )
  await page.route('**/api/v1/accounts/relationships**', (route) =>
    route.fulfill({ json: [relationship(false, blocked)] }),
  )
  await page.route('**/api/v1/accounts/2/statuses**', (route) =>
    route.fulfill({ json: [] }),
  )
  await page.route('**/api/v1/accounts/2/block', async (route) => {
    blockCalls += 1
    blocked = true
    await route.fulfill({ json: relationship(false, true) })
  })

  await page.goto('/@bob')
  await page.getByRole('button', { name: 'More actions for @bob' }).click()
  await page.getByRole('menuitem', { name: 'Block' }).click()

  // Unlike a mute, the block is not applied on the click: it asks first, and
  // the question says the part that cannot be undone.
  await expect(
    page.getByText(/Any follow between you is undone now, and unblocking later/),
  ).toBeVisible()
  expect(blockCalls).toBe(0)

  await page.getByRole('button', { name: 'Block', exact: true }).click()
  await expect(page.getByText(/^Blocked @bob\./)).toBeVisible()
  expect(blockCalls).toBe(1)

  await expect(
    page.getByText(/Blocked — they cannot follow you/),
  ).toBeVisible()
  await page.getByRole('button', { name: 'More actions for @bob' }).click()
  await expect(page.getByRole('menuitem', { name: 'Unblock' })).toBeVisible()
})

test('cancelling the block confirmation leaves the account unblocked', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })

  let blockCalls = 0

  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: account }),
  )
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: { ...account, id: '1', username: 'alice', acct: 'alice' } }),
  )
  await page.route('**/api/v1/accounts/relationships**', (route) =>
    route.fulfill({ json: [relationship(false)] }),
  )
  await page.route('**/api/v1/accounts/2/statuses**', (route) =>
    route.fulfill({ json: [] }),
  )
  await page.route('**/api/v1/accounts/2/block', async (route) => {
    blockCalls += 1
    await route.fulfill({ json: relationship(false, true) })
  })

  await page.goto('/@bob')
  await page.getByRole('button', { name: 'More actions for @bob' }).click()
  await page.getByRole('menuitem', { name: 'Block' }).click()
  await page.getByRole('button', { name: 'Cancel' }).click()

  expect(blockCalls).toBe(0)
  await page.getByRole('button', { name: 'More actions for @bob' }).click()
  await expect(page.getByRole('menuitem', { name: 'Block' })).toBeVisible()
})

// A locked account's follow stays a request until accepted, and clicking
// "Requested" has to withdraw it, not send it again.
// The button on the member's own profile is there only while someone waits
// for an answer, and only if the member approves followers. It has to come
// and go by itself: a request streams in, and answering the last one ends it.
test('the follow requests button shows only while requests wait', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  const streams = await streaming(page)
  let waiting = 0
  const alice = { ...account, id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', locked: true }
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: alice }))
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: { ...alice, source: { privacy: 'public', note: '', fields: [], follow_requests_count: waiting } } }),
  )
  await page.route('**/api/v1/accounts/relationships**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/1/statuses**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/follow_requests**', (route) => route.fulfill({ json: waiting ? [account] : [] }))
  await page.route('**/api/v1/follow_requests/2/authorize', (route) => {
    waiting = 0
    return route.fulfill({ json: relationship(false) })
  })

  await page.goto('/@alice')
  const edit = page.getByRole('button', { name: 'Edit profile' })
  const requests = page.getByLabel('Follow requests', { exact: true })
  await expect(edit).toBeVisible()
  await expect(requests).toHaveCount(0)

  await streams.ready('user:notification')
  waiting = 1
  streams.send('user:notification', 'notification', { id: '42', type: 'follow_request', created_at: '2026-01-01T00:00:00.000Z', account })
  await expect(requests).toBeVisible()

  await requests.click()
  await expect(page).toHaveURL(/\/follow-requests$/)
  await page.getByRole('button', { name: 'Accept' }).click()
  await expect(page.getByText('No pending follow requests.')).toBeVisible()
  await page.goBack()
  await expect(edit).toBeVisible()
  await expect(requests).toHaveCount(0)
})

test('an open profile has no follow requests button, even with a request waiting', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  const alice = { ...account, id: '1', username: 'alice', acct: 'alice', display_name: 'Alice' }
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: alice }))
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: { ...alice, source: { privacy: 'public', note: '', fields: [], follow_requests_count: 1 } } }),
  )
  await page.route('**/api/v1/accounts/1/statuses**', (route) => route.fulfill({ json: [] }))

  await page.goto('/@alice')
  await expect(page.getByRole('button', { name: 'Edit profile' })).toBeVisible()
  await expect(page.getByLabel('Follow requests', { exact: true })).toHaveCount(0)
})

test('a pending follow request is withdrawn from the profile', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  let requested = true
  const calls: string[] = []
  const pending = () => ({ ...relationship(false), following: false, requested })

  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: { ...account, locked: true } }),
  )
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: { ...account, id: '1', username: 'alice', acct: 'alice' } }),
  )
  await page.route('**/api/v1/accounts/relationships**', (route) =>
    route.fulfill({ json: [pending()] }),
  )
  await page.route('**/api/v1/accounts/2/statuses**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/2/follow', (route) => {
    calls.push('follow')
    requested = true
    return route.fulfill({ json: pending() })
  })
  await page.route('**/api/v1/accounts/2/unfollow', (route) => {
    calls.push('unfollow')
    requested = false
    return route.fulfill({ json: pending() })
  })

  await page.goto('/@bob')
  // Withdrawing asks first, as Mastodon does; cancelling keeps the request.
  await page.getByRole('button', { name: 'Requested' }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Withdraw request to follow @bob?' })
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toBeHidden()
  await expect(page.getByRole('button', { name: 'Requested' })).toBeVisible()
  expect(calls).toEqual([])
  await page.getByRole('button', { name: 'Requested' }).click()
  await confirm.getByRole('button', { name: 'Withdraw request' }).click()
  await expect(page.getByRole('button', { name: 'Follow', exact: true })).toBeVisible()
  expect(calls).toEqual(['unfollow'])
})

// eunha holds only what has federated of a remote account, so its profile
// links to the full one on the account's own server — for signed-out
// visitors too, who have no other actions in the menu.
test('a remote profile links to its original page', async ({ page }) => {
  const remote = {
    ...account,
    id: '3',
    acct: 'carol@remote.example',
    username: 'carol',
    display_name: 'Carol',
    url: 'https://remote.example/@carol',
    uri: 'https://remote.example/users/carol',
  }
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: remote }),
  )
  await page.route('**/api/v1/accounts/3/statuses**', (route) =>
    route.fulfill({ json: [] }),
  )

  await page.goto('/@carol@remote.example')
  await page
    .getByRole('button', { name: 'More actions for @carol@remote.example' })
    .click()
  const original = page.getByRole('menuitem', { name: 'Open original page' })
  await expect(original).toHaveAttribute('href', 'https://remote.example/@carol')
  await expect(original).toHaveAttribute('target', '_blank')
  // Signed out, there is nothing else to do with the account here.
  await expect(page.getByRole('menuitem', { name: 'Mute', exact: true })).toBeHidden()
})

// On a busy machine the page is drawn some time after the posts come, and the
// list can be found to end in view between the two.
for (const busy of [false, true]) test(`a remote profile takes in its latest posts as they are fetched${busy ? ', on a busy machine' : ''}`, async ({ page }) => {
  if (busy) await page.addInitScript(() => {
    const send = MessagePort.prototype.postMessage as (...args: unknown[]) => void
    // What React's scheduler waits for before it draws.
    MessagePort.prototype.postMessage = function (...args: unknown[]) {
      setTimeout(() => send.apply(this, args), 40)
    }
    window.IntersectionObserver = class extends IntersectionObserver {
      gone = false
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        super((entries, observer) => {
          setTimeout(() => this.gone || callback(entries, observer), 20)
        }, options)
      }
      disconnect() {
        this.gone = true
        super.disconnect()
      }
    }
  })
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  const remote = { ...account, id: '3', acct: 'carol@remote.example', username: 'carol', display_name: 'Carol' }
  const post = (id: string, text: string) => ({
    id,
    uri: `https://remote.example/${id}`,
    url: `https://remote.example/${id}`,
    created_at: '2026-08-12T00:00:00.000Z',
    account: remote,
    content: `<p>${text}</p>`,
    visibility: 'public',
    sensitive: false,
    spoiler_text: '',
    media_attachments: [],
    mentions: [],
    tags: [],
    emojis: [],
    replies_count: 0,
    reblogs_count: 0,
    favourites_count: 0,
  })
  let polls = 0
  let olderPolls = 0
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: remote }))
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: { ...account, id: '1', username: 'alice', acct: 'alice' } }),
  )
  await page.route('**/api/v1/accounts/relationships**', (route) =>
    route.fulfill({ json: [{ ...relationship(false), id: '3' }] }),
  )
  await page.route('**/api/v1/accounts/3/statuses**', (route) => {
    const params = new URL(route.request().url()).searchParams
    if (params.has('pinned')) return route.fulfill({ json: [] })
    const read = [
      ...(polls > 0 ? [post('30', 'The newest'), post('29', 'The next')] : []),
      ...(olderPolls > 0 ? [post('25', 'An older one')] : []),
      post('9', 'A stray'),
    ].filter((s) => Number(s.id) < Number(params.get('max_id') ?? 100))
    const headers: Record<string, string> = {}
    if (polls === 0) headers['Mastodon-Async-Refresh'] = 'id="abc", retry=1, result_count=0'
    else if (olderPolls === 0) {
      headers['Eunha-Posts-Complete-To'] = '29'
      if (!(Number(read[0]?.id) >= 29)) headers['Mastodon-Async-Refresh'] = 'id="def", retry=1, result_count=0'
    }
    return route.fulfill({ json: read, headers })
  })
  let readOn = () => {}
  const older = new Promise<void>((resolve) => (readOn = resolve))
  await page.route('**/api/v1_alpha/async_refreshes/def', async (route) => {
    await older
    olderPolls += 1
    return route.fulfill({ json: { async_refresh: { id: 'def', status: 'finished', result_count: 1 } } })
  })
  // One request too many first, which is waited out.
  let limited = false
  await page.route('**/api/v1_alpha/async_refreshes/abc', (route) => {
    if (!limited) {
      limited = true
      return route.fulfill({
        status: 429,
        headers: { 'X-RateLimit-Reset': new Date(Date.now() + 1500).toISOString() },
        json: { error: 'Too many requests' },
      })
    }
    polls += 1
    return route.fulfill({ json: { async_refresh: { id: 'abc', status: 'finished', result_count: 2 } } })
  })

  await page.goto('/@carol@remote.example')
  await expect(page.getByText('A stray')).toBeVisible()
  const fetching = page.getByRole('status').filter({ hasText: 'Fetching recent posts from remote.example' })
  await expect(fetching).toBeVisible()
  // In the middle, as the end of the list is told, and in its place.
  await expect(fetching).toHaveCSS('justify-content', 'center')
  await expect(fetching.locator('.animate-spin')).toBeVisible()
  await expect(page.getByText('End', { exact: true })).toBeHidden()
  // Reading on for older posts says so too, with no skeleton beside it.
  await expect(page.getByText('The next')).toBeVisible()
  const fetchingOlder = page.getByRole('status').filter({ hasText: 'Fetching older posts from remote.example' })
  await expect(fetchingOlder).toBeVisible()
  await expect(fetching).toBeHidden()
  await expect(page.locator('main [data-slot="skeleton"]')).toHaveCount(0)
  readOn()
  // The stray waits for the posts above it, read on coming to it.
  await expect(page.getByText(/^(The newest|The next|An older one|A stray)$/)).toHaveText([
    'The newest',
    'The next',
    'An older one',
    'A stray',
  ])
  await expect(fetching).toBeHidden()
  await expect(fetchingOlder).toBeHidden()
  expect(olderPolls).toBeGreaterThan(0)
})

// Profiles opened in tabs of their own, each asking after its account's posts
// every few seconds, used up the token's requests between them.
test('a tab out of sight does not ask after the posts being read', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    let state = 'hidden'
    Object.defineProperty(document, 'visibilityState', { get: () => state })
    Object.defineProperty(document, 'hidden', { get: () => state === 'hidden' })
    Object.assign(window, {
      look: () => {
        state = 'visible'
        document.dispatchEvent(new Event('visibilitychange'))
      },
    })
  })
  const remote = { ...account, id: '3', acct: 'carol@remote.example', username: 'carol', display_name: 'Carol' }
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: remote }))
  await page.route('**/api/v1/accounts/3/**', (route) => route.fulfill({ json: [] }))
  let polls = 0
  await page.route('**/api/v1/accounts/3/statuses**', (route) =>
    route.fulfill({
      json: [],
      headers: polls === 0 && !route.request().url().includes('pinned')
        ? { 'Mastodon-Async-Refresh': 'id="abc", retry=1, result_count=0' }
        : {},
    }),
  )
  await page.route('**/api/v1_alpha/async_refreshes/abc', (route) => {
    polls += 1
    return route.fulfill({ json: { async_refresh: { id: 'abc', status: 'finished', result_count: 0 } } })
  })

  await page.goto('/@carol@remote.example')
  const fetching = page.getByRole('status').filter({ hasText: 'Fetching recent posts from remote.example' })
  await expect(fetching).toBeVisible()
  await page.waitForTimeout(2500)
  expect(polls).toBe(0)

  await page.evaluate(() => (window as unknown as { look: () => void }).look())
  await expect(fetching).toBeHidden()
  expect(polls).toBe(1)
})

// What another server has not sent is not known to be missing, so the end of
// each list of a remote account's says it may be, and where the rest is.
test('the lists of a remote account say more may be on its server', async ({ page }) => {
  const remote = {
    ...account, id: '3', acct: 'carol@remote.example', username: 'carol', display_name: 'Carol',
    url: 'https://social.remote.example/@carol',
  }
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: remote }))
  await page.route('**/api/v1/accounts/3/**', (route) => route.fulfill({ json: [] }))
  for (const [path, missing, more] of [
    ['', 'Some posts from this profile may be missing.', 'See more posts on social.remote.example'],
    ['/followers', 'Followers for this profile may be missing.', 'See more followers on social.remote.example'],
    ['/following', 'Follows for this profile may be missing.', 'See more follows on social.remote.example'],
  ]) {
    await page.goto(`/@carol@remote.example${path}`)
    await expect(page.getByText(missing)).toBeVisible()
    await expect(page.getByRole('link', { name: more })).toHaveAttribute('href', remote.url)
  }
})

test('one’s own featured tab leads to their collections', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  const alice = { ...account, id: '1', username: 'alice', acct: 'alice' }
  await page.route('**/api/v1/accounts/1/**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: alice }))
  await page.route('**/api/v1/accounts/verify_credentials**', (route) => route.fulfill({ json: alice }))
  await page.goto('/@alice/featured')
  await expect(page.getByText('You have not featured any profiles or collections yet.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Manage collections' })).toHaveAttribute('href', '/collections')
})

test('follow lists someone hides say so, rather than that there are none', async ({ page }) => {
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: { ...account, id: '3', acct: 'carol', username: 'carol', hide_collections: true } }))
  await page.route('**/api/v1/accounts/3/**', (route) => route.fulfill({ json: [] }))
  await page.goto('/@carol/followers')
  await expect(page.getByText('This user has chosen to not make this information available')).toBeVisible()
  await expect(page.getByText('Nobody here yet.')).toHaveCount(0)
})

test('the server in a handle explains itself', async ({ page }) => {
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: { ...account, id: '3', acct: 'carol@remote.example', username: 'carol' } }))
  await page.route('**/api/v1/accounts/3/**', (route) => route.fulfill({ json: [] }))
  await page.goto('/@carol@remote.example')
  const server = page.getByRole('button', { name: 'remote.example: what is this?' })
  await expect(server).toHaveText('@remote.example')
  await server.click()
  await expect(page.getByText('A handle is like an email address')).toBeVisible()
  await expect(page.getByText('remote.example is the site this account’s profile and posts are on.')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText('A handle is like an email address')).toBeHidden()
  // By keyboard too, as it is not a native button.
  await server.press('Enter')
  await expect(page.getByText('A handle is like an email address')).toBeVisible()
})

// Its server is this one, so the handle leaves it out; the explanation and the
// copy button, which is for people on other servers, still name it.
test('a local handle shows no server, and is copied with it', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  // The handles' domain, which need not be the one the pages are on.
  await page.route('**/api/v2/instance', (route) => route.fulfill({ json: {
    domain: 'handles.example', title: 'Community', registrations: { enabled: false },
  } }))
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: account }))
  await page.route('**/api/v1/accounts/2/**', (route) => route.fulfill({ json: [] }))
  const instance = page.waitForResponse('**/api/v2/instance')
  await page.goto('/@bob')
  await instance
  const handle = page.getByRole('button', { name: '@bob: what is this?' })
  await expect(handle).toHaveText('@bob')
  await page.getByRole('button', { name: 'Copy handle' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('@bob@handles.example')
  await handle.click()
  await expect(page.getByText('Here, @bob is enough')).toBeVisible()
  await expect(page.getByText('need the whole handle, @bob@handles.example.')).toBeVisible()
  // The comparison is for a handle that has a server in it.
  await expect(page.getByText('A handle is like an email address')).toHaveCount(0)
})

test('a local profile has no original page to link to', async ({ page }) => {
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: account }),
  )
  await page.route('**/api/v1/accounts/2/statuses**', (route) =>
    route.fulfill({ json: [] }),
  )

  await page.goto('/@bob')
  await expect(page.getByText('@bob', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'More actions for @bob' }),
  ).toBeHidden()
  await expect(page.getByText('may be missing')).toHaveCount(0)
})

// A private note takes no room on a profile until there is one: it is added
// from the menu, and then shown above the bio with a button to edit it.
test('a private note is added from the menu and shown on the profile', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })

  let note = ''
  const saved: string[] = []

  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: account }),
  )
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: { ...account, id: '1', username: 'alice', acct: 'alice' } }),
  )
  await page.route('**/api/v1/accounts/relationships**', (route) =>
    route.fulfill({ json: [{ ...relationship(false), note }] }),
  )
  await page.route('**/api/v1/accounts/2/statuses**', (route) =>
    route.fulfill({ json: [] }),
  )
  await page.route('**/api/v1/accounts/2/note', async (route) => {
    note = (route.request().postDataJSON() as { comment: string }).comment
    saved.push(note)
    await route.fulfill({ json: { ...relationship(false), note } })
  })

  await page.goto('/@bob')
  await expect(page.getByRole('button', { name: 'Following' })).toBeVisible()
  const title = 'Personal note (visible only to you)'
  await expect(page.getByRole('region', { name: title })).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: title })).toHaveCount(0)

  await page.getByRole('button', { name: 'More actions for @bob' }).click()
  await page.getByRole('menuitem', { name: 'Add a personal note' }).click()
  await page.getByRole('textbox', { name: title }).fill('Met at the meetup.')
  await page.getByRole('button', { name: 'Save note' }).click()

  const shown = page.getByRole('region', { name: title })
  await expect(shown).toContainText('Met at the meetup.')
  expect(saved).toEqual(['Met at the meetup.'])

  await shown.getByRole('button', { name: 'Edit personal note' }).click()
  await expect(page.getByRole('textbox', { name: title })).toHaveValue('Met at the meetup.')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(shown).toContainText('Met at the meetup.')

  await page.getByRole('button', { name: 'More actions for @bob' }).click()
  await expect(page.getByRole('menuitem', { name: 'Edit personal note' })).toBeVisible()
})

// Writing to someone is as easy to find on their profile as following them:
// Mention and Message sit beside Follow. Mention opens the composer addressed
// to them, Message the conversation with them.
test('a profile is mentioned or messaged from beside Follow', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: account }),
  )
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: { ...account, id: '1', username: 'alice', acct: 'alice' } }),
  )
  await page.route('**/api/v1/accounts/relationships**', (route) =>
    route.fulfill({ json: [{ ...relationship(false), following: false }] }),
  )
  await page.route('**/api/v1/accounts/2/statuses**', (route) =>
    route.fulfill({ json: [] }),
  )

  await page.goto('/@bob')
  await expect(page.getByRole('button', { name: 'Follow', exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Mention', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'New post' })).toBeVisible()
  await expect(page.getByRole('textbox')).toHaveValue('@bob ')
  await expect(page.getByRole('textbox')).toBeFocused()
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('textbox')).toHaveCount(0)

  // The sidebar's button starts a post to nobody, as on every page.
  await expect(page.getByRole('button', { name: 'Mention @bob', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  await expect(page.getByRole('textbox')).toHaveValue('')
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('textbox')).toHaveCount(0)

  // A phone's mentions them.
  const size = page.viewportSize()!
  await page.setViewportSize({ width: 393, height: 740 })
  await expect(page.getByRole('button', { name: 'New post', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Mention @bob', exact: true }).click()
  await expect(page.getByRole('textbox')).toHaveValue('@bob ')
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('textbox')).toHaveCount(0)
  await page.setViewportSize(size)

  await page.route('**/api/eunha/v1/chats**', (route) => route.fulfill({ json: [] }))
  await page.getByRole('button', { name: 'Message', exact: true }).click()
  await expect(page).toHaveURL(/\/messages\/@bob$/)
  await expect(page.getByRole('heading', { name: 'New message' })).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Write a message' })).toBeFocused()
})

// A profile says when its account follows you, beside the handle, as
// Mastodon's does; one that does not says nothing.
test('a profile that follows you says so beside the handle', async ({ page }) => {
  let followedBy = true
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: account }),
  )
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: { ...account, id: '1', username: 'alice', acct: 'alice' } }),
  )
  await page.route('**/api/v1/accounts/relationships**', (route) =>
    route.fulfill({ json: [{ ...relationship(false), followed_by: followedBy }] }),
  )
  await page.route('**/api/v1/accounts/2/statuses**', (route) =>
    route.fulfill({ json: [] }),
  )

  await page.goto('/@bob')
  await expect(page.getByText('Follows you', { exact: true })).toBeVisible()

  followedBy = false
  await page.reload()
  await expect(page.getByRole('button', { name: 'Following', exact: true })).toBeVisible()
  await expect(page.getByText('Follows you', { exact: true })).toHaveCount(0)
})

test('a blocked profile offers no mention or message', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: account }),
  )
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: { ...account, id: '1', username: 'alice', acct: 'alice' } }),
  )
  await page.route('**/api/v1/accounts/relationships**', (route) =>
    route.fulfill({ json: [relationship(false, true)] }),
  )
  await page.route('**/api/v1/accounts/2/statuses**', (route) =>
    route.fulfill({ json: [] }),
  )

  await page.goto('/@bob')
  await expect(page.getByText(/^Blocked — they cannot follow you/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Mention', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Message', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'New post', exact: true })).toBeVisible()
})

// As on X, the header and the avatar are changed in the edit dialog, not on
// the profile itself, and nothing is sent until Save.
test('the header and avatar are changed in the edit profile dialog', async ({ page }) => {
  const me = {
    ...account,
    id: '1',
    username: 'alice',
    acct: 'alice',
    display_name: 'Alice',
    avatar: '/avatars/original/missing.png',
    avatar_static: '/avatars/original/missing.png',
    header: '/header.svg',
    header_static: '/header.svg',
    source: { note: '', fields: [], privacy: 'public', sensitive: false, language: null },
  }
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: me }))
  await page.route('**/api/v1/accounts/verify_credentials**', (route) => route.fulfill({ json: me }))
  await page.route('**/api/v1/accounts/relationships**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/1/statuses**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/featured_tags**', (route) => route.fulfill({ json: [] }))
  await page.route('**/header.svg', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1500" height="500"><rect width="1500" height="500" fill="#141c3a"/></svg>',
    }),
  )
  const sent: string[] = []
  await page.route('**/api/v1/profile/header', (route) => {
    sent.push(`${route.request().method()} header`)
    return route.fulfill({ json: { ...me, header: '/missing.png', header_static: '/missing.png' } })
  })
  await page.route('**/api/v1/accounts/update_credentials', (route) => {
    const body = route.request().postDataBuffer()?.toString('latin1') ?? ''
    sent.push(body.includes('name="avatar"') ? 'PATCH avatar' : 'PATCH profile')
    return route.fulfill({
      json: { ...me, header: '/missing.png', header_static: '/missing.png', avatar: '/new-avatar.gif', avatar_static: '/new-avatar.gif' },
    })
  })

  await page.goto('/@alice')
  await expect(page.locator('.page-frame img[src$="/header.svg"]')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Upload header image' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Upload avatar image' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Edit profile' }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit profile' })
  await expect(dialog.getByRole('button', { name: 'Change header image' })).toBeVisible()
  // The default avatar has nothing to remove, so its button uploads one.
  await expect(dialog.getByRole('button', { name: 'Upload avatar image' })).toBeVisible()
  if (process.env.SHOT_DIR) {
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${process.env.SHOT_DIR}/edit-profile.png` })
  }

  await dialog.getByRole('button', { name: 'Change header image' }).click()
  await expect(page.getByRole('menuitem', { name: 'Upload header image' })).toBeVisible()
  await page.getByRole('menuitem', { name: 'Remove header image' }).click()
  await expect(dialog.locator('img[src$="/header.svg"]')).toHaveCount(0)
  // A GIF skips the crop, which would lose its frames.
  await dialog.locator('input[type="file"]').first().setInputFiles({
    name: 'avatar.gif',
    mimeType: 'image/gif',
    buffer: Buffer.from('R0lGODlhAQABAAAAACw=', 'base64'),
  })
  await expect(dialog.getByRole('button', { name: 'Change avatar image' })).toBeVisible()
  expect(sent).toEqual([])

  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  expect(sent).toEqual(['PATCH avatar', 'DELETE header', 'PATCH profile'])
  await expect(page.locator('.page-frame img[src$="/header.svg"]')).toHaveCount(0)
})

// What is sent replaces every field, so a list from before the provider added
// its link would take the link away.
test('editing a profile keeps a field added since the page loaded', async ({ page }) => {
  const link = { name: 'Home', value: 'https://alice.example', verified_at: null }
  const me = {
    ...account,
    id: '1',
    username: 'alice',
    acct: 'alice',
    display_name: 'Alice',
    source: { note: '', fields: [] as (typeof link)[], privacy: 'public', sensitive: false, language: null },
  }
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: me }))
  await page.route('**/api/v1/accounts/verify_credentials**', (route) => route.fulfill({ json: me }))
  await page.route('**/api/v1/accounts/relationships**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/1/statuses**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/featured_tags**', (route) => route.fulfill({ json: [] }))
  const sent: string[] = []
  await page.route('**/api/v1/accounts/update_credentials', (route) => {
    sent.push(route.request().postDataBuffer()?.toString('utf8') ?? '')
    return route.fulfill({ json: me })
  })

  await page.goto('/@alice')
  const edit = page.getByRole('button', { name: 'Edit profile' })
  await expect(edit).toBeVisible()
  await page.waitForLoadState('networkidle')
  me.source.fields = [link]

  const dialog = page.getByRole('dialog', { name: 'Edit profile' })
  await edit.click()
  const value = dialog.getByPlaceholder('Content')
  await expect(value).toHaveValue(link.value)
  await dialog.getByPlaceholder('Your name').fill('Alice B')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain('Alice B')
  expect(sent[0]).not.toContain('fields_attributes')

  // One the member changes is sent.
  await edit.click()
  await value.fill('https://alicia.example')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  expect(sent).toHaveLength(2)
  expect(sent[1]).toContain('fields_attributes')
  expect(sent[1]).toContain('alicia.example')
})

// Beside four buttons on a phone, the name and handle used to get a column a
// few letters wide, and a remote handle broke mid-word over two or three
// lines; wrapped under the name, the buttons took a row of their own. They
// now share the avatar's row at every width, centred on the avatar, and the
// handle has the whole width under it.
for (const width of [390, 1280]) {
  test(`the buttons stay clear of a remote handle at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.addInitScript(() => {
      localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
      localStorage.setItem('eunha:active-account', '1')
    })
    const remote = {
      ...account,
      id: '4',
      acct: 'tirr@mitir.social',
      username: 'tirr',
      display_name: 'Tirr',
      url: 'https://mitir.social/@tirr',
      uri: 'https://mitir.social/users/tirr',
    }
    await page.route('**/api/v1/accounts/lookup**', (route) =>
      route.fulfill({ json: remote }),
    )
    await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
      route.fulfill({ json: { ...account, id: '1', username: 'alice', acct: 'alice' } }),
    )
    await page.route('**/api/v1/accounts/relationships**', (route) =>
      route.fulfill({ json: [{ ...relationship(false), id: '4' }] }),
    )
    await page.route('**/api/v1/accounts/4/statuses**', (route) =>
      route.fulfill({ json: [] }),
    )

    await page.goto('/@tirr@mitir.social')
    const following = page.getByRole('button', { name: 'Following' })
    await expect(following).toBeVisible()
    const handle = page.getByText('@tirr@mitir.social', { exact: true })
    const handleBox = (await handle.boundingBox())!
    const buttonBox = (await following.boundingBox())!

    expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(width)
    // Above the name, not over it.
    expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(handleBox.y)
  })
}

test('a long profile field wraps, and is read in full', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const words = 'Birds, bicycles, bread and the slow web, '.repeat(6).trim()
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({
      json: {
        ...account,
        fields: [
          { name: 'What I mostly post about here', value: words, verified_at: null },
          { name: 'n'.repeat(80), value: 'v'.repeat(200), verified_at: '2026-08-12T00:00:00.000Z' },
          { name: 'Site', value: '<a href="https://example.com">example.com</a>', verified_at: '2026-08-12T00:00:00.000Z' },
        ],
      },
    }),
  )
  await page.route('**/api/v1/accounts/2/statuses**', (route) => route.fulfill({ json: [] }))

  await page.goto('/@bob')
  await expect(page.locator('dd').first()).toHaveText(words)
  const cut = await page.locator('dl').evaluate((dl) =>
    [dl, ...dl.querySelectorAll('dt, dd, dd > span')].filter((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).display !== 'inline').length,
  )
  expect(cut).toBe(0)
})

test('tapping the profile picture shows it full size', async ({ page }) => {
  await page.route('**/media/bob*.svg', (route) => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#287da8" /></svg>',
  }))
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: { ...account, avatar: '/media/bob.svg', avatar_static: '/media/bob-still.svg' } }),
  )
  await page.route('**/api/v1/accounts/2/**', (route) => route.fulfill({ json: [] }))

  await page.goto('/@bob')
  const picture = page.getByRole('button', { name: 'View profile picture' })
  await picture.click()
  const viewer = page.getByRole('dialog')
  // The animated file, not the still one the header may be showing.
  await expect(viewer.getByRole('img', { name: /^Profile picture of @bob/ })).toHaveAttribute('src', '/media/bob.svg')
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(picture).toBeFocused()
  await expect(page).toHaveURL(/\/@bob$/)
})

test('tapping the header image shows it full size', async ({ page }) => {
  await page.route('**/media/bob*.svg', (route) => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1500" height="500"><rect width="1500" height="500" fill="#4b915e" /></svg>',
  }))
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: { ...account, header: '/media/bob.svg', header_static: '/media/bob-still.svg' } }),
  )
  await page.route('**/api/v1/accounts/2/**', (route) => route.fulfill({ json: [] }))

  await page.goto('/@bob')
  const header = page.getByRole('button', { name: 'View header image' })
  await header.click()
  const viewer = page.getByRole('dialog')
  await expect(viewer.getByRole('img', { name: /^Header image of @bob/ })).toHaveAttribute('src', '/media/bob.svg')
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(header).toBeFocused()
})

test('the default profile picture and header do not open', async ({ page }) => {
  await page.route('**/api/v1/accounts/lookup**', (route) =>
    route.fulfill({ json: { ...account, avatar: '/avatars/original/missing.png', avatar_static: '/avatars/original/missing.png', header: '/headers/original/missing.png', header_static: '/headers/original/missing.png' } }),
  )
  await page.route('**/api/v1/accounts/2/**', (route) => route.fulfill({ json: [] }))

  await page.goto('/@bob')
  await expect(page.getByRole('heading', { name: 'Bob' }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'View profile picture' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'View header image' })).toHaveCount(0)
})

// Who the reader follows that follows the person, under the counts.
for (const count of [0, 1, 2, 4]) test(`a profile says which ${count} of those you follow follow them`, async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  const known = ['Carol', 'Dave', 'Erin', 'Frank'].slice(0, count).map((name, i) => ({
    ...account, id: `${10 + i}`, username: name.toLowerCase(), acct: name.toLowerCase(), display_name: name,
  }))
  await page.route('**/api/v1/accounts/2/**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: account }))
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: { ...account, id: '1', username: 'alice', acct: 'alice' } }))
  await page.route('**/api/v1/accounts/relationships**', (route) =>
    route.fulfill({ json: [relationship(false)] }))
  const asked = page.waitForRequest('**/api/v1/accounts/familiar_followers**')
  await page.route('**/api/v1/accounts/familiar_followers**', (route) =>
    route.fulfill({ json: [{ id: '2', accounts: known }] }))
  await page.goto('/@bob')
  expect(new URL((await asked).url()).searchParams.getAll('id[]')).toEqual(['2'])

  if (count === 0) {
    await expect(page.getByRole('button', { name: 'Following', exact: true })).toBeVisible()
    await expect(page.getByText('Followed by')).toHaveCount(0)
    return
  }
  await expect(page.getByText('Followed by')).toHaveText(
    { 1: 'Followed by Carol', 2: 'Followed by Carol and Dave', 4: 'Followed by Carol, Dave, and 2 others you know' }[count]!,
  )
  await expect(page.getByRole('link', { name: 'Carol', exact: true })).toHaveAttribute('href', '/@carol')

  // All of them are in a tab beside the followers.
  await page.getByRole('link', { name: count < 3 ? 'Followers you know' : '2 others you know' }).click()
  await expect(page).toHaveURL(/\/@bob\/followers_you_know$/)
  await expect(page.getByRole('link', { name: 'Followers you know' })).toHaveAttribute('aria-current', 'page')
  for (const { acct } of known) await expect(page.locator(`.page-frame a[href="/@${acct}"]`)).toBeVisible()
})

// It is the first tab, unless there is nobody in it.
for (const count of [0, 1]) test(`the tab of the followers you know is ${count ? 'first' : 'last, with nobody in it'}`, async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    localStorage.setItem('eunha:me-id', '1')
  })
  const carol = { ...account, id: '10', username: 'carol', acct: 'carol', display_name: 'Carol' }
  await page.route('**/api/v1/accounts/2/**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: account }))
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: { ...account, id: '1', username: 'alice', acct: 'alice' } }))
  await page.route('**/api/v1/accounts/relationships**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/familiar_followers**', (route) =>
    route.fulfill({ json: [{ id: '2', accounts: count ? [carol] : [] }] }))
  await page.goto('/@bob/followers')
  await expect(page.getByText('Nobody here yet.')).toBeVisible()
  const tabs = page.locator('.page-frame nav a[href^="/@bob/follow"]')
  await expect(tabs.first()).toBeVisible()
  await expect(tabs).toHaveText(count
    ? ['Followers you know', 'Followers', 'Following']
    : ['Followers', 'Following', 'Followers you know'])
})

test('going from tab to tab of an account’s follows, back still leads to where they were opened', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
    localStorage.setItem('eunha:me-id', '1')
  })
  const named = (id: string, name: string) => ({ ...account, id, username: name.toLowerCase(), acct: name.toLowerCase(), display_name: name })
  const [carol, dave, erin] = [named('10', 'Carol'), named('11', 'Dave'), named('12', 'Erin')]
  await page.route('**/api/v1/accounts/2/**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/2/followers**', (route) => route.fulfill({ json: [carol, dave] }))
  await page.route('**/api/v1/accounts/2/following**', (route) => route.fulfill({ json: [erin] }))
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: account }))
  await page.route('**/api/v1/accounts/verify_credentials**', (route) =>
    route.fulfill({ json: { ...account, id: '1', username: 'alice', acct: 'alice' } }))
  await page.route('**/api/v1/accounts/relationships**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/familiar_followers**', (route) =>
    route.fulfill({ json: [{ id: '2', accounts: [carol] }] }))
  await page.goto('/@bob')
  await page.locator('.page-frame a[href="/@bob/followers"]').click()
  const tabs = page.getByRole('navigation', { name: '@bob' })
  // The page's own list, apart from those beside it.
  const row = (acct: string) => page.locator(`.page-frame a[href="/@${acct}"]:not([inert] *)`).first()
  await expect(row('dave')).toBeVisible()
  for (const [name, path, acct] of [
    ['Following', 'following', 'erin'], ['Followers you know', 'followers_you_know', 'carol'], ['Followers', 'followers', 'dave'],
  ]) {
    await tabs.getByRole('link', { name, exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/@bob/${path}$`))
    await expect(tabs.getByRole('link', { name, exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(row(acct)).toBeVisible()
  }
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page).toHaveURL(/\/@bob$/)
})

test('only a member has followers they know, and not of their own', async ({ page }) => {
  await page.route('**/api/v1/accounts/2/**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/lookup**', (route) => route.fulfill({ json: account }))
  await page.route('**/api/v1/accounts/verify_credentials**', (route) => route.fulfill({ json: account }))
  const tab = page.getByRole('link', { name: 'Followers you know' })
  await page.goto('/@bob/followers_you_know')
  await expect(page).toHaveURL(/\/@bob\/followers$/)
  await expect(page.getByText('Nobody here yet.')).toBeVisible()
  await expect(tab).toHaveCount(0)

  await page.evaluate(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '2', acct: 'bob' } }]))
    localStorage.setItem('eunha:active-account', '2')
  })
  await page.goto('/@bob/followers_you_know')
  await expect(page).toHaveURL(/\/@bob\/followers$/)
  await expect(page.getByText('Nobody here yet.')).toBeVisible()
  await expect(tab).toHaveCount(0)
})
