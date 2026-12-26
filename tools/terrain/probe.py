"""Print bare-earth profiles along OSM ways or point lists. Usage: probe.py <resort> <way id | x,z> ..."""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import features as F  # noqa: E402
from config import RESORTS, WORK  # noqa: E402
from osm import Osm  # noqa: E402

rid, *args = sys.argv[1:]
cfg = RESORTS[rid]
o = Osm(rid, cfg)
H = np.load(WORK / rid / "dtm.npy")
hx, hz = cfg["half"]
pts = []


def alt(p):
    i, j = np.clip(((p[:, 0] + hx) / 2).round().astype(int), 0, H.shape[1] - 1), np.clip(((p[:, 1] + hz) / 2).round().astype(int), 0, H.shape[0] - 1)
    return H[j, i]


for a in args:
    if "," in a:
        p = np.array([[float(v) for v in a.split(",")]])
        print(a, "altitude", round(float(alt(p)[0]), 1))
        continue
    p = o.ways[int(a.strip("-"))]["xy"]
    p = p[::-1] if a.startswith("-") else p
    q = F.resample(p, 20.0)
    s = 20.0 * np.arange(len(q))
    print("way", a, "points", len(p))
    print(" ".join(f"{s[k]:.0f}:({q[k][0]:.0f},{q[k][1]:.0f}){alt(q)[k]:.0f}" for k in range(0, len(q), 2)))
