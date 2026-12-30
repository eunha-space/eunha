import { expect, test, type Page, type Locator } from '@playwright/test'

const account = {
  id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', note: '',
  url: 'https://example.invalid/@alice', uri: 'https://example.invalid/users/alice',
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
}
const image = (id: string, description: string | null) => ({
  id, type: 'image', url: `/media/${id}.svg`, preview_url: `/media/preview-${id}.svg`,
  remote_url: null, description, blurhash: null, meta: {},
})
const attachments = [image('1', 'A blue portrait'), image('2', 'A green landscape')]
const post = {
  id: '10', account, content: '<p>Pictures from today</p>', created_at: '2026-01-01T00:00:00Z',
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: 'https://example.invalid/users/alice/statuses/10', url: 'https://example.invalid/@alice/10',
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
  media_attachments: attachments, mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
}

async function setup(page: Page, changes: Partial<typeof post> = {}) {
  await page.route('**/api/v1/statuses/10', r => r.fulfill({ json: { ...post, ...changes } }))
  await page.route('**/api/v1/statuses/10/context', r => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.route('**/api/v2/instance', r => r.fulfill({ json: {
    title: 'Example', domain: 'example.invalid', version: '4.7.3', configuration: {},
    registrations: { enabled: false, approval_required: false },
  } }))
  await page.route('**/media/*.svg', r => {
    const portrait = r.request().url().includes('1.svg')
    return r.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="${portrait ? 900 : 1400}" height="${portrait ? 1400 : 900}"><rect width="100%" height="100%" fill="${portrait ? '#287da8' : '#4b915e'}" /></svg>` })
  })
  await page.goto('/@alice/10')
}

/** A finger across the picture, `halfway` while it is still down. */
async function swipe(picture: Locator, from: number, to: number, halfway?: () => Promise<void>) {
  const target = (await picture.elementHandle())!
  const send = (type: string, x: number) => target.evaluate((element, { type, x }) => {
    const touch = new Touch({ identifier: 1, target: element, clientX: x, clientY: 300 })
    element.dispatchEvent(new TouchEvent(type, {
      bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [touch], changedTouches: [touch],
    }))
  }, { type, x })
  await send('touchstart', from)
  for (let step = 1; step <= 4; step++) await send('touchmove', from + ((to - from) * step) / 4)
  await halfway?.()
  await send('touchend', to)
}

test('images open in-app with gallery navigation and return keyboard focus', async ({ page, context }) => {
  await setup(page)
  const trigger = page.getByRole('button', { name: 'View image: A blue portrait' })
  await trigger.click()
  const viewer = page.getByRole('dialog')
  await expect(viewer).toBeVisible()
  await expect(viewer.getByRole('img', { name: 'A blue portrait' })).toBeVisible()
  await expect(viewer.getByText('Image 1 of 2')).toBeVisible()
  await expect(viewer.getByRole('button', { name: 'Previous image' })).toBeDisabled()
  await viewer.getByRole('button', { name: 'Next image' }).click()
  await expect(viewer.getByRole('img', { name: 'A green landscape' })).toBeVisible()
  await expect(viewer.getByRole('button', { name: 'Next image' })).toBeDisabled()
  await page.keyboard.press('ArrowLeft')
  await expect(viewer.getByRole('img', { name: 'A blue portrait' })).toBeVisible()
  expect(context.pages()).toHaveLength(1)
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await page.getByRole('button', { name: 'View image: A green landscape' }).click()
  await expect(page.getByRole('dialog').getByText('Image 2 of 2')).toBeVisible()
  await page.getByRole('button', { name: 'Close image viewer' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('the viewer is all in the window beside a scrollbar', async ({ page }) => {
  await setup(page)
  await page.getByRole('button', { name: 'View image: A blue portrait' }).click()
  const viewer = page.getByRole('dialog')
  await expect(viewer).toBeVisible()
  await expect(viewer).toBeInViewport({ ratio: 1 })
})

test('clicking the picture keeps the viewer open and clicking around it closes it', async ({ page }) => {
  await setup(page)
  const trigger = page.getByRole('button', { name: 'View image: A green landscape' })
  await trigger.click()
  const viewer = page.getByRole('dialog')
  const picture = viewer.getByRole('img', { name: 'A green landscape' })
  await picture.click()
  await expect(viewer).toBeVisible()
  const bounds = (await picture.boundingBox())!
  const header = (await viewer.locator('header').boundingBox())!
  await page.mouse.click(bounds.x + bounds.width / 2, Math.max(header.y + header.height + 2, bounds.y - 4))
  await expect(viewer).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

for (const scheme of ['light', 'dark'] as const) {
  test(`the viewer follows the instance's look in the ${scheme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await setup(page)
    // As src/site/look.rs writes what an administrator chose.
    await page.addStyleTag({ content: `
      :root:not(.dark){--background:rgb(255, 240, 245)}
      :root.dark{--background:rgb(40, 10, 20)}
      :root{--font-sans:Georgia, serif}html{font-family:Georgia, serif}` })
    await page.getByRole('button', { name: 'View image: A blue portrait' }).click()
    const look = (element: Element) => {
      const style = getComputedStyle(element)
      return { background: style.backgroundColor, color: style.color, scheme: style.colorScheme, font: style.fontFamily, primary: style.getPropertyValue('--primary') }
    }
    const media = await page.getByRole('dialog').locator('[data-slot=viewer-media]').evaluate(look)
    expect(media).toEqual(await page.locator('body').evaluate(look))
    expect(media.background).toBe(scheme === 'light' ? 'rgb(255, 240, 245)' : 'rgb(40, 10, 20)')
    expect(media.scheme).toBe(scheme)
    expect(media.font).toBe('Georgia, serif')
  })
}

test('sensitive images must be revealed before the viewer opens', async ({ page }) => {
  await setup(page, { sensitive: true })
  await expect(page.getByRole('button', { name: 'View image: A blue portrait' })).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: /Sensitive content/ }).click()
  await page.getByRole('button', { name: 'View image: A blue portrait' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('single image handles a missing description and failed original', async ({ page }) => {
  await setup(page, { media_attachments: [image('1', null)] })
  await page.route('**/media/1.svg', r => r.fulfill({ status: 404 }))
  await page.getByRole('button', { name: 'View image attachment' }).click()
  const viewer = page.getByRole('dialog')
  await expect(viewer.getByRole('alert')).toContainText('Could not load this image')
  await expect(viewer).toHaveAccessibleName('Image')
  // Nothing under the picture: no caption, and no other pictures to go to.
  await expect(viewer.locator('footer')).toHaveCount(0)
  await expect(viewer.getByRole('button', { name: 'Next image' })).toHaveCount(0)
  await expect(viewer.getByRole('link', { name: 'Open original image in a new tab' })).toHaveAttribute('href', '/media/1.svg')
})

test('a picture with no description says nothing in its place', async ({ page }) => {
  await setup(page, { media_attachments: [image('1', null), image('2', 'A green landscape')] })
  await page.getByRole('button', { name: 'View image attachment' }).click()
  const viewer = page.getByRole('dialog')
  const caption = viewer.locator('[data-slot=dialog-description]')
  await expect(viewer.getByRole('img', { name: 'Image attachment' })).toBeVisible()
  await expect(caption).toHaveCount(0)
  await viewer.getByRole('button', { name: 'Next image' }).click()
  await expect(caption).toHaveText('A green landscape')
})

test('mobile viewer fits tall images, swipes between images and zooms in', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await setup(page)
  await page.getByRole('button', { name: 'View image: A blue portrait' }).click()
  const viewer = page.getByRole('dialog')
  const picture = viewer.getByRole('img', { name: 'A blue portrait' })
  await expect(picture).toBeVisible()
  const bounds = await picture.boundingBox()
  expect(bounds!.width).toBeLessThanOrEqual(390)
  expect(bounds!.height).toBeLessThan(844)
  await swipe(picture, 300, 80)
  await expect(viewer.getByRole('img', { name: 'A green landscape' })).toBeVisible()
  await viewer.getByRole('button', { name: 'Zoom in' }).click()
  await expect(viewer.getByRole('button', { name: 'Fit image to screen' })).toBeVisible()
  const zoomed = viewer.getByRole('img', { name: 'A green landscape' })
  await swipe(zoomed, 80, 300)
  await expect(zoomed).toBeVisible()
  await viewer.getByRole('button', { name: 'Fit image to screen' }).click()
  await expect(viewer.getByRole('button', { name: 'Zoom in' })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('image-viewer-mobile.png') })
})

test('the next picture comes in under the finger, and goes back if it is not let go far enough', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await setup(page)
  await page.getByRole('button', { name: 'View image: A blue portrait' }).click()
  const viewer = page.getByRole('dialog')
  const first = viewer.getByAltText('A blue portrait')
  const second = viewer.getByAltText('A green landscape')
  await expect(first).toHaveCSS('opacity', '1')
  await expect(second).not.toBeInViewport()

  // Both are seen while the finger is down.
  await swipe(first, 340, 120, async () => {
    await expect(first).toBeInViewport()
    await expect(second).toBeInViewport()
    await expect(viewer.getByText('Image 1 of 2')).toBeVisible()
  })
  await expect(viewer.getByText('Image 2 of 2')).toBeVisible()
  await expect(second).toBeInViewport({ ratio: 1 })
  await expect(first).not.toBeInViewport()

  // Nothing after the last one.
  await swipe(second, 340, 120)
  await expect(viewer.getByText('Image 2 of 2')).toBeVisible()
  await expect(second).toBeInViewport({ ratio: 1 })

  await swipe(second, 100, 140, () => page.waitForTimeout(200))
  await expect(viewer.getByText('Image 2 of 2')).toBeVisible()
  await expect(second).toBeInViewport({ ratio: 1 })
  await expect(first).not.toBeInViewport()
})

