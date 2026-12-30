import { expect, test } from '@playwright/test'

test('followed hashtags follow the server cursor and can be removed from the list', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([
      { token: 'test-token', account: { id: '1', acct: 'alice' } },
    ]))
    localStorage.setItem('eunha:active-account', '1')
  })
  const tag = (name: string) => ({
    name, url: `https://example.invalid/tags/${name}`, following: true, history: [],
  })
  await page.route('**/api/v1/followed_tags?*', (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('max_id') === '12345') {
      return route.fulfill({ json: [tag('한글')] })
    }
    url.searchParams.set('max_id', '12345')
    return route.fulfill({
      json: [tag('eunha')],
      headers: { Link: `<${url}>; rel="next"` },
    })
  })
  await page.route('**/api/v1/tags/eunha/unfollow', (route) =>
    route.fulfill({ json: { ...tag('eunha'), following: false } }),
  )

  await page.route('**/api/v1/accounts/verify_credentials**', (route) => route.fulfill({ json: {
    id: '1', acct: 'alice', username: 'alice', display_name: 'Alice', avatar: '',
    source: { privacy: 'public' },
  } }))

  await page.goto('/')
  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('menuitem', { name: 'Settings' }).click()
  await page.getByRole('list', { name: 'Feeds' }).getByRole('link', { name: /^Hashtags/ }).click()
  await expect(page).toHaveURL(/\/followed_tags$/)
  // The page's own list; the rail names the followed hashtags too.
  const list = page.getByRole('listitem')
  await expect(list.getByRole('link', { name: '#eunha' })).toHaveAttribute('href', '/tags/eunha')
  await page.getByRole('button', { name: 'Unfollow #eunha' }).click()
  await expect(list.getByRole('link', { name: '#eunha' })).toHaveCount(0)
  // The next page comes by itself, as the list does not fill the window, and
  // the last one says no end to it, all of it being seen.
  await expect(list.getByRole('link', { name: '#한글' })).toHaveAttribute('href', '/tags/%ED%95%9C%EA%B8%80')
  await expect(page.getByText('End', { exact: true })).toBeHidden()
})
