"""Measure a built resort against the acceptance criteria. Reads only the files the game reads, plus the bare-earth grid.
Usage: verify.py <resort>"""
import json
import sys
from pathlib import Path

import numpy as np
from scipy.ndimage import median_filter
from shapely.geometry import LineString, Point, Polygon
from shapely.strtree import STRtree

sys.path.insert(0, str(Path(__file__).resolve().parent))
import surface as S  # noqa: E402
from config import OUT, WORK  # noqa: E402
from features import resample  # noqa: E402
from preview import bytes_, heights  # noqa: E402

rid = sys.argv[1]
d = WORK / rid / "out"
d = d if d.exists() else OUT / rid
m = json.loads((d / "meta.json").read_text())
g = S.Grid(**{k: m["core"][k] for k in ("x0", "z0", "cell", "cols", "rows")})
f = S.Grid(**{k: m["far"][k] for k in ("x0", "z0", "cell", "cols", "rows")})
core = heights(d / "core.bin", m["core"]) + m["baseAltitude"]
far = heights(d / "far.bin", m["far"]) + m["baseAltitude"]
dtm = np.load(WORK / rid / "dtm.npy")
sd = (bytes_(d / "pistedist.bin", m["core"]).astype(float) - 128) / 4
size = sum(p.stat().st_size for p in d.iterdir())
print("dir", d)
print("files MB", {p.name: round(p.stat().st_size / 1e6, 2) for p in sorted(d.iterdir())}, "total", round(size / 1e6, 2), "OK" if size <= 15e6 else "TOO BIG")
print("counts", {k: len(m[k]) for k in ("pistes", "lifts", "buildings", "courses", "places", "spawns")})


def y(p):
    return S.bspline_eval(core, g, p[:, 0], p[:, 1])


def steps(p):
    """Deviation of each 2 m height difference from the local slope (median over 22 m)."""
    q = resample(p, 2.0)
    h = y(q)
    dh = np.diff(h)
    return q, h, dh - median_filter(dh, 11, mode="nearest")


# snow lifted the ground by how much
ch = core - dtm
inner = g.border_distance() > 62
for name, k in (("wild", inner & (sd < -10)), ("groomed", inner & (sd > 0))):
    print(f"surface minus bare ground, {name}: min p1 p50 p99 max", np.round(np.percentile(ch[k], [0, 1, 50, 99, 100]), 2))


def turn(r):
    """Change of direction within 11 m either side: at a hairpin the slope along the line changes without any step in the snow."""
    q = resample(np.array(r[0]["line"]).reshape(-1, 2), 2.0)
    k = int(np.argmin(np.hypot(*(q - r[6]).T)))
    a, b, c = q[max(k - 6, 0)], q[k], q[min(k + 6, len(q) - 1)]
    u, v = np.arctan2(*(b - a)), np.arctan2(*(c - b))
    return round(abs(np.degrees((v - u + np.pi) % (2 * np.pi) - np.pi)))


rows = []
for p in m["pistes"]:
    L = np.array(p["line"]).reshape(-1, 2)
    q, h, st = steps(L)
    s = g.sample(sd, q[:, 0], q[:, 1])
    up = np.maximum.accumulate(-h) + h  # climb since the lowest point so far
    t = np.gradient(q, axis=0)
    t /= np.hypot(*t.T)[:, None]
    # cross-slope: largest deviation from a straight line over 10 m, sampled every 1 m
    o = np.arange(-5, 5.1, 1.0)
    c = np.stack([y(np.column_stack([q[:, 0] - t[:, 1] * v, q[:, 1] + t[:, 0] * v])) for v in o])
    A = np.column_stack([o, np.ones_like(o)])
    res = np.abs(c - A @ np.linalg.lstsq(A, c, rcond=None)[0]).max(0)
    ok = s > 5
    rows.append((p, s.min(), np.abs(st).max(), up.max(), res[ok] if ok.any() else np.array([0.0]), h[0] - h[-1], q[np.abs(st).argmax()]))
gr = [r for r in rows if r[0]["groomed"]]
allres = np.concatenate([r[4] for r in gr])
print(f"groomed pistes {len(gr)}, wild {len(rows) - len(gr)}")
print("centre line distance to edge, min over groomed", round(min(r[1] for r in gr), 2), [r[0]["id"] for r in gr if r[1] <= 0])
print("downhill overall:", all(r[5] > 0 for r in rows))
print("cross-slope roughness over 10 m (m): p50 p95 p99 max", np.round(np.percentile(allres, [50, 95, 99, 100]), 3), "share above 0.15:", round(float((allres > 0.15).mean()), 4))
bad = sorted([r for r in gr if r[2] > 0.4], key=lambda r: -r[2])
print("groomed pistes with a 2 m step above 0.4 m:", [(r[0]["id"], round(r[2], 2), tuple(r[6].round()), f"turn {turn(r)} deg") for r in bad])
print("largest climbs along groomed lines:", [(r[0]["id"], round(r[3], 1)) for r in sorted(gr, key=lambda r: -r[3])[:12]])

