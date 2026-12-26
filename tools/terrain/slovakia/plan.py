"""Tiles that cover the target window and the way they are laid out in the uncompressed member.

usage: python -I plan.py <dmr5|dmp1>
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import remote
from rasterio.warp import transform

S, N, W, E = 48.915, 48.985, 19.545, 19.645
MARGIN = 100.0


def load(key):
    z = np.load(os.path.join(remote.CACHE, f"{key}_index.npz"))
    j = json.load(open(os.path.join(remote.CACHE, f"{key}_index.json")))
    t = j["tags"]
    return z["off"], z["cnt"], dict(member=j["member"], w=t["256"][0], h=t["257"][0], comp=t["259"][0],
                                    x0=round(t["33922"][3]), y0=round(t["33922"][4]), nodata=float(t["42113"]))


def window(meta):
    """Tile range (c0, r0, c1, r1), end exclusive, covering the geographic box plus a margin."""
    s = np.linspace(0, 1, 50)
    lon = np.concatenate([W + (E - W) * s, W + (E - W) * s, np.full(50, W), np.full(50, E)])
    lat = np.concatenate([np.full(50, S), np.full(50, N), S + (N - S) * s, S + (N - S) * s])
    x, y = map(np.array, transform("EPSG:4326", "EPSG:8353", lon, lat))
    c0, c1 = (x.min() - MARGIN - meta["x0"]) // 128, (x.max() + MARGIN - meta["x0"]) // 128 + 1
    r0, r1 = (meta["y0"] - y.max() - MARGIN) // 128, (meta["y0"] - y.min() + MARGIN) // 128 + 1
    return int(c0), int(r0), int(c1), int(r1)


def runs(off, cnt, idx, gap):
    """Group tiles into physical runs [(start, end, tiles)] whose gaps do not exceed `gap` bytes."""
    idx = idx[np.argsort(off[idx])]
    out = []
    for i in idx:
        a, b = int(off[i]), int(off[i] + cnt[i])
        if out and a - out[-1][1] <= gap:
            out[-1][1] = max(out[-1][1], b)
            out[-1][2].append(int(i))
        else:
            out.append([a, b, [int(i)]])
    return out


def tiles(key):
    off, cnt, meta = load(key)
    c0, r0, c1, r1 = window(meta)
    nx = -(-meta["w"] // 128)
    idx = (np.arange(r0, r1)[:, None] * nx + np.arange(c0, c1)).ravel()
    return off, cnt, meta, (c0, r0, c1, r1), idx


if __name__ == "__main__":
    off, cnt, meta, win, idx = tiles(sys.argv[1])
    print({k: v for k, v in meta.items() if k != "member"}, "window tiles", win, "=", win[2] - win[0], "x", win[3] - win[1])
    x, y = transform("EPSG:4326", "EPSG:8353", [19.5914], [48.9434])
    print("Chopok at", x, y)
    o = np.argsort(off)
    so, sc = off[o], cnt[o]
    g = so[1:] - so[:-1] - sc[:-1]
    print("physical order: starts at", so[0], "gaps: zero", float((g == 0).mean()), "distinct", np.unique(g, return_counts=True)[0][:12],
          "ends at", so[-1] + sc[-1])
    print("window tile bytes", int(cnt[idx].sum()) / 1e6, "MB, sizes", np.percentile(cnt[idx], [0, 5, 50, 95, 100]))
    print("first tiles in physical order", o[:12].tolist())
    k = np.searchsorted(so, off[idx[len(idx) // 2]])
    print("neighbourhood order", o[k - 5:k + 20].tolist())
    for gap in (0, 1 << 18, 1 << 20, 4 << 20):
        r = runs(off, cnt, idx, gap)
        print("gap", gap, "runs", len(r), "bytes", sum(b - a for a, b, _ in r) / 1e6, "MB; first", [(a, b - a, len(t)) for a, b, t in r[:4]])
    print("position of the runs", [round(a / 1e9, 3) for a, _, _ in runs(off, cnt, idx, 4 << 20)][:80])
