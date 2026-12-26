"""Print what a resort contains: resort_summary.py <meta.json>"""
import collections
import json
import math
import sys

m = json.load(open(sys.argv[1]))
print(m["name"], "core", m["core"]["cols"], m["core"]["rows"], m["core"]["cell"])
for l in m["lifts"]:
    p = l["line"]
    n = len(p) // 2
    print(f'  {l["type"]:12} {l["name"][:34]:34} seats {l["seats"]:3} v {l["speed"]} pts {n} len {sum(math.dist(p[i:i+2], p[i+2:i+4]) for i in range(0, len(p) - 2, 2)):.0f} at {p[0]:.0f},{p[1]:.0f}')
print("buildings", len(m["buildings"]), collections.Counter(b["kind"] for b in m["buildings"]))
print("vertices", collections.Counter(len(b["poly"]) // 2 for b in m["buildings"]))
print("pistes", len(m["pistes"]), round(sum(p["length"] for p in m["pistes"]) / 1000, 1), "km")
for p in m["pistes"][:60]:
    print("  ", p.get("ref", "-"), p["name"], p["difficulty"], p["groomed"], p["width"], p["length"])
for c in m["courses"]:
    print("course", c["name"], c["discipline"], c["length"], c["drop"], len(c["line"]) // 2)
for s in m["spawns"]:
    print("spawn", s)
