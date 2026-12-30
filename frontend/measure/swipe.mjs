// Never for main. What is on screen, frame by frame, as the row of timelines is swiped.
import { createServer } from 'node:http'
import { readFile, readdir, mkdir } from 'node:fs/promises'
import { deflateSync, crc32 } from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { extname, join } from 'node:path'
import * as playwright from '@playwright/test'

const engine = process.argv[2] ?? 'webkit'
const dist = process.argv[3] ?? 'dist'
const COLORS = { avatar: [255, 0, 0], photo: [0, 200, 0], card: [0, 0, 255], emoji: [255, 0, 255], gifv: [255, 220, 0], video: [0, 220, 220] }
const SIZES = { avatar: [400, 400], photo: [1600, 1067], card: [1200, 630], emoji: [128, 128], gifv: [640, 427], video: [640, 427] }
function png([w, h], rgb) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]); const size = Buffer.alloc(4); size.writeUInt32BE(data.length)
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc32(body)); return Buffer.concat([size, body, sum])
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 2, 0, 0, 0], 8)
  const line = Buffer.alloc(1 + w * 3); for (let i = 0; i < w; i++) line.set(rgb, 1 + i * 3)
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array(h).fill(line)))), chunk('IEND', Buffer.alloc(0))])
}
const files = Object.fromEntries(Object.keys(COLORS).map((k) => [k, png(SIZES[k], COLORS[k])]))

const now = '2026-01-01T00:00:00.000Z'
const account = (id) => ({ id, username: id, acct: id, display_name: `${id} :e${id}:`, note: '', url: `https://example.invalid/@${id}`, uri: `https://example.invalid/users/${id}`,
  avatar: `/media/avatar-${id}.png`, avatar_static: `/media/avatar-${id}.png`, header: '', header_static: '', emojis: [{ shortcode: `e${id}`, url: `/media/emoji-${id}.png`, static_url: `/media/emoji-${id}.png`, visible_in_picker: true }], fields: [],
  followers_count: 0, following_count: 9, statuses_count: 1, created_at: now, last_status_at: null, locked: false, bot: false, group: false })
const media = (type, key) => ({ id: `m${key}`, type, url: type === 'image' ? `/media/photo-${key}-large.png` : `/media/none-${key}.mp4`,
  preview_url: `/media/${type === 'image' ? 'photo' : type}-${key}.png`, remote_url: null, description: null, blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj',
  meta: { original: { width: 1600, height: 1067, aspect: 1.5 }, small: { width: 588, height: 392, aspect: 1.5 } } })
const post = (feed, n) => {
  const id = String(n), key = `${feed}${n}`
  const base = { id: `${id}`, uri: `https://example.invalid/s/${key}`, url: `https://example.invalid/s/${key}`, created_at: now, account: account(key), content: `<p>${feed} ${n}.</p>`,
    visibility: 'public', sensitive: false, spoiler_text: '', media_attachments: [], mentions: [], tags: [], emojis: [], reblogs_count: 0, favourites_count: 0, replies_count: 0,
    reblog: null, poll: null, card: null, language: 'en', in_reply_to_id: null, in_reply_to_account_id: null, edited_at: null }
  const kind = n % 4
  if (kind === 0) base.media_attachments = [media('image', key)]
  if (kind === 3) base.card = { url: `https://example.invalid/p/${key}`, title: 'Page', description: 'What', type: 'link', author_name: '', author_url: '', provider_name: 'Example', provider_url: '', html: '', width: 1200, height: 630, image: `/media/card-${key}.png`, embed_url: '', blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj', language: 'en', published_at: null, authors: [] }
  if (kind === 2) base.media_attachments = [media('gifv', key)]
  if (kind === 1) base.media_attachments = [media('video', key)]
  return base
}
const newest = { home: 1000, local: 1000, other: 1000 }
const start = Date.now()
const log = []
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.webmanifest': 'application/json' }
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), path = url.pathname
  const json = (value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'private, no-store' }); res.end(JSON.stringify(value)) }
  if (path.startsWith('/media/')) {
    const kind = /\/media\/(\w+)-/.exec(path)[1]
    log.push([Date.now() - start, path])
    if (!files[kind]) { res.writeHead(404); return res.end() }
    await wait(200)
    res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=2419200, must-revalidate' })
    return res.end(files[kind])
  }
  if (path.startsWith('/api/')) {
    await wait(120)
    if (path.endsWith('/verify_credentials')) return json({ ...account('9'), id: '9', source: { privacy: 'public' } })
    if (path === '/api/v2/instance') return json({ title: 'Example', domain: 'example.invalid', registrations: { enabled: false }, configuration: { translation: { enabled: false }, timelines_access: { live_feeds: { local: 'public', remote: 'public' } } } })
    if (path.startsWith('/api/v1/timelines/')) {
      const feed = path.includes('home') ? 'home' : url.searchParams.get('local') === 'true' ? 'local' : 'other'
      const max = Number(url.searchParams.get('max_id') ?? Infinity)
      log.push([Date.now() - start, `${feed} timeline${max < Infinity ? ' more' : ''}`])
      return json(Array.from({ length: 60 }, (_, i) => newest[feed] - i).filter((n) => n < max).slice(0, 20).map((n) => post(feed, n)))
    }
    return json([])
  }
  try {
    const body = await readFile(join(dist, path === '/' ? 'index.html' : path))
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'text/html' }); res.end(body)
  } catch { res.writeHead(200, { 'content-type': 'text/html' }); res.end(await readFile(join(dist, 'index.html'))) }
}).listen(4999)

