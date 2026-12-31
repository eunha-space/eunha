// How each swipe came to rest once let go: as the page has it, and as recorded.
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
const [log, video] = process.argv.slice(2)
const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => { const [t, ...rest] = l.split(' '); return [Number(t), rest.join(' ')] }).sort((a, b) => a[0] - b[0])
let round = [], name = ''
const all = []
for (const [t, what] of lines) {
  if (what.startsWith('# start')) { round = []; name = what.split(' ').slice(3).join(' ') }
  if (what.startsWith('frame ')) round.push(what.split(' ').slice(1).map(Number))
  if (!what.startsWith('# check') || !/^(on|back)/.test(name) || !round.length || /apart/.test(name)) continue
  const end = round.at(-1)[1]
  const to = Math.round(end / 402) * 402
  const last = (i, near) => { const k = round.findLastIndex((f) => Math.abs(f[i] - to) > near); return k < 0 ? 0 : (round[k + 1] ?? [NaN])[0] }
  all.push([last(1, 1), last(2, 1), last(1, 8), last(2, 8)])
  // The most it goes against its way from one frame to the next, and with it.
  let against = 0
  const way = Math.sign(to - round[0][1])
  for (let i = 1; i < round.length; i++) against = Math.min(against, (round[i][2] - round[i - 1][2]) * way)
  console.log(`${name}: row there ${last(1, 1)} ms, drawn there ${last(2, 1)} ms; within 8 px ${last(1, 8)} / ${last(2, 8)}; against its way ${against.toFixed(1)}`)
  console.log('   ' + round.filter((f) => f[0] < 700).map((f) => `${f[0]}:${f[1].toFixed(0)}/${f[2].toFixed(0)}/${f[3]}`).join(' '))
}
const mid = (i) => all.map((a) => a[i]).filter((n) => !Number.isNaN(n)).sort((a, b) => a - b)[all.length >> 1]
console.log(`MIDDLE of ${all.length}: row there ${mid(0)}, drawn there ${mid(1)}, within 8 px: row ${mid(2)}, drawn ${mid(3)}`)
if (video) {
  const w = 402
  const out = spawnSync('ffmpeg', ['-v', 'error', '-i', video, '-vf', `fps=60,scale=${w}:-1,crop=${w}:4:0:560`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 30 })
  console.log(String(out.stderr))
  const size = w * 4 * 3, frames = out.stdout.length / size
  let run = []
  const flush = (i) => { if (run.length > 6 && run.some((x) => x > 150) && run.at(-1) < 30) console.log(`VIDEO ${((i - run.length) / 60).toFixed(2)}s: ${run.join(' ')}`); run = [] }
  for (let f = 0; f < frames; f++) {
    let x = -1
    for (let i = 0; i < w; i++) { const o = f * size + w * 6 + i * 3, [r, g, b] = [out.stdout[o], out.stdout[o + 1], out.stdout[o + 2]]; if (r > 170 && g < 110 && b > 170) { x = i; break } }
    if (x < 0) flush(f)
    else run.push(x)
  }
}
