# Where the magenta header is in each frame of a recording.
import base64, subprocess, sys
import numpy as np
video, log, scale = sys.argv[1], sys.argv[2], 3
began = next((int(l.split()[1]) for l in open(log) if 'recording' in l), 0)
w, h = map(int, subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', video]).decode().strip().split('x')[:2])
raw = subprocess.Popen(['ffmpeg', '-v', 'error', '-i', video, '-vf', f'fps=60,crop=6:{h}:6:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], stdout=subprocess.PIPE)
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
usual = count.most_common(1)[0][0]
odd, was = [], None
for i, f in enumerate(frames):
    if f != was:
        if len(odd) < 400: print(f'{began + i * 1000 // 60} {i / 60:.2f}s {f}')
        odd.append(i)
        was = f
def off(f):
    if not f: return 1000
    return abs(f[0][0] - usual[0][0]) + abs(f[-1][1] - usual[-1][1]) if usual else 0
some = sorted({i for i in sorted(range(len(frames)), key=lambda i: -off(frames[i]))[:400]})
picked, last = [], -30
for i in some:
    if i - last > 25: picked.append(i); last = i
for i in ([len(frames) // 2] + picked)[:10]:
    out = subprocess.check_output(['ffmpeg', '-v', 'error', '-ss', f'{i / 60:.3f}', '-i', video, '-frames:v', '1', '-vf', 'scale=240:-1', '-q:v', '8', '-f', 'image2pipe', '-c:v', 'mjpeg', '-'])
    print(f'PICTURE {i / 60:.2f} {base64.b64encode(out).decode()}')
