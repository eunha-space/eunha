// What each round of fingers left the row at.
import { readFileSync } from 'node:fs'
const lines = readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean).map((l) => { const [t, ...rest] = l.split(' '); return [Number(t), rest.join(' ')] }).sort((a, b) => a[0] - b[0])
let last = null, round = [], bad = 0, all = 0, lost = 0, shown = 0
for (const [t, what] of lines) {
  round.push([t, what])
  if (what.startsWith('at ')) last = what.split(' ')
  if (what.startsWith('# start')) round = [[t, what]]
  if (!what.startsWith('# check')) continue
  all++
  const [, , n, expect, ...name] = what.split(' ')
  const [, at, path, tab, live, peeks, rests] = last ?? []
  const p = Number(at)
  const stuck = Math.abs(p - Math.round(p)) > 0.004 ? 'BETWEEN' : Math.round(p) !== Number(tab) || Number(live) !== Number(tab) ? 'OTHER PAGE' : last?.[8] ? 'DRAWER' : ''
  if (name.join(' ').match(/^never/)) console.log('      reached ' + Math.max(...round.filter(([, l]) => l.startsWith('at ')).map(([, l]) => Math.abs(Number(l.split(' ')[1]) - Number(expect))), -1).toFixed(2) + ' touch ' + round.filter(([, l]) => l.startsWith('touch') || l.startsWith('move')).length)
  const wrong = !stuck && expect !== '-1' && Number(expect) !== Number(tab) ? 'NOT WHERE SWIPED' : ''
  if (stuck) bad++
  if (wrong) lost++
  console.log(`${stuck || wrong || 'ok'} | ${n} ${name.join(' ')} | wanted ${expect} | ${last?.slice(1).join(' ')}`)
  if ((stuck || wrong) && shown++ < 40) for (const [at, line] of round) console.log(`      ${at - round[0][0]} ${line}`)
}
// How long the row was at rest at a timeline before the page was that one's.
let since = 0
const lags = []
for (const [t, what] of lines) {
  if (!what.startsWith('at ')) continue
  const [, at, , tab] = what.split(' ')
  const p = Number(at)
  const other = Math.abs(p - Math.round(p)) < 0.004 && Math.round(p) !== Number(tab)
  if (other && !since) since = t
  if (!other && since) { lags.push(t - since); since = 0 }
}
lags.sort((a, b) => a - b)
console.log(`LAGS ${lags.length}: middle ${lags[lags.length >> 1]}, most ${lags.slice(-5)}`)
console.log(`TOTAL rounds ${all}, stuck ${bad}, not where swiped ${lost}`)