for (const [kind, width, height] of [
  ['small', 200, 120], ['large', 3000, 2000], ['very tall', 400, 6000], ['very wide', 6000, 400],
] as const) {
  test(`zooming in on a ${kind} picture keeps it in the middle`, async ({ page }) => {
    await setup(page)
    await page.route('**/media/1.svg', r => r.fulfill({
      contentType: 'image/svg+xml',
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#287da8" /></svg>`,
    }))
    await page.getByRole('button', { name: 'View image: A blue portrait' }).click()
    const viewer = page.getByRole('dialog')
    const picture = viewer.getByRole('img', { name: 'A blue portrait' })
    await expect(picture).toHaveCSS('opacity', '1')
    const size = () => picture.evaluate(element => element.getBoundingClientRect().width)
    // Whether it covers the middle of the screen, and each way either shows
    // whole or runs off both sides: never off one side alone.
    const middle = () => picture.evaluate(element => {
      const stage = element.parentElement!.parentElement!.getBoundingClientRect()
      const { left, right, top, bottom } = element.getBoundingClientRect()
      const x = (stage.left + stage.right) / 2
      const y = (stage.top + stage.bottom) / 2
      return {
        covered: left < x && right > x && top < y && bottom > y,
        across: left < stage.left === right > stage.right,
        down: top < stage.top === bottom > stage.bottom,
      }
    })
    const centred = { covered: true, across: true, down: true }
    const fitted = await size()

    await viewer.getByRole('button', { name: 'Zoom in' }).click()
    // Asked until it holds: the picture glides to its new size.
    await expect.poll(size).toBeGreaterThan(fitted)
    await expect.poll(middle).toEqual(centred)

    await viewer.getByRole('button', { name: 'Fit image to screen' }).click()
    await expect(viewer.getByRole('button', { name: 'Zoom in' })).toBeVisible()
    await expect(picture).toBeInViewport({ ratio: 1 })
    await expect.poll(middle).toEqual(centred)
  })
}

