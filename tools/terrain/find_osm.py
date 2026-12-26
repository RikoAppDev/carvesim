"""List named OSM features whose tags match a regular expression. Usage: find_osm.py <resort> <regex>"""
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import RESORTS  # noqa: E402
from osm import Osm  # noqa: E402

rid, rx = sys.argv[1], re.compile(sys.argv[2], re.I)
o = Osm(rid, RESORTS[rid])
for i, t in o.nodes.items():
    s = " ".join(f"{k}={v}" for k, v in t.items())
    if rx.search(s):
        print("N", i, "(%.0f,%.0f)" % o.pos[i], s[:260])
for w in o.ways.values():
    s = " ".join(f"{k}={v}" for k, v in w["tags"].items())
    if rx.search(s):
        c = w["xy"].mean(0)
        print("W", w["id"], "(%.0f,%.0f)" % (c[0], c[1]), len(w["ids"]), s[:260])
for r in o.rels.values():
    s = " ".join(f"{k}={v}" for k, v in r.get("tags", {}).items())
    if rx.search(s):
        print("R", r["id"], len(r["members"]), s[:260])
