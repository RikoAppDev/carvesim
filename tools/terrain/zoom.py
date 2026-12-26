"""Bare ground and finished surface side by side with 2 m contours, for detail checks.
Usage: zoom.py <resort> x z half name [spacing]"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import map_coordinates

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import CELL, OUT, RESORTS, WORK  # noqa: E402
from osm import Osm  # noqa: E402
from preview import heights, shade  # noqa: E402

rid, x, z, half, name = sys.argv[1], *map(float, sys.argv[2:5]), sys.argv[5]
sp = float(sys.argv[6]) if len(sys.argv) > 6 else 2.0
cfg = RESORTS[rid]
hx, hz = cfg["half"]
d = WORK / rid / "out"
d = d if d.exists() else OUT / rid
m = json.loads((d / "meta.json").read_text())
raw = np.load(WORK / rid / "dtm.npy").astype(float)
fin = heights(d / "core.bin", m["core"]) + m["baseAltitude"]
N = 760
px = 2 * half / N
o = Osm(rid, cfg)
ims = []
for a in (raw, fin):
    q = np.arange(N) * px - half
    c = np.meshgrid((z + q + hz) / CELL, (x + q + hx) / CELL, indexing="ij")
    h = map_coordinates(a, c, order=3, mode="nearest")
    v = np.repeat((shade(h, px) * 255)[..., None], 3, 2)
    l = np.floor(h / sp)
    e = (np.diff(l, axis=0, prepend=l[:1]) != 0) | (np.diff(l, axis=1, prepend=l[:, :1]) != 0)
    v[e] *= 0.7
    im = Image.fromarray(v.astype(np.uint8))
    dr = ImageDraw.Draw(im)
    s = lambda p: ((p[0] - x + half) / px, (p[1] - z + half) / px)  # noqa: E731
    for w in o.ways.values():
        t = w["tags"]
        col = (230, 120, 0) if "highway" in t else (150, 0, 150) if "railway" in t else (120, 60, 30) if "building" in t else (0, 90, 255) if "piste:type" in t else None
        if col and np.abs(w["xy"] - [x, z]).max(1).min() < 1.5 * half + 200:
            dr.line([s(p) for p in w["xy"]], fill=col, width=1)
    for c in m["courses"]:
        dr.line([s(p) for p in np.array(c["line"]).reshape(-1, 2)], fill=(255, 230, 0), width=2)
    for k in range(0, N, N // 8):
        dr.text((k, 0), f"{x - half + k * px:.0f}", fill=(200, 0, 0))
        dr.text((0, k), f"{z - half + k * px:.0f}", fill=(200, 0, 0))
    ims.append(im)
w = Image.new("RGB", (2 * N + 6, N), (255, 0, 0))
w.paste(ims[0], (0, 0))
w.paste(ims[1], (N + 6, 0))
(WORK / "shots").mkdir(exist_ok=True)
w.save(WORK / "shots" / f"{rid}_{name}.png")
print(WORK / "shots" / f"{rid}_{name}.png")
