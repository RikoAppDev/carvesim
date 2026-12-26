"""Download the OpenStreetMap features of one resort through Overpass and cache them. Usage: fetch_osm.py <resort>"""
import gzip
import json
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import RESORTS, SRC  # noqa: E402
from geo import from_local  # noqa: E402

MARGIN = 700.0
SERVERS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]
GROUPS = {
    "ski": """
      way["piste:type"]({b}); relation["piste:type"]({b});
      way["aerialway"]({b}); node["aerialway"]({b});
      way["railway"~"^(funicular|rack|narrow_gauge|rail|light_rail|tram)$"]({b});
      relation["route"="ski"]({b});
      way["sport"~"ski"]({b});""",
    "land": """
      way["natural"="wood"]({b}); way["landuse"="forest"]({b});
      relation["natural"="wood"]({b}); relation["landuse"="forest"]({b});
      way["natural"~"^(water|scrub|glacier|bare_rock|scree|cliff)$"]({b});
      relation["natural"~"^(water|glacier)$"]({b});""",
    "built": """
      way["building"]({b}); relation["building"]({b});
      node["natural"~"^(peak|saddle)$"]({b}); node["mountain_pass"]({b});
      node["place"]({b}); node["tourism"]({b}); node["railway"~"^(station|halt)$"]({b});
      node["amenity"="restaurant"]({b}); node["name"]["natural"]({b}); node["name"]["locality"]({b});""",
}


def fetch(query):
    body = urllib.parse.urlencode({"data": query}).encode()
    for attempt in range(6):
        url = SERVERS[attempt % len(SERVERS)]
        try:
            req = urllib.request.Request(url, body, {"User-Agent": "skier-terrain-pipeline/1.0", "Accept-Encoding": "gzip"})
            with urllib.request.urlopen(req, timeout=100) as r:
                raw = r.read()
                return json.loads(gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw)
        except Exception as e:  # noqa: BLE001
            print("  retry", url, e, flush=True)
            time.sleep(5 + 5 * attempt)
    raise SystemExit("Overpass failed")


def main(rid):
    cfg = RESORTS[rid]
    hx, hz = (h + MARGIN for h in cfg["half"])
    lon, lat = from_local(cfg)([-hx, hx, -hx, hx], [-hz, -hz, hz, hz])
    bbox = f"{min(lat):.5f},{min(lon):.5f},{max(lat):.5f},{max(lon):.5f}"
    out = SRC / "osm" / rid
    out.mkdir(parents=True, exist_ok=True)
    for name, body in GROUPS.items():
        path = out / f"{name}_{bbox.replace(',', '_')}.json"
        if not path.exists():
            data = fetch(f"[out:json][timeout:90];({body.format(b=bbox)});out body geom;")
            path.write_text(json.dumps(data))
        data = json.loads(path.read_text())
        print(rid, name, len(data["elements"]), path.stat().st_size // 1024, "KB", flush=True)
        (out / f"{name}.json").write_text(path.read_text())


main(sys.argv[1])
