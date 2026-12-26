"""Second look at suspicious tile edges and peaks, and a check of the 2 m product.

usage: python -I outliers.py <dmr5|dmp1>
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import rasterio
import remote
from rasterio.warp import Resampling, reproject, transform

key = sys.argv[1]
with rasterio.open(os.path.join(remote.DATA, f"{key}_1m.tif")) as d:
    a, b, crs, t = d.read(1).astype(np.float64), d.bounds, d.crs, d.transform
with rasterio.open(os.path.join(remote.DATA, f"{key}_2m.tif")) as d:
    h = d.read(1)
    print("2 m file:", d.shape, d.dtypes, "cell", d.res, "nodata", d.nodata, d.crs, "tiled", d.profile["tiled"], d.compression.value,
          "same bounds", d.bounds == b, "empty", int((h == d.nodata).sum()), d.tags())
    print("  largest difference from the 2 x 2 mean of the 1 m file",
          float(np.abs(h - a.reshape(a.shape[0] // 2, 2, -1, 2).mean((1, 3))).max()))

for name, m in (("vertical", a), ("horizontal", a.T)):
  curv = np.abs(np.diff(m, 2, axis=1))  # curv[:, i] is centred on column i + 1
  rows, cols = m.shape[0] // 128, m.shape[1] // 128 - 1
  seg = curv[:rows * 128].reshape(rows, 128, -1)
  for shift, what in ((0, "tile edges"), (32, "control, quarter"), (64, "control, middle"), (96, "control, three quarters")):
    at = np.arange(1, cols) * 128 - 1 + shift  # shift 0 is centred on the first column of a tile
    edge = np.median((seg[:, :, at] + seg[:, :, at - 1]) / 2, 1)
    near = np.stack([np.median((seg[:, :, at + s] + seg[:, :, at + s - 1]) / 2, 1) for s in range(-10, 11) if abs(s) > 2])
    ratio = edge / np.maximum(near.max(0), 0.02)
    print(f"{name} {what}: {ratio.size}, rougher than every parallel line within 10 m: {(ratio > 1).mean():.3%} "
          f"(expected by chance {1 / 17:.3%}), worst ratio {ratio.max():.2f}, edges over 1.5: {(ratio > 1.5).sum()}")

with rasterio.open(os.path.join(remote.DATA, "glo30", "window.tif")) as d:
    ref, rt, rcrs = d.read(1), d.transform, d.crs
lid = np.full(ref.shape, np.nan)
reproject(a, lid, src_transform=t, src_crs=crs, dst_transform=rt, dst_crs=rcrs, src_nodata=np.nan, dst_nodata=np.nan,
          resampling=Resampling.average)
for name, lo, la in (("Chopok", 19.5927162, 48.9430096), ("Dereše", 19.5728044, 48.9405315), ("Krúpova hoľa", 19.6307158, 48.9390401),
                     ("Konský grúň", 19.5997323, 48.9501587), ("Ďumbier", 19.6402664, 48.9363995)):
    c, r = map(int, ~rt * (lo, la))
    s = np.s_[r - 1:r + 2, c - 1:c + 2]
    print(f"{name}: 3 x 3 cell mean GLO-30 {ref[s].mean():.1f} m, model {lid[s].mean():.1f} m, difference {ref[s].mean() - lid[s].mean():+.1f}")
