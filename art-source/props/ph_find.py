"""Search the Poly Haven catalogue: ph_find.py <catalogue.json> word [word...]"""
import json
import sys

cat = json.load(open(sys.argv[1]))
for w in sys.argv[2:]:
    hits = [k for k, v in cat.items() if w in k or w in " ".join(v.get("tags", []))]
    print(f"[{w}]", " ".join(sorted(hits)))
