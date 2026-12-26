"""List where groomed lines leave their piste mask or cross a building. Usage: edge_check.py <resort>"""
import json
import sys
from pathlib import Path

import numpy as np
from shapely.geometry import LineString, Point, Polygon

sys.path.insert(0, str(Path(__file__).resolve().parent))
import surface as S  # noqa: E402
from config import OUT, WORK  # noqa: E402
from features import resample  # noqa: E402
from preview import bytes_  # noqa: E402

rid = sys.argv[1]
d = WORK / rid / "out"
d = d if d.exists() else OUT / rid
m = json.loads((d / "meta.json").read_text())
g = S.Grid(**{k: m["core"][k] for k in ("x0", "z0", "cell", "cols", "rows")})
sd = (bytes_(d / "pistedist.bin", m["core"]).astype(float) - 128) / 4
B = [Polygon(np.array(b["poly"]).reshape(-1, 2)) for b in m["buildings"]]
for p in m["pistes"] + m["courses"]:
    if not p.get("groomed", True):
        continue
    L = np.array(p["line"]).reshape(-1, 2)
    q = resample(L, 2.0)
    s = g.sample(sd, q[:, 0], q[:, 1])
    bad = np.flatnonzero(s < 1.0)
    if len(bad):
        k = bad[np.argmin(s[bad])]
        ln = LineString(L)
        hit = [round(b.area) for b in B if b.intersects(ln)]
        print(p["id"], "of", len(q) * 2, "m; below 1 m at", f"{bad[0] * 2}..{bad[-1] * 2}", len(bad), "samples, worst", round(s[k], 1), "at", q[k].round(), "nearest building", round(min(b.distance(Point(q[k])) for b in B), 1), "crossed areas", hit)