polys = [Polygon(np.array(b["poly"]).reshape(-1, 2)) for b in m["buildings"]]
tree = STRtree(polys) if polys else None
hit = [(p["id"], [m["buildings"][k].get("name", "?") for k in tree.query(LineString(np.array(p["line"]).reshape(-1, 2)), "intersects")]) for p in m["pistes"]] if polys else []
print("centre lines through buildings:", [h for h in hit if h[1]])
print("building corners max", max((len(b["poly"]) // 2 for b in m["buildings"]), default=0), "smallest m2", round(min((p.area for p in polys), default=0), 1))

import gzip  # noqa: E402

raw = np.frombuffer(gzip.decompress((d / "trees.bin").read_bytes()), np.uint8).reshape(6, -1).astype(float)
tx, tz, th = g.x0 + (raw[0] + 256 * raw[1]) / 10, g.z0 + (raw[2] + 256 * raw[3]) / 10, raw[4] * 0.2
ins = g.sample(sd, tx, tz)
print("trees", len(tx), "height p5 p50 p95 max", np.round(np.percentile(th, [5, 50, 95, 100]), 1), "inside piste", int((ins > 0.25).sum()))
if polys:
    from shapely import points

    print("trees in buildings", len(tree.query(points(tx, tz), "within")[0]))
lt = STRtree([LineString(np.array(l["line"]).reshape(-1, 2)).buffer(4) for l in m["lifts"]])
from shapely import points  # noqa: E402

print("trees within 4 m of a lift line", len(lt.query(points(tx, tz), "within")[0]))

# lift stations
st_pos = [(l["name"], end, *(l["line"][:2] if end == "bottom" else l["line"][-2:])) for l in m["lifts"] if l["type"] != "funicular" for end in ("bottom", "top")]
half = np.abs([g.x0, g.z0])
st_in = [s for s in st_pos if abs(s[2]) < half[0] - 90 and abs(s[3]) < half[1] - 90]
ring_xy = np.array([(r * np.cos(a), r * np.sin(a)) for r in (0, 2.5, 5, 7.5, 10) for a in np.arange(0, 2 * np.pi, np.pi / 8)])
rows_s = []
for nm, end, x, z in st_in:
    q = ring_xy + (x, z)
    gx = (y(q + (0.5, 0)) - y(q - (0.5, 0))) / 1.0
    gz_ = (y(q + (0, 0.5)) - y(q - (0, 0.5))) / 1.0
    slope = np.degrees(np.arctan(np.hypot(gx, gz_))).max()
    rim = g.sample(sd, *(np.array([x, z])[:, None] + 13 * np.array([np.cos(np.arange(16) * np.pi / 8), np.sin(np.arange(16) * np.pi / 8)])))
    pad = Point(x, z).buffer(13.5)
    rows_s.append((nm, end, round(float(slope), 1), round(float((rim > 0).mean()), 2), int((np.hypot(tx - x, tz - z) < 14).sum()), round(sum(polys[k].intersection(pad).area for k in tree.query(pad)) if polys else 0)))
print("stations inside the map", len(st_in), "of", len(st_pos), "steepest within 10 m: p50 max", np.round(np.percentile([r[2] for r in rows_s], [50, 100]), 1), "deg; trees on pads", sum(r[4] for r in rows_s))
print("  above 4 deg, rim not groomed, or a house on the pad (name, end, deg, groomed share of rim, trees, m2):", [r for r in rows_s if r[2] > 4 or r[3] < 1 or r[4] or r[5] > 2])

# border ring
bd = g.border_distance()
ring = np.argwhere(bd == 0)
x, z = g.x0 + ring[:, 1] * 2.0, g.z0 + ring[:, 0] * 2.0
dd = core[ring[:, 0], ring[:, 1]] - S.bspline_eval(far, f, x, z)
print("far minus core on the border ring: max", round(np.abs(dd).max(), 3), "m")
band = np.argwhere((bd > 60) & (bd < 130) & (np.add.outer(np.arange(g.rows), np.arange(g.cols)) % 7 == 0))
dd = core[band[:, 0], band[:, 1]] - S.bspline_eval(far, f, g.x0 + band[:, 1] * 2.0, g.z0 + band[:, 0] * 2.0)
print("60-130 m inside the border: p50 p95 |far-core|", np.round(np.percentile(np.abs(dd), [50, 95]), 2))

for c in m["courses"]:
    L = np.array(c["line"]).reshape(-1, 2)
    q, h, st = steps(L)
    sl = -np.gradient(h, 2.0)
    s3 = np.concatenate([[0], np.cumsum(np.hypot(np.hypot(*np.diff(q, axis=0).T), np.diff(h)))])
    up = (np.maximum.accumulate(-h) + h).max()
    e = g.sample(sd, q[:, 0], q[:, 1])
    print(f"\n{c['name']} {c['discipline']}: length {c['length']} drop {c['drop']} start {h[0]:.1f} finish {h[-1]:.1f} steepest {np.degrees(np.arctan(np.convolve(sl, np.ones(5) / 5, 'same').max())):.1f} deg, climb {up:.2f}, edge distance min {e.min():.1f}")
    for a, b in zip(c["sections"], [*c["sections"][1:], None]):
        k = int(np.argmin(np.abs(s3 - a["at"])))
        k2 = int(np.argmin(np.abs(s3 - b["at"]))) if b else len(h) - 1
        n = f"mean {np.degrees(np.arctan((h[k] - h[k2]) / max(2.0 * (k2 - k), 1))):4.1f} max {np.degrees(np.arctan(sl[k:k2 + 1].max())):4.1f} deg" if k2 > k else ""
        print(f"   {a['name']:18s} at {a['at']:7.1f}  alt {h[k]:7.1f}  ({q[k][0]:.0f},{q[k][1]:.0f}) {n}")
    big = np.argwhere(np.abs(st) > 0.25).ravel()
    print("   steps above 0.25 m:", [(round(float(s3[k])), round(float(st[k]), 2)) for k in big][:20])
