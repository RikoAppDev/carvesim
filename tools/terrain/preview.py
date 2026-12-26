"""Hillshade maps of a finished resort for checking by eye.
Usage: preview.py <resort> [x0 z0 x1 z1 metres-per-pixel name]"""
import gzip
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.ndimage import map_coordinates

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import OUT, WORK  # noqa: E402

COL = dict(novice=(60, 170, 60), easy=(40, 100, 230), intermediate=(220, 40, 40), advanced=(20, 20, 20), expert=(120, 0, 120), freeride=(240, 150, 0))


def heights(path, g):
    raw = np.frombuffer(gzip.decompress(path.read_bytes()), np.uint8).reshape(3, g["rows"], g["cols"]).astype(np.int64)
    u = raw[0] | raw[1] << 8 | raw[2] << 16
    r = (u >> 1) ^ -(u & 1)
    return np.cumsum(np.cumsum(r, 0), 1) / 1000.0


def bytes_(path, g):
    return np.cumsum(np.frombuffer(gzip.decompress(path.read_bytes()), np.uint8).reshape(g["rows"], g["cols"]), 1, dtype=np.uint8)


def shade(h, cell):
    gz, gx = np.gradient(h, cell)
    n = np.sqrt(gx**2 + gz**2 + 1)
    # Light from the north-west, 45 degrees high.
    lx, ly, lz = -0.5, 0.7071, -0.5
    return np.clip((-gx * lx + ly - gz * lz) / n, 0, 1)


def main(rid, box=None, mpp=4.0, name="map"):
    d = WORK / rid / "out"
    d = d if d.exists() else OUT / rid
    m = json.loads((d / "meta.json").read_text())
    g = m["core"]
    out = WORK / "shots"
    out.mkdir(exist_ok=True)
    font = ImageFont.load_default(size=13)
    if box == "far":
        f = m["far"]
        h = heights(d / "far.bin", f)
        im = Image.fromarray((shade(h, f["cell"]) * 255).astype(np.uint8)).convert("RGB")
        dr = ImageDraw.Draw(im)
        s = lambda x, z: ((x - f["x0"]) / f["cell"], (z - f["z0"]) / f["cell"])  # noqa: E731
        dr.rectangle([s(g["x0"], g["z0"]), s(-g["x0"], -g["z0"])], outline=(255, 60, 0))
        im.save(out / f"{rid}_far.png")
        return
    if box is None:
        box = (g["x0"], g["z0"], -g["x0"], -g["z0"])
    x0, z0, x1, z1 = box
    h = heights(d / "core.bin", g)
    sd = (bytes_(d / "pistedist.bin", g).astype(float) - 128) / 4
    can = bytes_(d / "canopy.bin", g).astype(float)
    xs = np.arange(x0, x1, mpp)
    zs = np.arange(z0, z1, mpp)
    c = np.meshgrid((zs - g["z0"]) / g["cell"], (xs - g["x0"]) / g["cell"], indexing="ij")
    H = map_coordinates(h, c, order=1, mode="nearest")
    v = shade(H, mpp)[..., None] * 255
    rgb = np.repeat(v, 3, 2)
    D = map_coordinates(sd, c, order=1, mode="nearest")
    C = map_coordinates(can, c, order=1, mode="nearest")
    rgb = np.where((C > 4)[..., None], rgb * [0.75, 0.95, 0.75], rgb)
    rgb = np.where((D > 0)[..., None], rgb * 0.7 + np.array([90, 140, 255]) * 0.3, rgb)
    lv = np.floor(H / (100 if mpp > 2 else 20))
    e = (np.abs(np.diff(lv, axis=0, prepend=lv[:1])) + np.abs(np.diff(lv, axis=1, prepend=lv[:, :1]))) > 0
    rgb = np.where(e[..., None], rgb * 0.8, rgb)
    im = Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8))
    dr = ImageDraw.Draw(im)
    s = lambda x, z: ((x - x0) / mpp, (z - z0) / mpp)  # noqa: E731
    pts = lambda l: [s(*p) for p in np.array(l).reshape(-1, 2)]  # noqa: E731
    raw = np.frombuffer(gzip.decompress((d / "trees.bin").read_bytes()), np.uint8).reshape(6, -1).astype(float)
    tx, tz = g["x0"] + (raw[0] + 256 * raw[1]) / 10, g["z0"] + (raw[2] + 256 * raw[3]) / 10
    k = (tx > x0) & (tx < x1) & (tz > z0) & (tz < z1)
    r = 0.0 if mpp > 2 else 1.3 / mpp
    for a, b in zip(tx[k], tz[k]):
        p = s(a, b)
        if r:
            dr.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=(20, 90, 40))
        else:
            dr.point(p, fill=(20, 90, 40))
    for b in m["buildings"]:
        dr.polygon(pts(b["poly"]), fill=(150, 75, 30))
    for p in m["pistes"]:
        dr.line(pts(p["line"]), fill=COL[p["difficulty"]], width=2 if p["groomed"] else 1)
    for l in m["lifts"]:
        dr.line(pts(l["line"]), fill=(255, 0, 200) if l["type"] != "funicular" else (120, 60, 0), width=2)
        for q in pts(l["line"]):
            dr.ellipse([q[0] - 2, q[1] - 2, q[0] + 2, q[1] + 2], fill=(255, 0, 200))
    for c in m["courses"]:
        L = np.array(c["line"]).reshape(-1, 2)
        dr.line(pts(L), fill=(255, 220, 0), width=2)
        s2 = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(L, axis=0).T))])
        for e in c["sections"]:
            t = e["at"] / c["length"] * s2[-1]
            q = s(np.interp(t, s2, L[:, 0]), np.interp(t, s2, L[:, 1]))
            dr.ellipse([q[0] - 3, q[1] - 3, q[0] + 3, q[1] + 3], fill=(255, 120, 0))
            if mpp <= 3:
                dr.text((q[0] + 5, q[1] - 6), e["name"], fill=(160, 0, 0), font=font)
    for p in m["places"]:
        q = s(p["x"], p["z"])
        if 0 < q[0] < im.width and 0 < q[1] < im.height and p["kind"] in ("peak", "village", "pass"):
            dr.text((q[0] + 3, q[1] - 6), f"{p['name']} {p['altitude']}", fill=(0, 0, 0), font=font)
    for p in m["spawns"]:
        q = s(p["x"], p["z"])
        a = p["heading"]
        dr.line([q, (q[0] + 22 * np.sin(a), q[1] - 22 * np.cos(a))], fill=(0, 200, 0), width=3)
    im.save(out / f"{rid}_{name}.png")
    print(out / f"{rid}_{name}.png", im.size)


if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) == 2 and a[1] == "far":
        main(a[0], "far")
    elif len(a) > 1:
        main(a[0], tuple(map(float, a[1:5])), float(a[5]), a[6])
    else:
        main(a[0])
