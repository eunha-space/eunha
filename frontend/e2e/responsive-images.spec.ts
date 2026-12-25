import { expect, test, type Page } from '@playwright/test'

const account = {
  id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', note: '',
  url: 'https://example.invalid/@alice', uri: 'https://example.invalid/users/alice',
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
}
const geometry = (width: number, height: number) => ({
  width, height, size: `${width}x${height}`, aspect: width / height,
})
const image = {
  id: '1', type: 'image', url: '/media/original.svg', preview_url: '/media/small.svg',
  remote_url: null, description: 'A wide landscape', blurhash: null,
  meta: { original: geometry(1600, 900), small: geometry(640, 360) },
}
const video = {
  id: '2', type: 'video', url: '/media/clip.mp4', preview_url: '/media/frame.svg',
  remote_url: null, description: 'A clip', blurhash: null,
  meta: { original: { ...geometry(1280, 720), duration: 3 }, small: geometry(640, 360) },
}
const post = (media: object[]) => ({
  id: '10', account, content: '<p>Pictures</p>', created_at: '2026-01-01T00:00:00Z',
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: 'https://example.invalid/users/alice/statuses/10', url: 'https://example.invalid/@alice/10',
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
  media_attachments: media, mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
})

async function setup(page: Page, media: object[]) {
  await page.route('**/api/v1/statuses/10', r => r.fulfill({ json: post(media) }))
  await page.route('**/api/v1/statuses/10/context', r => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.route('**/api/v2/instance', r => r.fulfill({ json: {
    title: 'Example', domain: 'example.invalid', version: '4.7.3', configuration: {},
    registrations: { enabled: false, approval_required: false },
  } }))
  await page.route('**/media/*.svg', r => {
    const small = !r.request().url().includes('original')
    const [width, height] = small ? [640, 360] : [1600, 900]
    return r.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#4b915e" /></svg>` })
  })
  await page.goto('/@alice/10')
}

test.describe('on a 2× screen', () => {
  test.use({ deviceScaleFactor: 2 })

  test('an image offers its original and loads it', async ({ page }) => {
    await setup(page, [image])
    const picture = page.getByRole('button', { name: 'View image: A wide landscape' }).getByRole('img')
    await expect(picture).toHaveAttribute('srcset', '/media/original.svg 1600w, /media/small.svg 640w')
    const box = (await picture.boundingBox())!
    // A single image's box has the image's own shape, so it is drawn as wide
    // as the box.
    expect(box.width / box.height).toBeCloseTo(16 / 9, 1)
    const sizes = Number.parseInt((await picture.getAttribute('sizes'))!)
    expect(Math.abs(sizes - box.width)).toBeLessThanOrEqual(2)
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.currentSrc))
      .toMatch(/\/media\/original\.svg$/)
  })

  test('a tall image is shown to 3:4, and cropped past that', async ({ page }) => {
    await setup(page, [{ ...image, meta: { original: { width: 900, height: 1600, size: '900x1600', aspect: 900 / 1600 }, small: { width: 360, height: 640, size: '360x640', aspect: 360 / 640 } } }])
    const picture = page.getByRole('button', { name: 'View image: A wide landscape' }).getByRole('img')
    await expect(picture).toBeVisible()
    const box = (await picture.boundingBox())!
    expect(box.width / box.height).toBeCloseTo(3 / 4, 1)
  })

  test('a video poster is not given the video as a source', async ({ page }) => {
    await setup(page, [image, video])
    await expect(page.locator('img[srcset*="clip.mp4"]')).toHaveCount(0)
    await expect(page.locator('video[poster="/media/frame.svg"]')).toHaveCount(1)
  })
})

test.describe('on a 1× screen', () => {
  test.use({ deviceScaleFactor: 1, viewport: { width: 500, height: 900 } })

  test('a narrow image keeps its small style', async ({ page }) => {
    await setup(page, [image])
    const picture = page.getByRole('button', { name: 'View image: A wide landscape' }).getByRole('img')
    await expect(picture).toHaveAttribute('srcset', /640w/)
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.currentSrc))
      .toMatch(/\/media\/small\.svg$/)
  })
})