const browser = await playwright[engine].launch()
await mkdir('video', { recursive: true })
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, locale: 'en-US', recordVideo: { dir: 'video', size: { width: 390, height: 844 } },
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' })
await context.addInitScript(() => {
  localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '9', acct: 'me' } }]))
  localStorage.setItem('eunha:active-account', '9')
})
const page = await context.newPage()
const opened = Date.now()
page.on('pageerror', (e) => console.log('page error', e.message))
await page.goto('http://localhost:4999/')
await page.getByText('home 1000.').waitFor()
await wait(6000)

async function swipe(name, to, settle = 1800) {
  const from = log.length, at = Date.now()
  await page.evaluate((to) => {
    const w = window
    w.run = (w.run ?? 0) + 1
    const run = w.run, frames = (w.frames = []), t0 = performance.now()
    const ids = (w.ids ??= new WeakMap()); w.next ??= 0
    const look = () => {
      if (w.run !== run) return
      const partly = {}, seen = []
      for (const el of document.querySelectorAll('.timeline-scroller [data-post], .timeline-scroller [data-slot=skeleton]')) {
        const post = el.getBoundingClientRect()
        if (post.right <= 0 || post.left >= innerWidth || post.bottom <= 0 || post.top >= innerHeight) continue
        if (el.dataset.slot === 'skeleton') { partly.skeleton = (partly.skeleton ?? 0) + 1; continue }
        for (const it of el.querySelectorAll('img, video')) {
          const box = it.getBoundingClientRect()
          if (box.right <= 0 || box.left >= innerWidth || box.bottom <= 0 || box.top >= innerHeight) continue
          if (!ids.has(it)) ids.set(it, ++w.next)
          const kind = /\/media\/(\w+)-/.exec(it.poster || it.src)?.[1] ?? '?'
          seen.push(ids.get(it))
          if (it.tagName === 'IMG' && (!it.complete || !it.naturalWidth || Number(getComputedStyle(it).opacity) < 1)) partly[kind] = (partly[kind] ?? 0) + 1
        }
        for (const it of el.querySelectorAll('[data-slot=avatar]')) if (!it.querySelector('img')) partly.noavatar = (partly.noavatar ?? 0) + 1
      }
      const row = document.querySelector('.timeline-scroller')
      frames.push({ t: Math.round(performance.now() - t0), x: +(row.scrollLeft / row.clientWidth).toFixed(2), path: location.pathname, y: Math.round(scrollY), n: seen.length, lowest: Math.min(...seen), partly })
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
    const row = document.querySelector('.timeline-scroller')
    row.scrollTo({ left: to * row.clientWidth, behavior: 'smooth' })
  }, to)
  await wait(settle)
  const frames = await page.evaluate(() => window.frames)
  console.log(`\n== ${name}: ${frames.length} frames; asked for ${log.slice(from).map(([t, p]) => `${t + start - at}ms ${p.replace('/media/', '')}`).join(', ') || 'nothing'}`)
  let last = ''
  for (const f of frames) {
    const key = JSON.stringify([f.path, f.partly, f.lowest])
    if (key !== last) console.log(`  ${f.t}ms x=${f.x} y=${f.y} ${f.path} pictures=${f.n} first#${f.lowest} partly=${JSON.stringify(f.partly)}`)
    last = key
  }
  marks.push([name, at - opened, settle])
}
const marks = []
const down = async (y) => { await page.evaluate((y) => { dispatchEvent(new Event('wheel')); scrollTo(0, y) }, y); await wait(1500) }
await swipe('first time to local', 1)
await swipe('back to home', 0)
await swipe('to local again', 1)
await down(900)
await swipe('home, local left 900 down', 0)
await swipe('local, taken up 900 down', 1)
await down(0)
await swipe('home from local at its top', 0)
newest.local += 3
await swipe('local with three new posts', 1, 2500)
await swipe('first time to other', 2)

await context.close()
await browser.close()
server.close()
// What was painted: how much of the screen each kind's colour took, frame by frame.
const file = join('video', (await readdir('video')).find((f) => f.endsWith('.webm')))
const W = 130, H = 282
const raw = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `fps=25,scale=${W}:${H}:flags=neighbor`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 2 ** 31 - 1 })
if (raw.status !== 0) console.log('ffmpeg', raw.error, String(raw.stderr))
const total = raw.stdout.length / (W * H * 3)
const all = []
for (let f = 0; f < total; f++) {
  const counts = Object.fromEntries(Object.keys(COLORS).map((k) => [k, 0]))
  for (let i = f * W * H * 3, end = i + W * H * 3; i < end; i += 3)
    for (const k in COLORS) { const [r, g, b] = COLORS[k]; if (Math.abs(raw.stdout[i] - r) < 60 && Math.abs(raw.stdout[i + 1] - g) < 60 && Math.abs(raw.stdout[i + 2] - b) < 60) { counts[k]++; break } }
  all.push(counts)
}
// The video starts with the page, give or take: the times are near, not exact.
for (const [name, at, settle] of marks) {
  console.log(`\n-- painted, ${name}`)
  const first = Math.max(0, Math.floor((at - 300) / 40)), end = Math.min(total, Math.ceil((at + settle + 300) / 40))
  let last = ''
  for (let f = first; f < end; f++) { const line = Object.values(all[f]).map((n) => String(n).padStart(5)).join(' '); if (line !== last) console.log(`  ${String(f * 40 - at).padStart(5)}ms ${line}`); last = line }
}
console.log('columns:', Object.keys(COLORS).join(' '))
