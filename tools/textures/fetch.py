"""Download Poly Haven (CC0) maps into data-src/render/<asset>/."""
import json
import pathlib
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[2] / "data-src" / "render"
UA = {"User-Agent": "skier-build/1.0"}
JOBS = {
    "fir_tree_01": [("twig_diff", "2k", "png"), ("twig_alpha", "2k", "png"), ("twig_nor_gl", "2k", "png"), ("bark_diff", "1k", "jpg"), ("bark_nor_gl", "1k", "jpg")],
    "rock_face_03": [("Diffuse", "1k", "jpg"), ("nor_gl", "1k", "jpg"), ("Displacement", "1k", "jpg")],
    "rock_face": [("Diffuse", "1k", "jpg"), ("nor_gl", "1k", "jpg"), ("Displacement", "1k", "jpg")],
    "marble_cliff_03": [("Diffuse", "1k", "jpg"), ("nor_gl", "1k", "jpg"), ("Displacement", "1k", "jpg")],
    "cliff_side": [("Diffuse", "1k", "jpg"), ("nor_gl", "1k", "jpg"), ("Displacement", "1k", "jpg")],
    "aerial_rocks_02": [("Diffuse", "1k", "jpg"), ("nor_gl", "1k", "jpg"), ("Displacement", "1k", "jpg")],
}


def get(url):
    return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60).read()


for asset, maps in JOBS.items():
    out = ROOT / asset
    out.mkdir(parents=True, exist_ok=True)
    listing = json.loads(get(f"https://api.polyhaven.com/files/{asset}"))
    for name, res, fmt in maps:
        if name not in listing:
            print(asset, "has no", name, "only", list(listing)[:12])
            continue
        url = listing[name][res][fmt]["url"]
        dst = out / url.rsplit("/", 1)[1]
        if not dst.exists():
            dst.write_bytes(get(url))
        print(asset, dst.name, dst.stat().st_size // 1024, "KB")
