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
  if (name.join(' ').match(/^(on|back) in/)) console.log('      reached ' + Math.max(...round.filter(([, l]) => l.startsWith('at ')).map(([, l]) => Math.abs(Number(l.split(' ')[1]) - Number(expect))), -1).toFixed(2) + ' touch ' + round.filter(([, l]) => l.startsWith('touch') || l.startsWith('move')).length)
  const wrong = !stuck && expect !== '-1' && Number(expect) !== Number(tab) ? 'NOT WHERE SWIPED' : ''
  if (stuck) bad++
  if (wrong) lost++
  console.log(`${stuck || wrong || 'ok'} | ${n} ${name.join(' ')} | wanted ${expect} | ${last?.slice(1).join(' ')}`)
  if ((stuck || wrong) && shown++ < 40) for (const [at, line] of round) console.log(`      ${at - round[0][0]} ${line}`)
}
console.log(`TOTAL rounds ${all}, stuck ${bad}, not where swiped ${lost}`)
