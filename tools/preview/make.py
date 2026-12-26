"""Writes the resort list, course profiles and one shaded relief map per finished resort for the menu.

Usage: make.py        reads and writes public/resorts/
"""
import gzip
import json
from pathlib import Path

import numpy as np
from PIL import Image

OUT = Path(__file__).resolve().parents[2] / "public" / "resorts"
ORDER = ["jasna", "wengen", "kitzbuhel", "verbier", "stmoritz"]
SIZE = 1400


def plane_heights(path, g):
    raw = np.frombuffer(gzip.decompress(path.read_bytes()), np.uint8).reshape(3, g["rows"], g["cols"]).astype(np.int64)
    u = raw[0] | raw[1] << 8 | raw[2] << 16
    r = (u >> 1) ^ -(u & 1)
    return np.cumsum(np.cumsum(r, 0), 1) / 1000.0


def bytes_(path, g):
    d = np.frombuffer(gzip.decompress(path.read_bytes()), np.uint8).reshape(g["rows"], g["cols"])
    return np.cumsum(d, 1, dtype=np.uint8).astype(np.float32)


def shade(h, cell, azimuth, elevation):
    gz, gx = np.gradient(h, cell)
    n = np.sqrt(gx * gx + gz * gz + 1)
    ce = np.cos(elevation)
    lx, ly, lz = ce * np.sin(azimuth), np.sin(elevation), -ce * np.cos(azimuth)
    return np.clip((-gx * lx + ly - gz * lz) / n, 0, 1)


def smooth(a, lo, hi):
    t = np.clip((a - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def render(d, meta):
    g = meta["core"]
    h = plane_heights(d / "core.bin", g)
    canopy = bytes_(d / "canopy.bin", g) / 4
    piste = (bytes_(d / "pistedist.bin", g) - 128) / 4

    # Main light from the north-west with two weaker side lights, as on printed Swiss relief maps.
    light = 0.62 * shade(h, g["cell"], np.radians(315), np.radians(42))
    light += 0.22 * shade(h, g["cell"], np.radians(265), np.radians(50))
    light += 0.16 * shade(h, g["cell"], np.radians(5), np.radians(50))
    gz, gx = np.gradient(h, g["cell"])
    slope = np.degrees(np.arctan(np.hypot(gx, gz)))

    t = smooth(light, 0.18, 0.86)[..., None]
    snow = np.array([112, 134, 160]) * (1 - t) + np.array([252, 253, 254]) * t
    rock = np.array([58, 60, 66]) * (1 - t) + np.array([158, 154, 148]) * t
    wood = np.array([26, 40, 44]) * (1 - t) + np.array([92, 112, 104]) * t
    k = smooth(slope, 44, 58)[..., None] * 0.85
    rgb = snow * (1 - k) + rock * k
    f = smooth(canopy, 1.5, 9)[..., None] * 0.88 * (1 - smooth(piste, -4, 1)[..., None])
    rgb = rgb * (1 - f) + wood * f
    im = Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8))
    w = SIZE if g["cols"] >= g["rows"] else round(SIZE * g["cols"] / g["rows"])
    return im.resize((w, round(w * g["rows"] / g["cols"])), Image.LANCZOS)


def profile(line, h, g, base, step=20.0):
    p = np.asarray(line, float).reshape(-1, 2)
    s = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(p, axis=0).T))])
    at = np.linspace(0, s[-1], max(2, round(s[-1] / step) + 1))
    x = (np.interp(at, s, p[:, 0]) - g["x0"]) / g["cell"]
    z = (np.interp(at, s, p[:, 1]) - g["z0"]) / g["cell"]
    i, j = np.floor(x).astype(int), np.floor(z).astype(int)
    fx, fz = x - i, z - j
    v = (h[j, i] * (1 - fx) + h[j, i + 1] * fx) * (1 - fz) + (h[j + 1, i] * (1 - fx) + h[j + 1, i + 1] * fx) * fz
    return [round(float(a) + base, 1) for a in v]


def main():
    done = [r for r in ORDER if (OUT / r / "meta.json").exists() and (OUT / r / "core.bin").exists()]
    for r in done:
        meta = json.loads((OUT / r / "meta.json").read_text())
        h = plane_heights(OUT / r / "core.bin", meta["core"])
        for c in meta["courses"]:
            c["profile"] = profile(c["line"], h, meta["core"], meta["baseAltitude"])
        (OUT / r / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")))
        p = OUT / r / "preview.webp"
        render(OUT / r, meta).save(p, quality=82, method=6)
        print(r, p.stat().st_size // 1024, "kB")
    (OUT / "index.json").write_text(json.dumps(done))
    print("index", done)


if __name__ == "__main__":
    main()
