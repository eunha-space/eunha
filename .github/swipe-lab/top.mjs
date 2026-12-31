import { readFileSync } from 'node:fs'
const lines = readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean).map((l) => { const [t, ...r] = l.split(' '); return [Number(t), r.join(' ')] }).sort((a, b) => a[0] - b[0])
let ys = [], name = ''
for (const [, w] of lines) {
  if (w.startsWith('# BAR')) console.log(w)
  if (w.startsWith('# start')) { name = w; ys = [] }
  if (w.startsWith('TAP')) ys = [w]
  if (w.startsWith('y ')) { const [, t, ...r] = w.split(' '); const v = r.join('/'); if (ys.at(-1)?.split(':').slice(1).join(':') !== v) ys.push(t + ':' + v) }
  if (!w.startsWith('# check')) continue
  let low = Infinity, back = 0
  for (const s of ys.slice(1)) { const y = Number(s.split(':')[1].split('/')[0]); low = Math.min(low, y); back = Math.max(back, y - low) }
  console.log(name + ' BACK ' + back + ' | ' + ys.join(' '))
}
