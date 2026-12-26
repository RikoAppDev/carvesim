"""Fallback for Overpass outages: read the same area from the OSM editing API in small boxes, one at a time.
Writes data-src/osm/<resort>/all.json with raw nodes, ways and relations. Usage: fetch_osm_api.py <resort>"""
import gzip
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import RESORTS, SRC  # noqa: E402
from geo import from_local  # noqa: E402

API = "https://api.openstreetmap.org/api/0.6"
MARGIN = 500.0


def get(url):
    for attempt in range(20):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "skier-terrain-pipeline/1.0", "Accept": "application/json", "Accept-Encoding": "gzip"})
            with urllib.request.urlopen(req, timeout=90) as r:
                raw = r.read()
                return json.loads(gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw)
        except urllib.error.HTTPError as e:
            if e.code in (400, 404, 410):
                return None
            print("  retry", e, flush=True)
        except Exception as e:  # noqa: BLE001
            print("  retry", e, flush=True)
        time.sleep(min(30, 4 + 4 * attempt))
    raise SystemExit("OSM API failed: " + url)


def main(rid):
    cfg = RESORTS[rid]
    hx, hz = (h + MARGIN for h in cfg["half"])
    lon, lat = from_local(cfg)([-hx, hx, -hx, hx], [-hz, -hz, hz, hz])
    w, e, s, n = min(lon), max(lon), min(lat), max(lat)
    out = SRC / "osm" / rid
    cache = out / "tiles"
    cache.mkdir(parents=True, exist_ok=True)
    els = {}

    def box(w, s, e, n, depth):
        name = f"{w:.5f}_{s:.5f}_{e:.5f}_{n:.5f}.json"
        path = cache / name
        if path.exists():
            data = json.loads(path.read_text())
        else:
            data = get(f"{API}/map.json?bbox={w:.5f},{s:.5f},{e:.5f},{n:.5f}")
            path.write_text(json.dumps(data))
        if data is None:
            assert depth < 5
            mx, my = (w + e) / 2, (s + n) / 2
            for b in ((w, s, mx, my), (mx, s, e, my), (w, my, mx, n), (mx, my, e, n)):
                box(*b, depth + 1)
            return
        for el in data["elements"]:
            els[(el["type"], el["id"])] = el
        print(rid, name, len(data["elements"]), flush=True)

    k = 3
    for a in range(k):
        for b in range(k):
            box(w + (e - w) * a / k, s + (n - s) * b / k, w + (e - w) * (a + 1) / k, s + (n - s) * (b + 1) / k, 0)
    # Multipolygons may have members outside the boxes; complete those that matter.
    for key, el in list(els.items()):
        t = el.get("tags", {})
        if key[0] != "relation" or t.get("type") not in ("multipolygon", "route", "site"):
            continue
        if not (t.get("natural") in ("wood", "water", "glacier") or t.get("landuse") == "forest" or "building" in t or "piste:type" in t):
            continue
        if all((m["type"], m["ref"]) in els for m in el["members"] if m["type"] == "way"):
            continue
        path = cache / f"rel_{key[1]}.json"
        if not path.exists():
            path.write_text(json.dumps(get(f"{API}/relation/{key[1]}/full.json")))
        full = json.loads(path.read_text())
        for f in (full or {"elements": []})["elements"]:
            els.setdefault((f["type"], f["id"]), f)
        print(rid, "relation", key[1], t.get("name"), flush=True)
    (out / "all.json").write_text(json.dumps(list(els.values())))
    print(rid, "elements", len(els))


main(sys.argv[1])
