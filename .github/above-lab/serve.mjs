// The built client, over an invented server, which paints the header magenta.
import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync, appendFileSync } from 'node:fs'
import { join, extname } from 'node:path'
const [dist, log] = process.argv.slice(2)
const types = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.html': 'text/html', '.png': 'image/png' }
const account = (name) => ({ id: name, username: name, acct: name, display_name: name, note: '', url: `https://e.invalid/@${name}`, uri: `https://e.invalid/users/${name}`, avatar: `/media/a-${name}.svg`, avatar_static: `/media/a-${name}.svg`, header: '', header_static: '', emojis: [], fields: [], followers_count: 0, following_count: 9, statuses_count: 1, created_at: '2026-01-01T00:00:00Z', last_status_at: null, locked: false, bot: false, group: false })
const media = (name, h) => ({ id: `m-${name}`, type: 'image', url: `/media/${name}.svg?h=${h}`, preview_url: `/media/${name}.svg?h=${h}`, remote_url: null, description: null, blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj', meta: { small: { width: 480, height: h, aspect: 480 / h } } })
const words = 'A timeline of posts as long and as short as people write them, with pictures in some. '
const post = (feed, n) => ({ id: String(n), account: account(`${feed}${n % 17}`), content: `<p>${feed} ${n}. ${words.repeat(1 + (n * 7) % 5)}</p>`, created_at: new Date(1767200000000 - (5000 - n) * 60000).toISOString(), in_reply_to_id: null, in_reply_to_account_id: null, sensitive: false, spoiler_text: '', visibility: 'public', language: 'en', uri: `https://e.invalid/${feed}${n}`, url: `https://e.invalid/s/${feed}${n}`, replies_count: n % 4, reblogs_count: n % 3, favourites_count: n % 5, edited_at: null, mentions: [], tags: [], emojis: [], reblog: null, card: null, poll: null, media_attachments: n % 3 === 0 ? [media(`p-${feed}-${n}`, 240 + (n * 53) % 400)] : n % 7 === 0 ? [1, 2, 3].map((i) => media(`q-${feed}-${n}-${i}`, 320)) : [] })
const inject = `<script>
localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '9', acct: 'me' } }]));localStorage.setItem('eunha:active-account', '9');
addEventListener('click', (event) => { event.preventDefault(); event.stopImmediatePropagation() }, true);
let next = 5001;
addEventListener('DOMContentLoaded', () => {
  // The page's own clock, in black and white, for the video.
  const clock = document.createElement('div'); clock.style.cssText = 'position:fixed;z-index:999;left:0;top:98px;width:144px;height:8px;display:flex;pointer-events:none'
  for (let i = 0; i < 18; i++) { const cell = document.createElement('i'); cell.style.cssText = 'width:8px;height:8px;background:#000'; clock.append(cell) }
  document.documentElement.append(clock)
  const tick = () => { const n = Math.floor((performance.timeOrigin + performance.now()) / 8) % 65536; [...clock.children].forEach((cell, i) => { cell.style.background = i === 0 ? '#000' : i === 17 ? '#fff' : (n >> (i - 1)) & 1 ? '#fff' : '#000' }); requestAnimationFrame(tick) }
  tick()
});

window.WebSocket = class extends EventTarget {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor(url) { super(); this.url = String(url); this.readyState = 0; this.protocol = ''; this.binaryType = 'blob'; setTimeout(() => { this.readyState = 1; this.tell(new Event('open')) }, 20) }
  tell(event) { this.dispatchEvent(event); this['on' + event.type]?.(event) }
  send(message) {
    const said = JSON.parse(message);
    if (said.type !== 'subscribe' || said.stream !== 'user' || this.on) return;
    this.on = setInterval(async () => {
      const post = await (await fetch('/one/' + next++)).text();
      this.tell(new MessageEvent('message', { data: JSON.stringify({ stream: ['user'], event: 'update', payload: post }) }));
    }, 900);
  }
  close() { this.readyState = 3; clearInterval(this.on); this.tell(new CloseEvent('close', { code: 1000 })) }
};
(() => { let rows = [], was = ''; const look = () => {
  const all = [...document.querySelectorAll('.timeline-stack')].find((el) => !el.closest('[inert]'))?.querySelectorAll('[data-row]') ?? [];
  let said = ''; for (const el of all) { const b = el.getBoundingClientRect(); if (b.bottom > 160 && el.dataset.row) { said = el.dataset.row + ',' + Math.round(b.top); break } }
  const anchor = document.querySelector('[data-row="5000"]')?.getBoundingClientRect().top;
  const row = [Math.round(scrollY), said, Math.round(anchor), all.length, (document.querySelector('.motion-drop-in')?.textContent ?? '').replace(/[^0-9]/g, '')].join(',');
  if (row !== was) { rows.push(Math.round(performance.timeOrigin + performance.now()) + ',' + row); was = row }
  requestAnimationFrame(look) }; requestAnimationFrame(look);
  addEventListener('error', (e) => rows.push('# error ' + e.message));
  setInterval(() => { if (rows.length) { fetch('/log', { method: 'POST', body: rows.join('\\n') }); rows = [] } }, 1500) })()
</script>`
const page = (from) => readFileSync(join(from, 'index.html'), 'utf8').replace('<head>', '<head>' + inject)
const fixed = dist.replace('dist-lab', 'dist-new')
const index = page(dist), indexNew = index_()
let there = false
function index_() { return page(dist) }
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost:8099')
  const json = (body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (url.pathname === '/ready') return res.end(there ? 'yes' : 'no')
  if (url.pathname === '/log' || url.pathname === '/say') {
    let body = ''
    for await (const part of req) body += part
    if (url.pathname === '/say' && body.startsWith('LOOK')) there = false
    if (url.pathname === '/log' && /,5000,/.test(body)) there = true
    appendFileSync(log, url.pathname === '/say' ? `# ${Date.now()} ${body}\n` : body + '\n')
    return res.end()
  }
  if (url.pathname.startsWith('/one/')) return json(post('home', Number(url.pathname.slice(5))))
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
      await new Promise((done) => setTimeout(done, 700))
      const feed = url.pathname.includes('home') ? 'home' : url.searchParams.get('local') === 'true' ? 'local' : 'other'
      const top = Number(url.searchParams.get('max_id') ?? 5001) - 1
      return json(Array.from({ length: 20 }, (_, i) => post(feed, top - i)))
    }
    return json([])
  }
  const file = [dist, fixed].map((from) => join(from, url.pathname)).find((file) => existsSync(file)) ?? ''
  if (url.pathname !== '/' && existsSync(file) && statSync(file).isFile()) {
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'max-age=3600' })
    return res.end(readFileSync(file))
  }
  res.writeHead(200, { 'content-type': 'text/html' })
  res.end(url.search.startsWith('?r200') ? indexNew : index)
}).listen(8099)
