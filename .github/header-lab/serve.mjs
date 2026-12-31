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
const inject = `<style>.mobile-header{background:#ff00ff !important}</style><script>
localStorage.setItem('eunha:accounts', JSON.stringify([{ token: 'test-token', account: { id: '9', acct: 'me' } }]));localStorage.setItem('eunha:active-account', '9');
if (location.search.includes('standalone')) Object.defineProperty(navigator, 'standalone', { get: () => true });
const look = location.search.slice(1);
const css = (text) => document.write('<style>@media (max-width: 767px) {' + text + '}</'+'style>');
const stuck = '.mobile-header.mobile-header:not(:is(.page-over, .page-before) *) { position: sticky; margin-inline: calc(var(--frame-gutter, 0px) * -1); margin-block: calc(var(--frame-gutter, 0px) * -1) 0 }';
if (look.includes('nogap')) css('html .pull-gap.pull-gap[data-open] { padding-bottom: 0 }');
if (look.includes('sticky')) css('html[data-pull-to-refresh] ' + stuck + ' html .pull-gap.pull-gap { height: 0; margin: 0 }');
if (look === 'pinned') {
  css('html[data-pull-to-refresh]:not([data-pinned]) ' + stuck + ' html:not([data-pinned]) .pull-gap.pull-gap { height: 0; margin: 0 }');
  const pin = (on) => { if (on !== ('pinned' in document.documentElement.dataset)) document.documentElement.toggleAttribute('data-pinned', on) };
  let down = false, timer = 0;
  const rest = () => { clearTimeout(timer); timer = setTimeout(() => { if (!down && scrollY >= 0) pin(false); else rest() }, 150) };
  addEventListener('touchstart', () => { down = true; if (scrollY <= 0) pin(true) }, { passive: true });
  addEventListener('touchend', () => { down = false; rest() });
  addEventListener('scroll', () => { if (scrollY > 0) pin(false); else rest() }, { passive: true });
}
if (look === 'steady') css('html .page-frame.page-frame { padding-bottom: calc(0.75rem + 5.25rem); transition: padding-bottom 260ms cubic-bezier(0.2, 0.8, 0.2, 1) } html .page-frame.page-frame:has(.pull-gap[data-open]) { padding-bottom: calc(0.75rem + 1.75rem) }');
if (look === 'nogapcircle') css('html .pull-to-refresh.pull-to-refresh { position: absolute; visibility: hidden }');
if (look === 'alive' || look.endsWith('header')) addEventListener('DOMContentLoaded', () => {
  const nudge = document.createElement('div'); nudge.style.cssText = 'position:absolute;top:0;left:0;width:1px;height:1px'; document.body.append(nudge);
  let on = false, still = 0;
  const step = () => { const el = look === 'alive' ? nudge : document.querySelector('.mobile-header'); if (el === nudge) el.style.height = el.style.height === '1px' ? '2px' : '1px'; else if (el) el.style.top = el.style.top === '0px' ? '0.02px' : '0px'; still = scrollY < 0 ? 0 : still + 1; if (still < 30) requestAnimationFrame(step); else on = false };
  addEventListener('scroll', () => { if (scrollY < 0 && !on) { on = true; still = 0; step() } }, { passive: true });
});
if (look === 'nogapplain') { const no = (event) => event.stopImmediatePropagation(); for (const type of ['touchstart', 'touchmove', 'touchend']) addEventListener(type, no, true) }
// A quick flick can pass for a tap, which would open a post.
addEventListener('click', (event) => { event.preventDefault(); event.stopImmediatePropagation() }, true);
let edge;
const probe = () => { if (!edge) { edge = document.createElement('div'); edge.style.cssText = 'position:fixed;inset:0;width:1px;visibility:hidden;pointer-events:none'; document.body.append(edge) } const b = edge.getBoundingClientRect(); return Math.round(b.top) + '+' + Math.round(b.height) };
(() => { let rows = [], was = ''; const look = () => { const h = document.querySelector('.mobile-header'); if (h) { const b = h.getBoundingClientRect(); const row = [Math.round(scrollY), Math.round(b.top), Math.round(b.height), Math.round(visualViewport.offsetTop * 10) / 10, innerHeight, document.documentElement.scrollHeight, document.querySelector('.pull-gap')?.offsetHeight ?? '', document.querySelector('.pull-to-refresh')?.dataset.stage ?? '', probe()].join(','); if (row !== was) { rows.push(Math.round(performance.timeOrigin + performance.now()) + ',' + row); was = row } } requestAnimationFrame(look) }; requestAnimationFrame(look); setInterval(() => { if (rows.length) { fetch('/log', { method: 'POST', body: rows.join('\\n') }); rows = [] } }, 1500) })()
</script>`
const page = (from) => readFileSync(join(from, 'index.html'), 'utf8').replace('<head>', '<head>' + inject)
const fixed = dist.replace('dist-lab', 'dist-new')
const [index, indexNew] = [page(dist), page(fixed)]
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost:8099')
  const json = (body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (url.pathname === '/log' || url.pathname === '/say') {
    let body = ''
    for await (const part of req) body += part
    appendFileSync(log, url.pathname === '/say' ? `# ${Date.now()} ${body}\n` : body + '\n')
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
  res.end(url.search === '?none' ? indexNew : index)
}).listen(8099)
