import { expect, type Locator } from '@playwright/test'

/**
 * Waits until the accounts in the phone's drawer have finished opening, and
 * gives them. A click made while they open can miss: Playwright scrolls the
 * part still clipped into view, and the panel, growing, takes that scroll back
 * between the press and the release.
 */
export async function openedAccounts(drawer: Locator): Promise<Locator> {
  const accounts = drawer.getByRole('group', { name: 'Account menu' })
  await expect(accounts).toBeVisible()
  await expect.poll(() => drawer.locator('.drawer-accounts').evaluate(
    (panel) => panel.getAnimations().length === 0 && panel.clientHeight >= panel.scrollHeight,
  )).toBe(true)
  return accounts
}
