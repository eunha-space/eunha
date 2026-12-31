# Where the magenta header is in each frame of a recording.
import base64, subprocess, sys
import numpy as np
video, log, scale = sys.argv[1], sys.argv[2], 3
began = next((int(l.split()[1]) for l in open(log) if 'recording' in l), 0)
w, h = map(int, subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', video]).decode().strip().split('x')[:2])
raw = subprocess.Popen(['ffmpeg', '-v', 'error', '-i', video, '-vf', f'fps=30,crop=6:{h}:6:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], stdout=subprocess.PIPE)
frames = []
shades = []
while True:
    data = raw.stdout.read(6 * h * 3)
    if len(data) < 6 * h * 3: break
    a = np.frombuffer(data, np.uint8).reshape(h, 6, 3).astype(int).mean(axis=1)
    top = a[60:75].mean(axis=0)
    shades.append('now' if top[0] > 150 and top[1] < 110 and top[2] < 110 else 'none' if top[1] > 150 and top[0] < 130 and top[2] < 130 else 'sticky' if top[2] > 150 and top[0] < 110 and top[1] < 110 else '')
    m = (a[:, 0] > 180) & (a[:, 1] < 100) & (a[:, 2] > 180)
    edges = np.flatnonzero(np.diff(np.concatenate([[0], m.astype(int), [0]])))
    runs = [list(map(int, r)) for r in zip(edges[::2], edges[1::2])]
    joined = []
    for r in runs:
        if joined and r[0] - joined[-1][1] <= 9: joined[-1][1] = r[1]
        else: joined.append(r)
    frames.append(tuple((int(s) // scale, int(e) // scale) for s, e in joined if e - s > 6))
print('size', w, h, 'frames', len(frames))
from collections import Counter
count = Counter(frames)
print('places of the header, most first:', count.most_common(12))
usual = ((62, 158),)
import zlib
tops = ';'.join(f'{f[0][0]},{f[-1][1]}' if f else '' for f in frames)
print('FRAMES', began, base64.b64encode(zlib.compress(tops.encode(), 9)).decode())
def state(f):
    if f == usual: return 'in place'
    if not f: return 'gone'
    if f[0][0] <= 63 and f[-1][1] < 157: return 'clipped'
    return 'below its place'
for name in ('none', 'now', 'sticky'):
    at = [i for i, s in enumerate(shades) if s == name]
    if not at: print(name, 'not seen'); continue
    # From when its page is first there.
    first = next((i for i in at if frames[i] == usual), at[0])
    at = [i for i in at if i >= first]
    count = Counter(state(frames[i]) for i in at)
    print('RESULT', name, f'{len(at) / 30:.0f}s', {k: f'{v / len(at):.1%}' for k, v in count.items()}, 'lowest', max((frames[i][0][0] for i in at if frames[i]), default=0))
    worst = [i for i in at if state(frames[i]) != 'in place']
    start = None
    for k, i in enumerate(at + [-1]):
        now = state(frames[i]) if i >= 0 else None
        if start is None or now != start[1] or (k and i != at[k - 1] + 1):
            if start and (start[1] != 'in place'): print('RUN', name, start[1], f'from {start[0] / 30:.2f}s for {(at[k - 1] - start[0] + 1) / 30:.2f}s; {(at[-1] - start[0]) / 30:.1f}s before its end')
            start = (i, now)
    for i in worst[::max(1, len(worst) // 6)][:6] + at[len(at) // 3:][:1]:
        out = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', video, '-vf', f'fps=30,select=eq(n\\,{i}),scale=260:-1', '-frames:v', '1', '-q:v', '6', '-f', 'image2pipe', '-c:v', 'mjpeg', '-'])
        print(f'PICTURE {name} {i / 30:.2f} {base64.b64encode(out).decode()}')
