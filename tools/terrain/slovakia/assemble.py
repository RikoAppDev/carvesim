"""Mosaic the decoded tiles into GeoTIFFs (1 m crop and 2 m area average).

usage: python -I assemble.py <dmr5|dmp1>
"""
import glob
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import plan
import remote
import rasterio
from rasterio.transform import Affine

NODATA = -9999.0
CREDIT = "ÚGKK SR, CC BY 4.0"


def write(path, a, x0, y0, res, title):
    prof = dict(driver="GTiff", width=a.shape[1], height=a.shape[0], count=1, dtype="float32", crs="EPSG:8353",
                transform=Affine(res, 0, x0, 0, -res, y0), nodata=NODATA, tiled=True, blockxsize=256, blockysize=256,
                compress="deflate", predictor=3, zlevel=9)
    with rasterio.open(path, "w", **prof) as d:
        d.write(a.astype(np.float32), 1)
        d.update_tags(TIFFTAG_COPYRIGHT=CREDIT, TIFFTAG_IMAGEDESCRIPTION=title, VERTICAL_DATUM="Bpv 1957, EPSG:8357")
        d.set_band_unit(1, "metre")
    print(os.path.basename(path), a.shape, f"{os.path.getsize(path) / 1e6:.1f} MB")


def main(key):
    off, cnt, meta, (c0, r0, c1, r1), idx = plan.tiles(key)
    nx = -(-meta["w"] // 128)
    a = np.full(((r1 - r0) * 128, (c1 - c0) * 128), np.nan, np.float32)
    seen = set()
    for p in glob.glob(os.path.join(remote.CACHE, f"{key}_run*.npz")):
        z = np.load(p)
        data = z["data"]
        for t, d in zip(z["idx"].tolist(), data):
            r, c = t // nx - r0, t % nx - c0
            a[r * 128:r * 128 + 128, c * 128:c * 128 + 128] = d
            seen.add(t)
    missing = set(idx.tolist()) - seen
    print("tiles", len(seen), "of", len(idx), "missing", len(missing))
    a[np.abs(a) > 1e6] = np.nan
    print("cells without data", int(np.isnan(a).sum()))
    if missing:
        raise SystemExit("incomplete, run extract.py first")
    x0, y0 = meta["x0"] + c0 * 128, meta["y0"] - r0 * 128
    if key == "dmp1":
        # Same cells as the terrain model, so that surface minus terrain needs no resampling. The strip that the
        # surface tiles do not cover lies outside the target window and stays empty.
        with rasterio.open(os.path.join(remote.DATA, "dmr5_1m.tif")) as d:
            g = np.full(d.shape, np.nan, np.float32)
            gx, gy = round(d.bounds.left), round(d.bounds.top)
        dx, dy = x0 - gx, gy - y0
        r = slice(max(0, dy), min(g.shape[0], dy + a.shape[0]))
        c = slice(max(0, dx), min(g.shape[1], dx + a.shape[1]))
        g[r, c] = a[r.start - dy:r.stop - dy, c.start - dx:c.stop - dx]
        print("shift to the terrain grid", dx, dy, "empty cells", int(np.isnan(g).sum()))
        a, x0, y0 = g, gx, gy
    b = a.reshape(a.shape[0] // 2, 2, a.shape[1] // 2, 2).mean((1, 3))
    name = {"dmr5": ("dmr5", "DMR 5.0 bare-earth terrain"), "dmp1": ("dmp1", "DMP 1.0 surface")}[key]
    write(os.path.join(remote.DATA, f"{name[0]}_1m.tif"), np.nan_to_num(a, nan=NODATA), x0, y0, 1, name[1] + ", 1 m crop")
    write(os.path.join(remote.DATA, f"{name[0]}_2m.tif"), np.nan_to_num(b, nan=NODATA), x0, y0, 2, name[1] + ", 2 m area average")


main(sys.argv[1])
