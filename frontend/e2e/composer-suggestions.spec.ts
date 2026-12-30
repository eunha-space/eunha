import { expect, test, type Locator, type Page } from '@playwright/test'

const account = (id: string, acct: string, name: string) => ({
  id, username: acct, acct, display_name: name, note: '',
  url: `https://example.invalid/@${acct}`, uri: `https://example.invalid/users/${acct}`,
  avatar: '', avatar_static: '', header: '', header_static: '',
  followers_count: 0, following_count: 0, statuses_count: 0,
  created_at: '2026-01-01T00:00:00.000Z', last_status_at: null,
  emojis: [], fields: [], locked: false, bot: false, group: false,
})

const people = ['Sage', 'Sahra', 'Sam', 'Sana', 'Sasha', 'Saul'].map((name, i) =>
  account(String(i + 3), name.toLowerCase(), name),
)

async function compose(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', (r) =>
    r.fulfill({ json: { ...account('1', 'alice', 'Alice'), source: { privacy: 'public' } } }),
  )
  await page.route('**/api/v1/notifications/unread_count**', (r) => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/v1/timelines/**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/accounts/search**', (r) => r.fulfill({ json: people }))
  await page.goto('/')
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  return page.getByPlaceholder('What would you like to say?')
}

// Seen where it is drawn: nothing cuts it off or lies over it.
const onTop = (el: Locator) =>
  el.evaluate((node) => {
    const box = node.getBoundingClientRect()
    return [box.top + 3, box.bottom - 3].every((y) => {
      const hit = document.elementFromPoint(box.left + box.width / 2, y)
      return !!hit && node.contains(hit)
    })
  })

for (const [name, size] of [
  ['a phone', { width: 375, height: 667 }],
  // About what an open keyboard leaves of it.
  ['a phone with little room', { width: 375, height: 380 }],
  ['a desktop', { width: 1280, height: 800 }],
] as const) {
  for (const [what, before] of [['a short post', ''], ['a full line', 'I was talking about this the other day with '], ['a long post', 'line\n'.repeat(30)]] as const) {
    test(`on ${name}, the people suggested in ${what} are seen whole`, async ({ page }, info) => {
      await page.setViewportSize(size)
      const field = await compose(page)
      await field.fill(before)
      await field.press('ControlOrMeta+End')
      await field.pressSequentially('@sa')
      const list = page.getByRole('listbox')
      await expect(list).toBeVisible()
      // The window has finished opening.
      await expect.poll(() => onTop(list)).toBe(true)
      await expect(list).toBeInViewport({ ratio: 1 })
      await expect.poll(() => onTop(list.getByRole('option').first())).toBe(true)
      // The list, once open, does not cover the line being typed, the last one.
      await expect.poll(() => field.evaluate((el) => {
        const list = document.querySelector('[role="listbox"]')!.getBoundingClientRect()
        const field = el.getBoundingClientRect()
        // One line alone is at the top of the field, else at its foot.
        const middle = el.value.includes('\n') ? field.bottom - 20 : field.top + 20
        return middle < list.top || middle > list.bottom
      })).toBe(true)
      await page.screenshot({ path: info.outputPath('suggestions.png') })

      // The last is reached by the keys, and chosen.
      for (let i = 1; i < people.length; i++) await field.press('ArrowDown')
      await expect.poll(() => onTop(list.getByRole('option').last())).toBe(true)
      await list.getByRole('option').last().click()
      await expect(field).toHaveValue(`${before}@saul `)
      await expect(field).toBeFocused()
      await expect(list).toBeHidden()
    })
  }
}

test('on a phone with little room, the emoji picker fits on the screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 380 })
  await compose(page)
  await page.getByRole('button', { name: /emoji/i }).click()
  await expect(page.locator('[data-slot="popover-content"]')).toBeInViewport({ ratio: 1 })
})

// What the list is in as it slides, slowed down enough to be looked at. While
// it is on its way out it is `inert`: no finger or screen reader finds it.
const SLIDING = '.suggestions, .suggestions-popup'
const slowly = (page: Page) =>
  page.addStyleTag({
    content: `.suggestions, .suggestions * { transition-duration: 1.5s !important }
      .suggestions-popup { animation-duration: 1.5s !important }`,
  })
const moving = (page: Page) =>
  page.locator(SLIDING).evaluateAll((all) =>
    all.flatMap((el) => el.getAnimations({ subtree: true })).map((a) =>
      a instanceof CSSAnimation ? a.animationName : a instanceof CSSTransition ? a.transitionProperty : 'other'),
  )

for (const [name, size] of [
  ['a phone', { width: 375, height: 380 }],
  ['a desktop', { width: 1280, height: 800 }],
] as const) {
  test(`on ${name}, the suggestions slide in and out, out of the way of writing`, async ({ page }) => {
    await page.setViewportSize(size)
    const field = await compose(page)
    await slowly(page)
    await field.pressSequentially('Hi @sa')
    await expect.poll(() => moving(page)).not.toEqual([])
    await expect.poll(() => moving(page)).toEqual([])

    // Other people for another letter are simply there.
    const searched = page.waitForResponse((r) => r.url().includes('/accounts/search'))
    await field.pressSequentially('m')
    await searched
    await expect(page.getByRole('option')).toHaveCount(people.length)
    expect(await moving(page)).toEqual([])

    // The name is in the text at once, however long the list takes to go.
    await field.press('Enter')
    await expect(field).toHaveValue('Hi @sage ')
    await expect(page.locator(SLIDING)).toHaveAttribute('inert')
    expect(await moving(page)).not.toEqual([])
    await field.pressSequentially('and')
    await expect(field).toHaveValue('Hi @sage and')
    await expect(page.locator(SLIDING)).toHaveCount(0)
  })

  test(`on ${name}, suggestions opened again as they go are there to choose`, async ({ page }) => {
    await page.setViewportSize(size)
    const field = await compose(page)
    await slowly(page)
    await field.pressSequentially('@sa')
    await expect.poll(() => moving(page)).not.toEqual([])
    await field.press('Escape')
    await expect(page.locator(SLIDING)).toHaveAttribute('inert')
    await field.pressSequentially('u')
    await expect(page.locator(SLIDING)).not.toHaveAttribute('inert')
    await expect.poll(() => moving(page)).toEqual([])
    await page.getByRole('option').last().click()
    await expect(field).toHaveValue('@saul ')
  })

  test(`on ${name}, with reduced motion the suggestions do not slide`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize(size)
    const field = await compose(page)
    await field.pressSequentially('@sa')
    await expect(page.getByRole('listbox')).toBeVisible()
    expect(await moving(page)).toEqual([])
    await field.press('Escape')
    await expect(page.locator(SLIDING)).toHaveCount(0)
    await expect(field).toHaveValue('@sa')
  })
}
