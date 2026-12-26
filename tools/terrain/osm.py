"""OpenStreetMap features of one resort in the local frame."""
import json

import numpy as np
from shapely.geometry import LineString, Polygon
from shapely.ops import linemerge, polygonize, unary_union

from config import SRC
from geo import to_local


class Osm:
    def __init__(self, rid, cfg):
        els = json.loads((SRC / "osm" / rid / "all.json").read_text())
        proj = to_local(cfg)
        nodes = [e for e in els if e["type"] == "node"]
        X, Z = proj([n["lon"] for n in nodes], [n["lat"] for n in nodes])
        self.pos = {n["id"]: (x, z) for n, x, z in zip(nodes, X, Z)}
        self.nodes = {n["id"]: n["tags"] for n in nodes if n.get("tags")}
        self.ways = {}
        for e in els:
            if e["type"] == "way":
                ids = [i for i in e["nodes"] if i in self.pos]
                if len(ids) >= 2:
                    self.ways[e["id"]] = dict(id=e["id"], ids=ids, tags=e.get("tags", {}), xy=np.array([self.pos[i] for i in ids]))
        self.rels = {e["id"]: e for e in els if e["type"] == "relation"}

    def way_polygon(self, w):
        if len(w["xy"]) < 4 or w["ids"][0] != w["ids"][-1]:
            return None
        p = Polygon(w["xy"])
        return p if p.is_valid else p.buffer(0)

    def rel_polygon(self, r):
        rings = {"outer": [], "inner": []}
        for m in r["members"]:
            if m["type"] == "way" and m["ref"] in self.ways:
                rings["inner" if m["role"] == "inner" else "outer"].append(LineString(self.ways[m["ref"]]["xy"]))
        polys = {}
        for k, ls in rings.items():
            polys[k] = unary_union([p.buffer(0) for p in polygonize(linemerge(ls) if len(ls) > 1 else ls)]) if ls else None
        if polys["outer"] is None or polys["outer"].is_empty:
            return None
        return polys["outer"].difference(polys["inner"]) if polys["inner"] is not None else polys["outer"]

    def polygons(self, test):
        """(polygon, tags) of every closed way or multipolygon whose tags pass the test."""
        out = []
        for w in self.ways.values():
            if test(w["tags"]):
                p = self.way_polygon(w)
                if p is not None and not p.is_empty:
                    out.append((p, w["tags"]))
        for r in self.rels.values():
            t = r.get("tags", {})
            if t.get("type") in ("multipolygon", "building", "site") and test(t):
                p = self.rel_polygon(r)
                if p is not None and not p.is_empty:
                    out.append((p, t))
        return out
