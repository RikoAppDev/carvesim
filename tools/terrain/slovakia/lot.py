"""Which scanning lots (1st cycle overview from the DMR 5.0 archive) contain the target window.

usage: uv run --no-project --with pyshp --with rasterio python -I lot.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import remote
import shapefile
from rasterio.warp import transform

r = shapefile.Reader(os.path.join(remote.DATA, "dmr5_small", "prehlad_lokalit_lls_1_cyklus"), encoding="utf8")
print([f[0] for f in r.fields[1:]])
pts = [("Chopok", 19.5914, 48.9434), ("SW", 19.545, 48.915), ("SE", 19.645, 48.915), ("NW", 19.545, 48.985), ("NE", 19.645, 48.985)]
for name, lon, lat in pts:
    (x,), (y,) = transform("EPSG:4326", "EPSG:8353", [lon], [lat])
    for sr in r.iterShapeRecords():
        p, parts = sr.shape.points, list(sr.shape.parts) + [len(sr.shape.points)]
        inside = False
        for a, b in zip(parts, parts[1:]):
            for i in range(a, b - 1):
                (x1, y1), (x2, y2) = p[i], p[i + 1]
                if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
                    inside = not inside
        if inside:
            print(name, list(sr.record))
