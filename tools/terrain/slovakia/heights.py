"""Surface minus terrain: plausibility of tree and building heights, seams, and a picture.

usage: python -I heights.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import rasterio
import remote
from rasterio.warp import transform


def load(name):
    with rasterio.open(os.path.join(remote.DATA, name)) as d:
        return d.read(1, masked=True).filled(np.nan), d.bounds, d.crs, d.shape, d.res


(g, gb, crs, gs, gr), (s, sb, _, ss, sr) = load("dmr5_2m.tif"), load("dmp1_2m.tif")
print("same grid", gb == sb and gs == ss and gr == sr)
g1, s1 = load("dmr5_1m.tif")[0], load("dmp1_1m.tif")[0]
lon, lat = np.meshgrid(np.linspace(19.545, 19.645, 80), np.linspace(48.915, 48.985, 80))
x, y = map(np.array, transform("EPSG:4326", crs, lon.ravel(), lat.ravel()))
v = s1[(gb.top - y).astype(int), (x - gb.left).astype(int)]
print("empty cells inside the target window", int(np.isnan(v).sum()), "of", v.size)
h = s1 - g1
ok = np.isfinite(h)
print("surface minus terrain, percentiles 0.1 1 25 50 75 95 99 99.9:", np.round(np.percentile(h[ok], [.1, 1, 25, 50, 75, 95, 99, 99.9]), 2),
      "min/max", h[ok].min(), h[ok].max(), "share below -1 m", float((h[ok] < -1).mean()))
for a, b in ((0, 1000), (1000, 1200), (1200, 1400), (1400, 1500), (1500, 1600), (1600, 1700), (1700, 2050)):
    m = ok & (g1 >= a) & (g1 < b)
    print(f"  altitude {a}-{b} m: median {np.median(h[m]):.2f}, p95 {np.percentile(h[m], 95):.1f}, higher than 3 m {(h[m] > 3).mean():.1%}")
flat = np.nan_to_num(h, nan=0)
sc = [np.std((np.roll(s1, (dy, dx), (0, 1)) - g1)[4300:5700, 3900:5000]) for dy, dx in ((0, 0), (0, 1), (0, -1), (1, 0), (-1, 0))]
print("spread on the bare summit area for shifts none, E, W, S, N:", np.round(sc, 3))
# DMP tiles start 63 m east of the DMR grid origin
d = np.abs(np.diff(s1, axis=1))
col = (np.arange(d.shape[1]) + 1 - 63) % 128 == 0
dv = np.abs(np.diff(s1, axis=0))
row = (np.arange(dv.shape[0]) + 1) % 128 == 0
print("surface step median: tile columns", np.nanmedian(d[:, col]), "inside", np.nanmedian(d[:, ~col]),
      "| tile rows", np.nanmedian(dv[row]), "inside", np.nanmedian(dv[~row]))
k = 6
f = flat[:flat.shape[0] // k * k, :flat.shape[1] // k * k].reshape(flat.shape[0] // k, k, -1, k).mean((1, 3))
img = (np.clip(f / 30, 0, 1) * 255).astype(np.uint8)
with rasterio.open(os.path.join(remote.DATA, "canopy_height.png"), "w", driver="PNG", width=img.shape[1], height=img.shape[0],
                   count=1, dtype="uint8") as o:
    o.write(img, 1)
print("downloaded so far", remote.downloaded() / 1e6, "MB")
