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