test('mixed media keeps inline players and the gallery includes only images', async ({ page }) => {
  await setup(page, { media_attachments: [attachments[0],
    { ...image('video', 'A video'), type: 'video', url: '/media/video.mp4' },
    attachments[1], { ...image('audio', 'Audio'), type: 'audio', url: '/media/audio.mp3' },
  ] })
  await expect(page.locator('video[controls]')).toHaveCount(1)
  await expect(page.locator('audio[controls]')).toHaveCount(1)
  await page.getByRole('button', { name: 'View image: A green landscape' }).click()
  await expect(page.getByRole('dialog').getByText('Image 2 of 2')).toBeVisible()
})

test('moderation image previews use the same in-app viewer', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '1', acct: 'alice' } }]))
    localStorage.setItem('eunha:active-account', '1')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', r => r.fulfill({ json: {
    ...account, source: { privacy: 'public' }, role: { id: '1', name: 'Staff', permissions: String(1 << 10) },
  } }))
  await page.route('**/api/v1/invites', r => r.fulfill({ json: [] }))
  await page.route('**/api/v1/notifications/unread_count**', r => r.fulfill({ json: { count: 0 } }))
  await page.route('**/api/eunha/v1/terms_of_service/interstitial', r => r.fulfill({ status: 204 }))
  await page.route('**/api/v1/admin/accounts/1/statuses/10', r => r.fulfill({ json: { ...post, edits: [] } }))
  await setup(page)
  await page.goto('/admin/accounts/1/statuses/10')
  await page.getByRole('button', { name: 'View image: A blue portrait' }).click()
  await expect(page.getByRole('dialog').getByRole('img', { name: 'A blue portrait' })).toBeVisible()
  await page.getByRole('button', { name: 'Next image' }).click()
  await expect(page.getByRole('dialog').getByRole('img', { name: 'A green landscape' })).toBeVisible()
})

