import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { matchRoutes } from 'react-router-dom'
import { openPage, PAGES, PASSED, watchLoadingBar } from './every-page.ts'

// What holds of every page on a phone: a finger moves it one way at a time.
// A page that reaches past the side of the screen can be dragged there, and
// one that a swipe moves could scroll under the same finger. And the bar of a
// page that loads is never over the current tab's.

test('has every page the app does', () => {
  const app = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8')
  const routes = [...app.matchAll(/path: '([^']+)',\s*element: <(\w+)/g)]
    .filter(([, path, element]) => element !== 'Navigate' && !PASSED.includes(path))
    .map(([, path]) => ({ path }))
  expect(routes.length).toBeGreaterThan(100)
  const opened = PAGES.map((page) => matchRoutes(routes, page.split('?')[0])?.at(-1)?.route.path)
  // One missing here goes in `PAGES`, with the answers it asks the server for.
  expect(routes.map(({ path }) => path).filter((path) => !opened.includes(path))).toEqual([])
})

/** What reaches past the side of the screen, but for what is inside a row that
 *  scrolls or a box that cuts it off. */
const past = (page: Page) =>
  page.evaluate(() => {
    const width = document.documentElement.clientWidth
    if (document.documentElement.scrollWidth <= width) return []
    const found = [...document.querySelectorAll('body *')].filter((el) => {
      const box = el.getBoundingClientRect()
      if (box.width === 0 || box.right <= width + 0.5) return false
      for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
        if (getComputedStyle(up).overflowX !== 'visible') return false
      }
      return true
    })
    return [`${document.documentElement.scrollWidth} wide`, ...found.slice(-6).map((el) => `${el.tagName.toLowerCase()}.${el.getAttribute('class') ?? ''}: ${el.textContent?.slice(0, 30)}`)]
  })

/** Which ways what is under a finger going aslant from (x, y) goes. */
async function dragAslant(page: Page, dx: number, dy: number) {
  await page.evaluate(async () => {
    ;(document.activeElement as HTMLElement | null)?.blur()
    // A chat goes to its newest message whenever the page grows, as it just has,
    // until a finger is on it.
    for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame)
    window.scrollTo(0, 250)
  })
  const cdp = await page.context().newCDPSession(page)
  const x = dx > 0 ? 100 : 275
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', part: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx * part, y: 400 + dy * part }] })
  const where = () =>
    page.evaluate(() => {
      // What a swipe moves: the page, the feed on it, or the menu over it.
      const moving = [...document.querySelectorAll('.page-frame, .timeline-pager, [data-slot=sidebar][data-mobile=true]')]
      return { across: Math.max(...moving.map((el) => Math.abs(el.getBoundingClientRect().left))), down: scrollY }
    })
  await touch('touchStart', 0)
  const from = await where()
  for (let i = 1; i <= 16; i++) await touch('touchMove', i / 16)
  await page.waitForTimeout(100)
  const to = await where()
  for (let i = 16; i >= 1; i--) await touch('touchMove', i / 16)
  await page.waitForTimeout(100)
  await touch('touchEnd', 0)
  await cdp.detach()
  return {
    across: Math.abs(to.across - from.across) > 8,
    down: Math.abs(to.down - from.down) > 8,
  }
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 740 }, isMobile: true, hasTouch: true })

  for (const path of PAGES) {
    test(`${path} goes one way at a time`, async ({ page }) => {
      await openPage(page, path, { locale: 'ko', app: true })
      await expect(page.getByText('Unexpected Application Error!')).toHaveCount(0)
      expect(await past(page)).toEqual([])
      // Room to scroll, on the shortest page too.
      await page.addStyleTag({ content: '#root { padding-bottom: 1000px }' })
      for (const [dx, dy] of [[160, -135], [-160, -135]]) {
        const { across, down } = await dragAslant(page, dx, dy)
        expect(across && down).toBe(false)
        await page.waitForTimeout(400)
      }
    })

    test(`${path} fits in English`, async ({ page }) => {
      const tabsBarred = await watchLoadingBar(page)
      await openPage(page, path, { locale: 'en', app: false })
      await expect(page.getByText('Unexpected Application Error!')).toHaveCount(0)
      expect(await tabsBarred()).toEqual([])
      expect(await past(page)).toEqual([])
    })
  }
})
