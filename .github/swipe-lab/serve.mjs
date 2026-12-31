// The built client, over an invented server, which paints the header magenta.
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { readFileSync, existsSync, statSync, appendFileSync } from 'node:fs'
import { join, extname } from 'node:path'
const [dist, log] = process.argv.slice(2)
const types = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.html': 'text/html', '.png': 'image/png' }
const account = (name) => ({ id: name, username: name, acct: name, display_name: name, note: '', url: `https://e.invalid/@${name}`, uri: `https://e.invalid/users/${name}`, avatar: `/media/a-${name}.svg`, avatar_static: `/media/a-${name}.svg`, header: '', header_static: '', emojis: [], fields: [], followers_count: 0, following_count: 9, statuses_count: 1, created_at: '2026-01-01T00:00:00Z', last_status_at: null, locked: false, bot: false, group: false })
const media = (name, h) => ({ id: `m-${name}`, type: 'image', url: `/media/${name}.svg?h=${h}`, preview_url: `/media/${name}.svg?h=${h}`, remote_url: null, description: null, blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj', meta: { small: { width: 480, height: h, aspect: 480 / h } } })
const words = 'A timeline of posts as long and as short as people write them, with pictures in some. '
const post = (feed, n) => ({ id: String(n), account: account(`${feed}${n % 17}`), content: `<p>${feed} ${n}. ${words.repeat(1 + (n * 7) % 5)}</p>`, created_at: new Date(1767200000000 - (5000 - n) * 60000).toISOString(), in_reply_to_id: null, in_reply_to_account_id: null, sensitive: false, spoiler_text: '', visibility: 'public', language: 'en', uri: `https://e.invalid/${feed}${n}`, url: `https://e.invalid/s/${feed}${n}`, replies_count: n % 4, reblogs_count: n % 3, favourites_count: n % 5, edited_at: null, mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null, media_attachments: (n + 1) % 3 === 0 ? [media(`p-${feed}-${n}`, 240 + (n * 53) % 400)] : n % 7 === 0 ? [1, 2, 3].map((i) => media(`q-${feed}-${n}-${i}`, 320)) : [] })
const inject = `<script>
localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '9', acct: 'me' } }]));localStorage.setItem('eunha:active-account', '9');
(() => {
  let rows = [], was = '', fingers = 0, last = 0
  const put = (what) => rows.push(Math.round(performance.timeOrigin + performance.now()) + ' ' + what)
  const at = () => { const r = document.querySelector('.timeline-scroller'); return r ? (r.scrollLeft / r.clientWidth).toFixed(3) : 'none' }
  const state = () => [at(), location.pathname, document.querySelectorAll('[data-slot="timeline-tabs"] a[aria-current]').length ? [...document.querySelectorAll('[data-slot="timeline-tabs"] a')].findIndex((a) => a.hasAttribute('aria-current')) : -1, [...(document.querySelector('.timeline-scroller')?.children ?? [])].findIndex((p) => !p.inert), document.querySelectorAll('.timeline-peek').length, document.querySelectorAll('.timeline-rest').length, Math.round(scrollY / 50) * 50, document.documentElement.dataset.drawerHeld === '' || document.querySelector('[data-slot="sidebar"][data-mobile="true"]') ? 'drawer' : ''].join(' ')
  for (const type of ['touchstart', 'touchend', 'touchcancel']) addEventListener(type, (e) => put(type + ' ' + e.touches.length + ' ' + at() + (type === 'touchstart' ? ' on ' + e.target.tagName + '<' + e.target.parentElement?.tagName : '') + (e.cancelable ? '' : ' uncancelable')), { capture: true, passive: true })
  const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollLeft')
  Object.defineProperty(Element.prototype, 'scrollLeft', { ...own, set(v) { put('SET scrollLeft ' + v); own.set.call(this, v) } })
  for (const name of ['scrollTo', 'scrollIntoView', 'focus']) { const was = Element.prototype[name] ?? HTMLElement.prototype[name]; const home = Element.prototype[name] ? Element.prototype : HTMLElement.prototype; home[name] = function (...a) { put('CALL ' + name + ' ' + this.className?.toString().slice(0, 30)); return was.apply(this, a) } }
  document.addEventListener('scroll', (e) => { if (e.target === document) put('window scroll ' + Math.round(scrollY)) }, true)
  let moves = 0
  addEventListener('touchstart', () => { moves = 0 }, { capture: true, passive: true })
  addEventListener('touchmove', (e) => { if (moves++ < 40) put('move ' + Math.round(e.touches[0].clientX) + ',' + Math.round(e.touches[0].clientY) + ' ' + at() + (e.cancelable ? '' : ' uncancelable')) }, { capture: true, passive: true })
  addEventListener('scrollend', (e) => { if (e.target.classList?.contains('timeline-scroller')) put('scrollend ' + at()) }, true)
  let asked = 0
  for (const type of ['eunha:open', 'lab:tap']) addEventListener(type, () => { asked = performance.now(); put('TAP ' + Math.round(scrollY)); let el = document.getElementById('lab-tap'); if (!el) { el = document.createElement('div'); el.id = 'lab-tap'; document.documentElement.append(el) } el.style.background = '#fff'; setTimeout(() => { el.style.background = '#000' }, 2400) }, true)
  // Down again by itself a while after a tap: a little, further, and through pages that load.
  let far = 0, goal = 0
  if (window.eunhaHost) setInterval(() => {
    if (performance.now() - asked < 2600 || document.documentElement.scrollHeight < 5000) return
    if (scrollY < 5 && !goal) { goal = [900, 2000, 3000, 1400][far++ % 4] }
    if (!goal) return
    const h = document.documentElement.scrollHeight
    if (h > goal + 2000) { window.scrollTo(0, goal); goal = 0 } else window.scrollTo(0, h)
  }, 200)
  // What is under a point a third of the way down, and where it is.
  const seen = () => { for (const x of [200, 60]) { const el = document.elementFromPoint(x, 300)?.closest('[data-post]'); if (el) return (el.textContent.match(/(home|local|other) (\d+)\./)?.[0] ?? '?').replace(' ', '') + '@' + Math.round(el.getBoundingClientRect().top) } return 'none' }
  const tall = () => { if (asked && performance.now() - asked < 2600) put('y ' + Math.round(performance.now() - asked) + ' ' + Math.round(scrollY) + ' ' + document.documentElement.scrollHeight + ' ' + seen()) }
  let let_go = 0
  addEventListener('touchend', () => { let_go = performance.now() }, { capture: true, passive: true })
  const drawn = () => {
    const r = document.querySelector('.timeline-scroller')
    if (!r || !let_go || performance.now() - let_go > 1100) return
    const slide = r.querySelector(':scope > * > .timeline-slide')
    const off = slide ? slide.getBoundingClientRect().left - slide.parentElement.getBoundingClientRect().left - parseFloat(getComputedStyle(slide.parentElement).paddingLeft) : 0
    const bar = document.querySelector('[data-slot="timeline-indicator"]')?.getBoundingClientRect()
    put('frame ' + Math.round(performance.now() - let_go) + ' ' + r.scrollLeft.toFixed(1) + ' ' + (r.scrollLeft - off).toFixed(1) + ' ' + (bar ? bar.left.toFixed(1) : ''))
  }
  const look = () => { drawn(); tall(); const now = performance.now(); if (last && now - last > 60) put('slow ' + Math.round(now - last)); last = now; const s = state(); if (s !== was) { put('at ' + s); was = s } requestAnimationFrame(look) }
  requestAnimationFrame(look)
  setInterval(() => { const s = state(); if (s !== was) { put('at ' + s + ' (timer)'); was = s } if (rows.length) { fetch('/log', { method: 'POST', body: rows.join('\\n') }); rows = [] } }, 300)
  // Where the first post's bookmark button is.
  setInterval(() => {
    const b = [...document.querySelectorAll('.timeline-place:not([data-beside]) [data-post] button[aria-label], .timeline-place:not([data-beside]) article button[aria-label]')].find((b) => /bookmark/i.test(b.getAttribute('aria-label')))
    if (b) { const r = b.getBoundingClientRect(); fetch('/where', { method: 'POST', body: Math.round(r.left + r.width / 2) + ',' + Math.round(r.top + r.height / 2) }) }
  }, 1000)
  addEventListener('error', (e) => put('error ' + e.message))
})()
</script>`
const variants = JSON.parse(process.env.LAB_CSS || '[""]')
const index = readFileSync(join(dist, 'index.html'), 'utf8').replace('<head>', '<head>' + inject)
let where = '', newest = 5001, asks = 0
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost:8099')
  const json = (body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (url.pathname === '/where') {
    if (req.method === 'POST') { where = ''; for await (const part of req) where += part }
    return res.end(where)
  }
  if (url.pathname === '/ui') { let body = ''; for await (const part of req) body += part; appendFileSync(log, body + '\n'); return res.end() }
  if (url.pathname === '/log' || url.pathname === '/say') {
    let body = ''
    for await (const part of req) body += part
    appendFileSync(log, url.pathname === '/say' ? `${Date.now()} # ${body}\n` : body + '\n')
    return res.end()
  }
  if (url.pathname.startsWith('/media/')) {
    await new Promise((done) => setTimeout(done, 80))
    const h = url.searchParams.get('h') ?? 480
    const hue = [...url.pathname].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 100, 7) + 90
    res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=3600' })
    return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="${h}"><rect width="480" height="${h}" fill="hsl(${hue} 60% 45%)"/></svg>`)
  }
  if (url.pathname.startsWith('/api/')) {
    if (url.pathname.includes('verify_credentials')) return json({ ...account('me'), id: '9', source: { privacy: 'public' } })
    if (url.pathname === '/api/v2/instance') return json({ title: 'Example', domain: 'e.invalid', registrations: { enabled: false }, configuration: { timelines_access: { live_feeds: { local: 'public', remote: 'public' } } } })
    if (url.pathname.startsWith('/api/v1/timelines/')) {
      const feed = url.pathname.includes('home') ? 'home' : url.searchParams.get('local') === 'true' ? 'local' : 'other'
      const first = !url.searchParams.get('max_id')
      if (first && feed === 'home') newest += 4
      const top = Number(url.searchParams.get('max_id') ?? (feed === 'home' ? newest : 5001)) - 1
      if (process.env.PACE) await new Promise((done) => setTimeout(done, first ? [120, 260, 420, 700][asks++ % 4] : 60))
      return json(Array.from({ length: 20 }, (_, i) => post(feed, top - i)))
    }
    return json([])
  }
  const file = join(dist, url.pathname)
  if (url.pathname !== '/' && existsSync(file) && statSync(file).isFile()) {
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'max-age=3600' })
    return res.end(readFileSync(file))
  }
  res.writeHead(200, { 'content-type': 'text/html' })
  res.end(index.replace('</head>', `<style>:is(.timeline-peek,.timeline-rest)::after{content:'';position:absolute;left:0;top:0;width:6px;height:9000px;background:#f0f;z-index:99}body::before,body::after{content:'';position:absolute;top:0;bottom:0;width:10px;z-index:999;pointer-events:none}body{position:relative}body::before{left:0;background:linear-gradient(#000,#fff) 0 0/10px 16384px}body::after{left:10px;background:linear-gradient(#000,#fff) 0 0/10px 512px}html{overflow-x:clip}#lab-tap{position:fixed;left:20px;top:0;width:10px;height:100%;z-index:999;background:#000;pointer-events:none}${variants[Number(url.searchParams.get('v') ?? 0)]}</style></head>`))
}).on('upgrade', (req, socket) => {
  // A stream that brings a post every second or so.
  const key = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  const asked = req.headers['sec-websocket-protocol']
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}${asked ? '\r\nSec-WebSocket-Protocol: ' + asked.split(',')[0].trim() : ''}\r\n\r\n`)
  appendFileSync(log, `${Date.now()} STREAM ${req.url.slice(0, 80)}\n`)
  const timer = setInterval(() => {
    const body = Buffer.from(JSON.stringify({ stream: ['user'], event: 'update', payload: JSON.stringify(post('home', newest++)) }))
    socket.write(Buffer.concat([Buffer.from([0x81, 126, body.length >> 8, body.length & 255]), body]))
  }, 1300)
  const stop = () => clearInterval(timer)
  socket.on('error', stop); socket.on('close', stop); socket.on('data', () => {})
}).listen(8099)
