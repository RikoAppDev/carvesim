"""Download Poly Haven (CC0) maps into data-src/props/<asset>/ and draw a contact sheet."""
import json
import pathlib
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parents[2] / "data-src" / "props"
UA = {"User-Agent": "skier-build/1.0"}
MAPS = ["Diffuse", "nor_gl", "Rough"]


def get(url):
    for attempt in range(5):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=20).read()
        except OSError:
            if attempt == 4:
                raise
            time.sleep(1 + attempt)


def job(asset):
    out = ROOT / asset
    out.mkdir(parents=True, exist_ok=True)
    listing = json.loads(get(f"https://api.polyhaven.com/files/{asset}"))
    for m in MAPS:
        if m not in listing:
            print(asset, "has no", m)
            continue
        url = listing[m]["1k"]["jpg"]["url"]
        dst = out / f"{m}.jpg"
        if not dst.exists():
            dst.write_bytes(get(url))
    return asset


names = sys.argv[1:]
with ThreadPoolExecutor(3) as ex:
    done = list(ex.map(job, names))
W = 300
cols = 6
sheet = Image.new("RGB", (W * cols, W * ((len(done) + cols - 1) // cols)))
for i, a in enumerate(done):
    im = Image.open(ROOT / a / "Diffuse.jpg").convert("RGB").resize((W, W))
    sheet.paste(im, ((i % cols) * W, (i // cols) * W))
    print(i, a)
sheet.save(ROOT / "sheet.jpg")
