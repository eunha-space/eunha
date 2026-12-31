# What flashes on screen, in a recording, while the page is at rest.
import base64, subprocess, sys
import numpy as np
video, log = sys.argv[1:3]
lines = open(log).read().split('\n')
said = [(int(l.split()[1]), ' '.join(l.split()[2:])) for l in lines if l.startswith('# ') and l.split()[1].isdigit()]
print([l for l in lines if 'error' in l][:5])
rows = [l.split(',') for l in lines if l and l[0].isdigit()]
rows = [r for r in rows if len(r) == 7]
w, h = map(int, subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', video]).decode().strip().split('x')[:2])
H, W, FPS = h // 6, 40, 60
raw = subprocess.Popen(['ffmpeg', '-v', 'error', '-i', video, '-vf', f'fps={FPS},scale={W}:{H}:flags=area,format=gray', '-f', 'rawvideo', '-'], stdout=subprocess.PIPE)
f = []
while len(data := raw.stdout.read(W * H)) == W * H: f.append(np.frombuffer(data, np.uint8).reshape(H, W).astype(np.int16)[112:H - 50])
f = np.stack(f)
step = np.concatenate([[0], np.abs(f[1:] - f[:-1]).mean(axis=(1, 2))])
print('size', w, h, 'frames', len(f), 'seconds', len(f) / FPS)
# When each frame was drawn, from the page's clock on it.
raw = subprocess.Popen(['ffmpeg', '-v', 'error', '-i', video, '-vf', f'fps={FPS},crop=432:6:0:489,scale=18:1:flags=area,format=gray', '-f', 'rawvideo', '-'], stdout=subprocess.PIPE)
cells = np.frombuffer(raw.stdout.read(), np.uint8).reshape(-1, 18).astype(int)
clock = [sum(int(c > 128) << i for i, c in enumerate(row[1:17])) if row[0] < 60 and row[17] > 195 else None for row in cells]
t0 = said[0][0]
def at(i):
    if i >= len(clock) or clock[i] is None: return None
    base = t0 // 8
    return ((clock[i] - base) % 65536 + base) * 8
print('frames with a clock', sum(c is not None for c in clock), 'of', len(clock))
moved = np.array([int(b[0]) for a, b in zip(rows, rows[1:]) if a[2:5] != b[2:5] and a[5] == b[5]] or [0])
still = lambda t: np.abs(moved - t).min() > 350
grew = [(int(b[0]), int(b[1]) - int(a[1]), b[5]) for a, b in zip(rows, rows[1:]) if int(b[5] or 0) > int(a[5] or 0)]
def word(t):
    look = [x for s, x in said if s <= t and x.startswith('LOOK')][-1:]
    return ' '.join(look + [x for s, x in said if s <= t][-1:])
wanted = []
def picture(i, name): wanted.append((i, name))
def pictures():
    if not wanted: return
    subprocess.check_call(['ffmpeg', '-v', 'error', '-y', '-i', video, '-vf', f"fps={FPS},select={'+'.join(f'eq(n,{i})'.replace(',', chr(92) + ',') for i in sorted({i for i, _ in wanted}))},scale=300:-1", '-fps_mode', 'passthrough', '-q:v', '6', '/tmp/shot-%03d.jpg'])
    places = {i: k + 1 for k, i in enumerate(sorted({i for i, _ in wanted}))}
    for i, name in wanted: print(f"PICTURE {name} {base64.b64encode(open(f'/tmp/shot-{places[i]:03d}.jpg', 'rb').read()).decode()}")
i, shown, count = 1, 0, {}
while i < len(f):
    if step[i] > 1.5:
        back = next((j for j in range(i + 1, min(len(f), i + 25), 1) if np.abs(f[j] - f[i - 1]).mean() < 0.8), None)
        if back:
            t = at(i - 1) or 0
            near = min(grew, key=lambda g: abs(g[0] - t), default=None)
            rest = 'STILL' if still(t) else 'moving'
            print(f'FLASH {rest} {i / FPS:.2f}s for {(back - i) * 1000 / FPS:.0f} ms, by {step[i:back].max():.0f}, in {word(t)}; nearest posts in {near and round(near[0] - t)} ms, page {near and near[1:]}')
            key = (word(t).split()[1] if 'LOOK' in word(t) else '', rest)
            count[key] = count.get(key, 0) + 1
            if shown < 8 and rest == 'STILL':
                for k, name in ((i - 1, 'before'), (i, 'during'), (back - 1, 'late')): picture(k, f'{shown}-{name}')
                shown += 1
            i = back
    i += 1
pictures()
print('RESULT flashes', count, 'posts went in', {l: sum(1 for g in grew if f'LOOK {l}' in word(g[0])) for l in ('r500',)})
for g in grew: print('IN', word(g[0]), g)
# Each move of the page by its first post on screen, for what it does as posts go in.
for a, b in zip(rows, rows[1:]):
    if int(b[5] or 0) > int(a[5] or 0): print(','.join(a), '->', ','.join(b))

print('COUNTS'); was = None
for r in rows:
    if r[6 - 0] != was: print(r[0], word(int(r[0])), 'rows', r[5], 'button', r[6]); was = r[6]