// Beside the media, where the window has room for it, is the post.
const beside = (page: Page) => page.getByRole('dialog').getByRole('complementary', { name: 'Post' })
const answer = {
  ...post, id: '11', content: '<p>Lovely light</p>', media_attachments: [], in_reply_to_id: '10',
  account: { ...account, id: '2', username: 'bob', acct: 'bob', display_name: 'Bob' },
}

async function setupMember(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '9', acct: 'carol' } }]))
    localStorage.setItem('eunha:active-account', '9')
  })
  await page.route('**/api/v1/accounts/verify_credentials**', r => r.fulfill({ json: {
    ...account, id: '9', username: 'carol', acct: 'carol', display_name: 'Carol', source: { privacy: 'public' },
  } }))
  await page.route('**/api/v1/statuses/10/favourite', r => r.fulfill({ json: { ...post, favourited: true, favourites_count: 1 } }))
  await setup(page)
  await page.route('**/api/v1/statuses/10/context', r => r.fulfill({ json: { ancestors: [], descendants: [answer] } }))
}

test('the post is beside its picture, with its replies and without the pictures again', async ({ page }) => {
  await setupMember(page)
  await page.getByRole('button', { name: 'View image: A blue portrait' }).click()
  await expect(beside(page).getByText('Pictures from today')).toBeVisible()
  await expect(beside(page).getByText('Lovely light')).toBeVisible()
  await expect(beside(page).getByRole('button', { name: /^View image/ })).toHaveCount(0)

  // The arrow keys are the text's while a reply is written.
  await beside(page).getByRole('button', { name: 'Reply', exact: true }).first().click()
  await page.keyboard.type('hello')
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('dialog').getByText('Image 1 of 2')).toBeVisible()
})

// A tablet's keyboard goes: for a moment the screen is taller than the viewer.
test('nothing of the page is seen under the viewer as the keyboard goes', async ({ page }) => {
  await setupMember(page)
  await page.getByRole('button', { name: 'View image: A blue portrait' }).click()
  await expect(beside(page)).toBeVisible()
  const viewer = page.getByRole('dialog')
  await viewer.evaluate((el) => {
    el.style.cssText += 'top: 0; translate: -50% 0; height: 50%'
  })
  await expect.poll(() => viewer.evaluate((el) =>
    [0.6, 0.8, 0.99].map((part) => document.elementFromPoint(innerWidth / 2, innerHeight * part) === el),
  )).toEqual([true, true, true])
})

test('what is done to the post beside its picture shows on the page under it', async ({ page }) => {
  await setupMember(page)
  await page.getByRole('button', { name: 'View image: A blue portrait' }).click()
  await beside(page).getByRole('button', { name: 'Like', exact: true }).first().click()
  await expect(beside(page).getByRole('link', { name: '1 like' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('link', { name: '1 like' })).toBeVisible()
})

test('answering a reply beside the picture closes the viewer and opens the composer', async ({ page }) => {
  await setupMember(page)
  await page.getByRole('button', { name: 'View image: A blue portrait' }).click()
  await beside(page).locator('[data-post]').filter({ hasText: 'Lovely light' }).getByRole('button', { name: 'Reply', exact: true }).click()
  await expect(page.locator('.compose-panel').getByText('Replying to @bob')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a visitor’s press on the post asks for their server over the viewer', async ({ page }) => {
  await setup(page)
  await page.getByRole('button', { name: 'View image: A blue portrait' }).click()
  await beside(page).getByRole('button', { name: 'Like', exact: true }).click()
  const asked = page.getByTestId('interaction-dialog')
  await expect(asked).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(asked).toHaveCount(0)
  await expect(page.getByRole('dialog').getByRole('img', { name: 'A blue portrait' })).toBeVisible()
})

test('a link beside the picture opens its page, and going back skips the viewer', async ({ page }) => {
  await setup(page)
  await page.route('**/api/v1/accounts/lookup**', r => r.fulfill({ json: account }))
  await page.getByRole('button', { name: 'View image: A blue portrait' }).click()
  await beside(page).getByRole('link', { name: 'Alice', exact: true }).click()
  await expect(page).toHaveURL(/\/@alice$/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.goBack()
  await expect(page).toHaveURL(/\/@alice\/10$/)
  await expect(page.getByText('Pictures from today')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a narrow window keeps the whole of it for the picture', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await setup(page)
  await page.getByRole('button', { name: 'View image: A blue portrait' }).click()
  await expect(page.getByRole('dialog').getByRole('img', { name: 'A blue portrait' })).toBeVisible()
  await expect(beside(page)).toHaveCount(0)
})
