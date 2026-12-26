"""Print the pistes, lifts, courses, places and spawns of a built resort. Usage: list_meta.py <resort> [section ...]"""
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import OUT, WORK  # noqa: E402

d = WORK / sys.argv[1] / "out"
d = d if d.exists() else OUT / sys.argv[1]
m = json.loads((d / "meta.json").read_text())
want = sys.argv[2:] or ["pistes", "lifts", "courses", "places", "spawns"]
for p in m["pistes"] if "pistes" in want else []:
    L = np.array(p["line"]).reshape(-1, 2)
    s = np.hypot(*np.diff(L, axis=0).T)
    print(f"{p['id']:34s} {p['name'][:34]:34s} {p.get('ref', ''):6s} {p['difficulty']:12s} {'groomed' if p['groomed'] else 'WILD':7s} w{p['width']:<5} L{p['length']:<7} drop {p['drop']:<6} ({L[0][0]:.0f},{L[0][1]:.0f})>({L[-1][0]:.0f},{L[-1][1]:.0f}) maxstep {s.max():.0f}")
for l in m["lifts"] if "lifts" in want else []:
    print(l["id"], l["name"], l["type"], "points", len(l["line"]) // 2, l["seats"], l.get("capacity"), l["speed"], l["line"][:2], l["line"][-2:])
for c in m["courses"] if "courses" in want else []:
    print(c["id"], c["discipline"], c["length"], c["drop"], c["sections"])
for p in m["places"] if "places" in want else []:
    print(p)
for p in m["spawns"] if "spawns" in want else []:
    print(p)
