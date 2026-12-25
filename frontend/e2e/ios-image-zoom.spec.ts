import { expect, test, type Locator, type Page } from '@playwright/test'

// Two fingers on a picture in the viewer (`usePictureGestures`), in the phone's own
// engine as well as Chromium.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const account = {
  id: '1', username: 'alice', acct: 'alice', display_name: 'Alice', note: '',
  url: 'https://example.invalid/@alice', uri: 'https://example.invalid/users/alice',
  avatar: '', avatar_static: '', header: '', header_static: '', emojis: [], fields: [],
  followers_count: 0, following_count: 0, statuses_count: 1,
  created_at: '2026-01-01T00:00:00Z', locked: false, bot: false, group: false,
}
const image = (id: string, description: string) => ({
  id, type: 'image', url: `/media/${id}.svg`, preview_url: `/media/preview-${id}.svg`,
  remote_url: null, description, blurhash: null, meta: {},
})
const post = {
  id: '10', account, content: '<p>Pictures from today</p>', created_at: '2026-01-01T00:00:00Z',
  sensitive: false, spoiler_text: '', visibility: 'public', language: 'en',
  uri: 'https://example.invalid/users/alice/statuses/10', url: 'https://example.invalid/@alice/10',
  replies_count: 0, reblogs_count: 0, favourites_count: 0, edited_at: null,
  media_attachments: [image('1', 'A blue landscape'), image('2', 'A green landscape')],
  mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null,
}

async function open(page: Page) {
  await page.route('**/api/v1/statuses/10', r => r.fulfill({ json: post }))
  await page.route('**/api/v1/statuses/10/context', r => r.fulfill({ json: { ancestors: [], descendants: [] } }))
  await page.route('**/api/v2/instance', r => r.fulfill({ json: {
    title: 'Example', domain: 'example.invalid', version: '4.7.3', configuration: {},
    registrations: { enabled: false, approval_required: false },
  } }))
  await page.route('**/media/*.svg', r => r.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="900"><rect width="100%" height="100%" fill="#287da8" /></svg>',
  }))
  await page.goto('/@alice/10')
  await page.getByRole('button', { name: 'View image: A blue landscape' }).click()
  const picture = page.getByRole('dialog').getByRole('img', { name: 'A blue landscape' })
  await expect(picture).toBeVisible()
  await expect(picture).toHaveCSS('opacity', '1')
  return picture
}

type Fingers = [x: number, y: number][]

// Each step is where the fingers are; one fewer than the step before is a
// finger lifted. Plain events, since not every engine makes a `TouchEvent`.
async function touch(picture: Locator, steps: Fingers[]) {
  await picture.evaluate((element, steps) => {
    const list = (fingers: Fingers) => fingers.map(([clientX, clientY], identifier) => ({ identifier, target: element, clientX, clientY }))
    const send = (type: string, touches: Fingers, changed: Fingers) => element.dispatchEvent(Object.assign(
      new Event(type, { bubbles: true, cancelable: true }),
      { touches: list(touches), targetTouches: list(touches), changedTouches: list(changed) },
    ))
    let last: Fingers = []
    for (const step of steps) {
      if (step.length > last.length) for (let n = last.length + 1; n <= step.length; n++) send('touchstart', step.slice(0, n), [step[n - 1]])
      else if (step.length < last.length) send('touchend', step, last.slice(step.length))
      else send('touchmove', step, step)
      last = step
    }
    while (last.length) {
      const up = last[last.length - 1]
      last = last.slice(0, -1)
      send('touchend', last, [up])
    }
  }, steps)
}

const out: Fingers[] = [[[175, 400], [215, 400]], [[145, 400], [245, 400]], [[135, 400], [255, 400]]]
const back: Fingers[] = [[[45, 400], [345, 400]], [[120, 400], [270, 400]], [[175, 400], [215, 400]]]

test('two fingers zoom the picture, which then scrolls, and pinching it back fits it again', async ({ page }) => {
  const picture = await open(page)
  const viewer = page.getByRole('dialog')
  const wider = () => picture.evaluate(element => element.getBoundingClientRect().width > innerWidth)
  expect(await wider()).toBe(false)

  await touch(picture, out)
  await expect(viewer.getByRole('button', { name: 'Fit image to screen' })).toBeVisible()
  await expect.poll(wider).toBe(true)
  // Every part of it can be brought into view: it scrolls from one side to
  // the other, and is not cut off at either.
  const sides = () => picture.evaluate(element => {
    const { left, right } = element.getBoundingClientRect()
    return { left: left >= 0, right: right <= innerWidth }
  })
  const scroll = (to: number) => picture.evaluate((element, to) => {
    let scroller = element.parentElement
    while (scroller && getComputedStyle(scroller).overflowX !== 'auto') scroller = scroller.parentElement
    scroller!.scrollLeft = to
  }, to)
  // Asked until it holds: the picture may still be gliding to where the pinch
  // left it, which moves its sides.
  await expect.poll(sides).toEqual({ left: false, right: false })
  await scroll(0)
  await expect.poll(sides).toEqual({ left: true, right: false })
  await scroll(10_000)
  await expect.poll(sides).toEqual({ left: false, right: true })

  // One finger moves the picture now, rather than going to the next one.
  await touch(picture, [[[300, 400]], [[80, 400]]])
  await expect(viewer.getByText('Image 1 of 2')).toBeVisible()

  await touch(picture, back)
  await expect(viewer.getByRole('button', { name: 'View image at original size' })).toBeVisible()
  await expect.poll(wider).toBe(false)
  await expect(picture).toBeInViewport({ ratio: 1 })
  await touch(picture, [[[300, 400]], [[80, 400]]])
  await expect(viewer.getByText('Image 2 of 2')).toBeVisible()
})

test('a pinch neither changes the picture nor closes the viewer as its fingers lift one by one', async ({ page }) => {
  const picture = await open(page)
  const viewer = page.getByRole('dialog')
  await touch(picture, [...out, [[135, 400]], [[20, 400]]])
  await expect(viewer.getByText('Image 1 of 2')).toBeVisible()
  await expect(viewer.getByRole('button', { name: 'Fit image to screen' })).toBeVisible()
  // The next picture opens fitted, whatever this one was left at.
  await viewer.getByRole('button', { name: 'Next image' }).click()
  await expect(viewer.getByRole('img', { name: 'A green landscape' })).toBeInViewport({ ratio: 1 })
  await expect(viewer.getByRole('button', { name: 'View image at original size' })).toBeVisible()
})

test('a picture at its original size pinches back to fit', async ({ page }) => {
  const picture = await open(page)
  const viewer = page.getByRole('dialog')
  await viewer.getByRole('button', { name: 'View image at original size' }).click()
  await touch(picture, [[[10, 300], [380, 300]], [[120, 300], [270, 300]], [[180, 300], [210, 300]]])
  await expect(viewer.getByRole('button', { name: 'View image at original size' })).toBeVisible()
  await expect(picture).toBeInViewport({ ratio: 1 })
})
