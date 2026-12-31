import { readFileSync } from 'node:fs'
const lines = readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean).map((l) => { const [t, ...r] = l.split(' '); return [Number(t), r.join(' ')] }).sort((a, b) => a[0] - b[0])
let ys = [], us = [], name = ''
const back = (list) => { let low = Infinity, most = 0, at = 0; for (const [t, y] of list) { low = Math.min(low, y); if (y - low > most) { most = y - low; at = t } } return `${most} at ${at}` }
const done = () => { if (us.length || ys.length) console.log(`${name}\n   JS BACK ${back(ys)} | ${ys.map((v) => v.join(':')).join(' ')}\n   UI BACK ${back(us)} | ${us.map((v) => v.join(':')).join(' ')}`) }
for (const [, w] of lines) {
  if (w.startsWith('STREAM')) console.log(w)
  if (w.startsWith('# start') || w.startsWith('# end')) { done(); name = w; ys = []; us = [] }
  const [kind, t, y, h] = w.split(' ')
  if (kind === 'y' && (ys.at(-1)?.[1] !== Number(y) || ys.at(-1)?.[2] !== h)) ys.push([Number(t), Number(y), h])
  if (kind === 'ui') us.push([Number(t), Number(y), h])
}
done()
