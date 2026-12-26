"""Print the ski features OSM has for a resort. Usage: inspect_osm.py <resort>"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import RESORTS, WORK  # noqa: E402
from osm import Osm  # noqa: E402

rid = sys.argv[1]
cfg = RESORTS[rid]
o = Osm(rid, cfg)
dtm = WORK / rid / "dtm.npy"
H = np.load(dtm) if dtm.exists() else None
hx, hz = cfg["half"]


def alt(p):
    if H is None:
        return 0
    i, j = int(round((p[0] + hx) / 2)), int(round((p[1] + hz) / 2))
    return H[j, i] if 0 <= i < H.shape[1] and 0 <= j < H.shape[0] else -1


route = {}
for r in o.rels.values():
    t = r.get("tags", {})
    if t.get("route") in ("piste", "ski") or "piste:type" in t:
        print("REL", r["id"], {k: v for k, v in t.items()}, len(r["members"]))
        for m in r["members"]:
            route.setdefault(m["ref"], []).append(t.get("name") or t.get("ref"))
print("PISTES")
for w in sorted(o.ways.values(), key=lambda w: (w["tags"].get("name", ""), w["tags"].get("ref", ""))):
    t = w["tags"]
    if "piste:type" in t:
        a, b = w["xy"][0], w["xy"][-1]
        L = np.hypot(*np.diff(w["xy"], axis=0).T).sum()
        s = " ".join(f"{k.replace('piste:', '')}={v}" for k, v in t.items() if k not in ("source", "piste:lit", "note"))
        print(f"{w['id']} L{L:.0f} ({a[0]:.0f},{a[1]:.0f},{alt(a):.0f})>({b[0]:.0f},{b[1]:.0f},{alt(b):.0f}) {'CLOSED ' if w['ids'][0] == w['ids'][-1] else ''}{s} {route.get(w['id'], '')}")
print("LIFTS")
for w in o.ways.values():
    t = w["tags"]
    if "aerialway" in t or t.get("railway") in ("funicular", "rack", "narrow_gauge", "rail"):
        a, b = w["xy"][0], w["xy"][-1]
        L = np.hypot(*np.diff(w["xy"], axis=0).T).sum()
        py = sum(1 for i in w["ids"] if o.nodes.get(i, {}).get("aerialway") == "pylon")
        s = " ".join(f"{k.replace('aerialway:', '')}={v}" for k, v in t.items() if k not in ("source", "website", "wikidata", "operator", "opening_hours") and not k.startswith("name:"))
        print(f"{w['id']} L{L:.0f} ({a[0]:.0f},{a[1]:.0f},{alt(a):.0f})>({b[0]:.0f},{b[1]:.0f},{alt(b):.0f}) py{py} {s}")
print("PLACES")
for i, t in o.nodes.items():
    if "name" in t and (t.get("natural") in ("peak", "saddle") or "place" in t or "mountain_pass" in t or t.get("tourism") in ("alpine_hut", "hotel") or t.get("railway") in ("station", "halt")):
        p = o.pos[i]
        if abs(p[0]) < hx and abs(p[1]) < hz:
            print(f"{t['name']} ({p[0]:.0f},{p[1]:.0f},{alt(p):.0f}) ele={t.get('ele')} {t.get('natural', '')}{t.get('place', '')}{t.get('tourism', '')}{t.get('railway', '')}")
