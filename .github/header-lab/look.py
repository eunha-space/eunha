# Where the magenta header is in each frame of a recording.
import base64, subprocess, sys
import numpy as np
video, log, scale = sys.argv[1], sys.argv[2], 3
began = next((int(l.split()[1]) for l in open(log) if 'recording' in l), 0)
w, h = map(int, subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', video]).decode().strip().split('x')[:2])
raw = subprocess.Popen(['ffmpeg', '-v', 'error', '-i', video, '-vf', f'fps=30,crop=6:{h}:6:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], stdout=subprocess.PIPE)
frames = []
while True:
    data = raw.stdout.read(6 * h * 3)
    if len(data) < 6 * h * 3: break
    a = np.frombuffer(data, np.uint8).reshape(h, 6, 3).astype(int).mean(axis=1)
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
marks = [(int(l.split()[1]), ' '.join(l.split()[2:])) for l in open(log) if l.startswith('#')]
def at(i): return began + i * 1000 / 30
def look(i):
    name = '?'
    for t, words in marks:
        if t <= at(i) + 300 and words.startswith('LOOK'): name = words[5:]
    return name
def turn(i):
    name = ''
    for t, words in marks:
        if t <= at(i) + 300: name = words
    return name
# Stretches where the header is anywhere but in its place.
start, odd = None, []
for i, f in enumerate(frames + [usual]):
    away = not f or abs(f[0][0] - usual[0][0]) > 3 or abs(f[-1][1] - usual[-1][1]) > 3
    if away and start is None: start = i
    if not away and start is not None:
        if i - start >= 2:
            tops = [g[0][0] if g else None for g in frames[start:i]]
            seen = [t for t in tops if t is not None]
            print(f'{look(start)} | {turn(start)} | {start / 30:.2f}s for {(i - start) / 30:.2f}s | gone {tops.count(None)} of {len(tops)} | top {min(seen) if seen else "-"} to {max(seen) if seen else "-"}')
            if i - start > 5: odd.append(start + min(20, (i - start) // 2))
        start = None
for i in odd[::max(1, len(odd) // 14)][:14]:
    out = subprocess.check_output(['ffmpeg', '-v', 'error', '-ss', f'{i / 30:.3f}', '-i', video, '-frames:v', '1', '-vf', 'scale=200:-1', '-q:v', '8', '-f', 'image2pipe', '-c:v', 'mjpeg', '-'])
    print(f'PICTURE {look(i)} {i / 30:.2f} {base64.b64encode(out).decode()}')
