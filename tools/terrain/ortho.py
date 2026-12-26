"""Swiss orthophoto in the local frame with mapped pistes and our courses on top, to check lines by eye.
Usage: ortho.py <resort> x0 z0 x1 z1 metres_per_pixel name [layer]"""
import io
import json
import sys
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import map_coordinates

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import OUT, RESORTS, SRC, WORK  # noqa: E402
from geo import from_local  # noqa: E402
from osm import Osm  # noqa: E402

rid = sys.argv[1]
x0, z0, x1, z1, mpp = map(float, sys.argv[2:7])
name = sys.argv[7]
layer = sys.argv[8] if len(sys.argv) > 8 else "ch.swisstopo.swissimage"
cfg = RESORTS[rid]
W, H = int((x1 - x0) / mpp), int((z1 - z0) / mpp)
X, Z = np.meshgrid(x0 + (np.arange(W) + 0.5) * mpp, z0 + (np.arange(H) + 0.5) * mpp)
E, N = from_local(cfg, "EPSG:2056")(X, Z)
b = [E.min() - 5, N.min() - 5, E.max() + 5, N.max() + 5]
w, h = int((b[2] - b[0]) / mpp), int((b[3] - b[1]) / mpp)
q = dict(SERVICE="WMS", REQUEST="GetMap", VERSION="1.3.0", LAYERS=layer, STYLES="", CRS="EPSG:2056", BBOX=",".join(f"{v:.1f}" for v in b), WIDTH=w, HEIGHT=h, FORMAT="image/jpeg")
cache = SRC / "swisstopo" / "ortho" / f"{rid}_{name}_{layer}.jpg"
cache.parent.mkdir(parents=True, exist_ok=True)
if not cache.exists():
    req = urllib.request.Request("https://wms.geo.admin.ch/?" + urllib.parse.urlencode(q), headers={"User-Agent": "skier-terrain-pipeline/1.0"})
    cache.write_bytes(urllib.request.urlopen(req, timeout=120).read())
a = np.asarray(Image.open(io.BytesIO(cache.read_bytes())).convert("RGB")).astype(float)
c = [(b[3] - N) / (b[3] - b[1]) * a.shape[0] - 0.5, (E - b[0]) / (b[2] - b[0]) * a.shape[1] - 0.5]
im = Image.fromarray(np.dstack([map_coordinates(a[..., k], c, order=1, mode="nearest") for k in range(3)]).astype(np.uint8))
d = ImageDraw.Draw(im)
s = lambda p: ((p[0] - x0) / mpp, (p[1] - z0) / mpp)  # noqa: E731
for v in Osm(rid, cfg).ways.values():
    if v["tags"].get("piste:type") == "downhill":
        d.line([s(p) for p in v["xy"]], fill=(0, 120, 255), width=1)
m = json.loads(((WORK / rid / "out" if (WORK / rid / "out" / "meta.json").exists() else OUT / rid) / "meta.json").read_text())
for k in m["courses"]:
    d.line([s(p) for p in np.array(k["line"]).reshape(-1, 2)], fill=(255, 230, 0), width=2)
for k in range(0, W, 100):
    d.text((k, 0), f"{x0 + k * mpp:.0f}", fill=(255, 60, 60))
for k in range(0, H, 100):
    d.text((0, k), f"{z0 + k * mpp:.0f}", fill=(255, 60, 60))
im.save(WORK / "shots" / f"{rid}_ortho_{name}.png")
print(im.size, WORK / "shots" / f"{rid}_ortho_{name}.png")
