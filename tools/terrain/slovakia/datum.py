"""Is the WGS84 -> S-JTSK(JTSK03) datum shift applied, and where are the summits in the model?

usage: uv run --no-project --with pyproj --with numpy --with rasterio python -I datum.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import pyproj
import rasterio
import remote
from pyproj.transformer import TransformerGroup
from rasterio.warp import transform

LON, LAT = 19.5927162, 48.9430096  # Chopok in OpenStreetMap
print("rasterio GDAL", rasterio.__gdal_version__, "->", [v[0] for v in transform("EPSG:4326", "EPSG:8353", [LON], [LAT])])
g = TransformerGroup("EPSG:4326", "EPSG:8353", always_xy=True)
for t in g.transformers:
    print("pyproj", [round(v, 2) for v in t.transform(LON, LAT)], "accuracy", t.accuracy, "|", t.description)
print("unavailable", [o.name for o in g.unavailable_operations])
with rasterio.open(os.path.join(remote.DATA, "dmr5_1m.tif")) as d:
    a, b = d.read(1), d.bounds
back = pyproj.Transformer.from_crs("EPSG:8353", "EPSG:4326", always_xy=True)
(x,), (y,) = transform("EPSG:4326", "EPSG:8353", [LON], [LAT])
c, r = int(x - b.left), int(b.top - y)
R = 400
w = a[r - R:r + R, c - R:c + R]
i, j = np.unravel_index(np.argmax(w), w.shape)
sx, sy = b.left + c - R + j + .5, b.top - (r - R + i) - .5
print(f"highest cell within {R} m box: {w.max():.2f} m at E{j - R:+d} m, S{i - R:+d} m of the point, lon/lat", back.transform(sx, sy))
for k in (30, 60, 100, 150, 200, 250, 300, 400):
    yy, xx = np.mgrid[-R:R, -R:R]
    print("  max within", k, "m:", round(float(w[np.hypot(yy, xx) <= k].max()), 2))
i, j = np.unravel_index(np.argmax(a), a.shape)
print("model maximum", a.max(), "at lon/lat", back.transform(b.left + j + .5, b.top - i - .5))
