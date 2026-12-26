"""Compare the finished surface with the bare ground along part of a course or piste.
Usage: profile_check.py <resort> <course or piste id> <from m> <to m> [step]"""
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import surface as S  # noqa: E402
from config import OUT, WORK  # noqa: E402
from features import resample  # noqa: E402
from preview import bytes_, heights  # noqa: E402

rid, cid, a, b = sys.argv[1:5]
step = float(sys.argv[5]) if len(sys.argv) > 5 else 4.0
d = WORK / rid / "out"
d = d if d.exists() else OUT / rid
m = json.loads((d / "meta.json").read_text())
g = S.Grid(**{k: m["core"][k] for k in ("x0", "z0", "cell", "cols", "rows")})
core = heights(d / "core.bin", m["core"]) + m["baseAltitude"]
sd = (bytes_(d / "pistedist.bin", m["core"]).astype(float) - 128) / 4
dtm = np.load(WORK / rid / "dtm.npy").astype(float)
c = next(c for c in m["courses"] + m["pistes"] if c["id"] == cid)
q = resample(np.array(c["line"]).reshape(-1, 2), step)
h = S.bspline_eval(core, g, q[:, 0], q[:, 1])
r = g.sample(dtm, q[:, 0], q[:, 1])
s = np.concatenate([[0], np.cumsum(np.hypot(np.hypot(*np.diff(q, axis=0).T), np.diff(h)))])
for k in range(1, len(q)):
    if float(a) <= s[k] <= float(b):
        print(f"{s[k]:7.1f} ({q[k][0]:.0f},{q[k][1]:.0f}) game {h[k]:8.2f} slope {np.degrees(np.arctan((h[k - 1] - h[k]) / step)):5.1f}  bare {r[k]:8.2f} slope {np.degrees(np.arctan((r[k - 1] - r[k]) / step)):5.1f}  edge {g.sample(sd, [q[k][0]], [q[k][1]])[0]:.0f}")
