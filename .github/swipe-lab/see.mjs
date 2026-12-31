// Where the page was on the screen after each tap, from the recording: the strips
// down the page's left side say how far down it each row is.
import { spawn } from 'node:child_process'
const p = spawn('ffmpeg', ['-v', 'error', '-i', process.argv[2], '-vf', 'fps=60,crop=90:2:0:900', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])
let buf = Buffer.alloc(0), n = 0, on = false, from = 0, ys = [], round = 0
const size = 180
const mean = (o, x) => { let t = 0; for (let i = x; i < x + 12; i++) t += buf[o + i]; return t / 12 }
const end = () => {
  let low = Infinity, back = 0, at = 0
  for (const [t, y] of ys) { if (y < low) low = y; if (y - low > back) { back = y - low; at = t } }
  console.log(`SEEN ${++round} back ${back} at ${at} | ` + ys.filter(([, y], i) => !i || Math.abs(y - ys[i - 1][1]) > 3).map((v) => v.join(':')).join(' '))
}
p.stdout.on('data', (d) => {
  buf = Buffer.concat([buf, d])
  let o = 0
  for (; o + size <= buf.length; o += size, n++) {
    const coarse = mean(o, 9) / 255 * 16384, fine = mean(o, 39) / 255 * 512, tap = mean(o, 69) > 128
    const y = Math.round(Math.round((coarse - fine) / 512) * 512 + fine) - 300
    if (tap && !on) { from = n; ys = [] }
    if (!tap && on) end()
    on = tap
    if (on) ys.push([Math.round((n - from) / 0.06), y])
  }
  buf = buf.subarray(o)
})
p.stderr.pipe(process.stdout)
