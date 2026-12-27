"""Pistes, lifts, buildings, trees and places from OSM and the canopy height model."""
import heapq
import math
import re
import unicodedata

import numpy as np
from scipy.ndimage import gaussian_filter, gaussian_filter1d, maximum_filter, uniform_filter
from scipy.spatial import cKDTree
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import substring, unary_union

WIDTH = dict(novice=42.0, easy=40.0, intermediate=35.0, advanced=30.0, expert=28.0, freeride=30.0)


def slug(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-") or "x"


def length(p):
    return float(np.hypot(*np.diff(p, axis=0).T).sum())


def resample(p, step, smooth=0.0):
    """Evenly spaced points on a polyline; the ends stay fixed."""
    p = np.asarray(p, float)
    keep = np.concatenate([[True], np.hypot(*np.diff(p, axis=0).T) > 1e-6])
    p = p[keep]
    s = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(p, axis=0).T))])
    n = max(2, int(round(s[-1] / 2)) + 1)
    t = np.linspace(0, s[-1], n)
    q = np.column_stack([np.interp(t, s, p[:, 0]), np.interp(t, s, p[:, 1])])
    if smooth > 0 and n > 5:
        sg = smooth / (s[-1] / (n - 1))
        # Odd reflection about the ends keeps both end points where they are.
        r = min(n - 1, int(4 * sg) + 1)
        ext = np.vstack([2 * q[0] - q[r:0:-1], q, 2 * q[-1] - q[-2 : -r - 2 : -1]])
        q = gaussian_filter1d(ext, sg, axis=0)[r : r + n]
    s = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(q, axis=0).T))])
    n = max(2, int(round(s[-1] / step)) + 1)
    t = np.linspace(0, s[-1], n)
    return np.column_stack([np.interp(t, s, q[:, 0]), np.interp(t, s, q[:, 1])])


def tag(t, *keys):
    for k in keys:
        if t.get(k):
            return t[k].strip()
    return ""


# -------------------------------------------------------------------- pistes


def is_run(t):
    return (
        t.get("piste:type") in ("downhill", "connection")
        and not any(k.startswith(("disused:", "abandoned:", "proposed:", "razed:")) and "piste" in k for k in t)
        and t.get("piste:abandoned") != "yes"
        and t.get("planned") != "yes"
    )


def is_groomed(t):
    d = t.get("piste:difficulty", "")
    g = t.get("piste:grooming", "")
    if g in ("backcountry", "mogul", "no") or d in ("freeride", "extreme"):
        return False
    return True


def difficulty(t):
    d = t.get("piste:difficulty", "")
    return {"extreme": "freeride"}.get(d, d) if d in ("novice", "easy", "intermediate", "advanced", "expert", "freeride", "extreme") else "intermediate"


def piste_pieces(osm, alt):
    """Mapped lines oriented downhill, and mapped outline polygons."""
    pieces, skip = [], set()
    for r in osm.rels.values():
        t = r.get("tags", {})
        if t.get("type") == "multipolygon" and t.get("piste:type"):
            skip.update(m["ref"] for m in r["members"] if m["type"] == "way")
    routes = {}
    for r in osm.rels.values():
        t = r.get("tags", {})
        if t.get("route") in ("piste", "ski") and is_run(t):
            for m in r["members"]:
                if m["type"] == "way":
                    routes.setdefault(m["ref"], t)
    for w in osm.ways.values():
        t = dict(w["tags"])
        rt = routes.get(w["id"])
        if rt and t.get("piste:type", "downhill") == "downhill":
            for k in ("name", "ref", "piste:name", "piste:ref", "piste:difficulty", "piste:grooming", "piste:type"):
                if rt.get(k) and not t.get(k):
                    t[k] = rt[k]
        if not is_run(t) or w["ids"][0] == w["ids"][-1] or t.get("area") == "yes" or (w["id"] in skip and "piste:type" not in w["tags"]):
            continue
        p = w["xy"]
        ha, hb = alt(*p[0]), alt(*p[-1])
        if hb - ha > 2.0:
            p = p[::-1]
        ref, name = tag(t, "piste:ref", "ref"), tag(t, "piste:name", "name")
        if name.isdigit():
            ref, name = ref or name, ""
        pieces.append(dict(xy=p, ref=ref, name=name, diff=difficulty(t), groomed=is_groomed(t), id=w["id"], minor=t.get("piste:type") == "connection"))
    areas = [(p, t) for p, t in osm.polygons(lambda t: is_run(t) and t.get("piste:type") == "downhill")]
    return pieces, areas


def compatible(a, b):
    if a["groomed"] != b["groomed"]:
        return False
    if a["ref"] and b["ref"] and a["ref"] != b["ref"]:
        return False
    if a["name"] and b["name"] and a["name"] != b["name"]:
        return False
    if not (a["ref"] or a["name"]) or not (b["ref"] or b["name"]):
        return not (a["ref"] or a["name"] or b["ref"] or b["name"]) and a["diff"] == b["diff"]
    return bool(a["ref"] and b["ref"]) or bool(a["name"] and b["name"])


def chain(pieces):
    """Join pieces of the same run where one ends at the start of the next; take the straightest continuation."""
    cand = []
    for i, a in enumerate(pieces):
        da = a["xy"][-1] - a["xy"][-min(3, len(a["xy"]))]
        for j, b in enumerate(pieces):
            if i == j or np.hypot(*(a["xy"][-1] - b["xy"][0])) > 6 or not compatible(a, b):
                continue
            db = b["xy"][min(2, len(b["xy"]) - 1)] - b["xy"][0]
            c = float(da @ db / (np.hypot(*da) * np.hypot(*db) + 1e-9))
            if c > -0.3:
                cand.append((-c - (0.2 if a["name"] == b["name"] else 0) - min(length(b["xy"]), 500) / 2500, i, j))
    nxt, prv = {}, {}

    def root(i):
        while i in prv:
            i = prv[i]
        return i

    for _, i, j in sorted(cand):
        if i in nxt or j in prv or root(i) == j:
            continue
        nxt[i], prv[j] = j, i
    out = []
    for i in range(len(pieces)):
        if i in prv:
            continue
        run = [i]
        while run[-1] in nxt:
            run.append(nxt[run[-1]])
        ps = [pieces[k] for k in run]
        big = max(ps, key=lambda p: length(p["xy"]))
        named = max(ps, key=lambda p: (bool(p["name"]), length(p["xy"])))
        by = {}
        for p in ps:
            by[p["diff"]] = by.get(p["diff"], 0) + length(p["xy"])
        out.append(dict(xy=np.vstack([p["xy"] for p in ps]), ref=next((p["ref"] for p in ps if p["ref"]), ""), name=named["name"],
                        diff=max(by, key=by.get), groomed=big["groomed"], ids=[p["id"] for p in ps]))
    return out


def clip_line(xy, region):
    """Longest part of the line inside a polygon."""
    g = LineString(xy).intersection(region)
    parts = [g] if g.geom_type == "LineString" else [p for p in getattr(g, "geoms", []) if p.geom_type == "LineString"]
    parts = [p for p in parts if p.length > 1]
    return np.array(max(parts, key=lambda p: p.length).coords) if parts else None


def detour(xy, zones, trim=80.0):
    """Lead a line around no-go polygons along the shorter side; an end that lies inside one starts at its edge."""
    line = LineString(xy)
    n = 0
    for z in zones:
        if not z.intersects(line):
            continue
        z = Polygon(z.exterior)
        out = line.difference(z)
        parts = [q for q in getattr(out, "geoms", [out]) if q.length > 0.5]
        if not parts:
            continue
        n += 1
        at = sorted((line.project(Point(q.coords[0])), line.project(Point(q.coords[-1]))) for q in parts)
        if at[0][0] > trim or line.length - at[-1][1] > trim:
            continue
        ring = z.exterior
        pts = []
        for k, (u, v) in enumerate(at):
            pts += list(substring(line, u, v).coords)
            if k + 1 < len(at):
                a, b = ring.project(line.interpolate(v)), ring.project(line.interpolate(at[k + 1][0]))
                fwd = substring(ring, a, b) if a < b else LineString([*substring(ring, a, ring.length).coords, *substring(ring, 0, b).coords])
                back = substring(ring, b, a) if b < a else LineString([*substring(ring, b, ring.length).coords, *substring(ring, 0, a).coords])
                pts += list(fwd.coords) if fwd.length <= back.length else list(back.coords)[::-1]
        # In dense villages a loop around several houses would be worse than a tight squeeze.
        if LineString(pts).length < line.length + 50:
            line = LineString(pts)
    return np.array(line.coords), n


def shortcut(xy, a, b, most=150.0):
    """Leave out the part of a line between two points on it, where the map leads it into a dead end."""
    line = LineString(xy)
    if max(line.distance(Point(a)), line.distance(Point(b))) > 4:
        return xy
    u, v = sorted((line.project(Point(a)), line.project(Point(b))))
    if v - u > most:
        return xy
    return resample(np.vstack([substring(line, 0, u).coords, substring(line, v, line.length).coords]), 5.0, 4.0)


def centre(xy, sample, reach=12.0):
    """Shift a line sideways towards the middle of the piste where it was drawn along the edge.
    sample(x, z): distance to the piste edge."""
    if len(xy) < 5:
        return xy
    t = np.gradient(xy, axis=0)
    t /= np.hypot(*t.T)[:, None] + 1e-9
    nrm = np.column_stack([-t[:, 1], t[:, 0]])
    off = np.arange(-reach, reach + 0.1, 1.0)
    v = np.stack([np.minimum(sample(xy[:, 0] + o * nrm[:, 0], xy[:, 1] + o * nrm[:, 1]), 12.0) - 0.08 * abs(o) for o in off])
    best = off[np.argmax(v, axis=0)]
    fine = sample(xy[:, 0], xy[:, 1]) > 7.0
    best[fine] = 0
    k = np.arange(len(xy))
    best *= np.clip(np.minimum(k, k[::-1]) / 3, 0, 1)
    best = gaussian_filter1d(best, 1.5, mode="nearest")
    return resample(xy + nrm * best[:, None], 10.0, 6.0)


# --------------------------------------------------------------------- lifts

LIFTS = {
    # OSM value: type, seats, speed m/s, pylon spacing m
    "cable_car": ("cable_car", 80, 9.0, 0),
    "gondola": ("gondola", 8, 6.0, 130),
    "mixed_lift": ("gondola", 8, 5.0, 110),
    "chair_lift": ("chair_lift", 4, 5.0, 90),
    "drag_lift": ("drag_lift", 1, 3.0, 65),
    "t-bar": ("drag_lift", 2, 3.0, 65),
    "j-bar": ("drag_lift", 1, 3.0, 65),
    "platter": ("drag_lift", 1, 3.0, 65),
    "rope_tow": ("drag_lift", 1, 1.5, 25),
    "magic_carpet": ("magic_carpet", 1, 0.7, 0),
}


def number(s):
    m = re.search(r"\d+(\.\d+)?", str(s or "").replace(",", "."))
    return float(m.group()) if m else None


def minutes(s):
    if not s:
        return None
    m = re.fullmatch(r"(?:(\d+):)?(\d+):(\d+)", s.strip())
    if m:
        a, b, c = m.groups()
        return (int(a or 0) * 60 + int(b) + int(c) / 60) if a else (int(b) * 60 + int(c) if int(b) == 0 else int(b) + int(c) / 60)
    return number(s)


def build_lifts(osm, alt, core_box, drop_ids=(), overrides=None):
    segs = []
    for w in osm.ways.values():
        t = w["tags"]
        a = t.get("aerialway")
        if a not in LIFTS or w["id"] in drop_ids or w["ids"][0] == w["ids"][-1]:
            continue
        if t.get("planned") == "yes" or t.get("access") == "no" and not t.get("name") or t.get("usage") == "freight":
            continue
        if any(k.startswith(("disused:", "abandoned:")) and "aerialway" in k for k in t):
            continue
        segs.append(dict(w=w, ids=list(w["ids"]), t=t, a=a))
    # A rope drawn as several ways without a station between them is one lift.
    joined = True
    while joined:
        joined = False
        for i, a in enumerate(segs):
            for b in segs[i + 1 :]:
                if a["a"] != b["a"] or (a["t"].get("name") != b["t"].get("name")):
                    continue
                for x, y in ((a, b), (b, a)):
                    for xi in (x["ids"], x["ids"][::-1]):
                        for yi in (y["ids"], y["ids"][::-1]):
                            if xi[-1] != yi[0]:
                                continue
                            u = np.subtract(osm.pos[xi[-1]], osm.pos[xi[0]])
                            v = np.subtract(osm.pos[yi[-1]], osm.pos[yi[0]])
                            short = min(np.hypot(*u), np.hypot(*v)) < 60
                            c = u @ v / (np.hypot(*u) * np.hypot(*v) + 1e-9)
                            if short and c > 0.7 or c > 0.995:
                                a["ids"] = xi + yi[1:]
                                a["t"] = {**b["t"], **a["t"]}
                                segs.remove(b)
                                joined = True
                                break
                        if joined:
                            break
                    if joined:
                        break
                if joined:
                    break
            if joined:
                break
    out, info = [], []
    for s in segs:
        t = s["t"]
        kind, seats, speed, spacing = LIFTS[s["a"]]
        ids = s["ids"]
        p = np.array([osm.pos[i] for i in ids])
        if alt(*p[0]) > alt(*p[-1]):
            ids, p = ids[::-1], p[::-1]
        inside = LineString(p).intersection(core_box).length / LineString(p).length
        ends = core_box.contains(Point(p[0])) + core_box.contains(Point(p[-1]))
        L = length(p)
        if ends == 0 or inside < 0.25 or L < 35:
            continue
        rise = float(alt(*p[-1]) - alt(*p[0]))
        L3 = math.hypot(L, rise)
        seats = int(number(t.get("aerialway:occupancy")) or seats)
        det = t.get("aerialway:detachable")
        if kind == "chair_lift":
            speed = 5.0 if det == "yes" or (det != "no" and (seats >= 6 or t.get("aerialway:bubble") == "yes")) else 2.5
        dur = minutes(t.get("aerialway:duration"))
        src = "typical"
        if dur:
            v = L3 / (dur * 60)
            lo, hi = dict(chair_lift=(1.8, 6), gondola=(3.5, 8), cable_car=(4, 12), drag_lift=(1.5, 4.5), magic_carpet=(0.4, 1.5))[kind]
            # Chairs run at 2.5 m/s fixed or about 5 m/s detachable; the tag is rounded to minutes.
            if lo <= v <= hi:
                speed, src = round(min(v, 10.0), 1), "duration tag"
        pyl = [k for k in range(1, len(ids) - 1) if osm.nodes.get(ids[k], {}).get("aerialway") == "pylon"]
        if spacing and len(pyl) >= 0.35 * L / spacing or (kind == "cable_car" and pyl):
            line, how = p[[0, *pyl, len(p) - 1]], "mapped"
        elif spacing:
            n = max(1, round(L / spacing))
            q = resample(p, L / n)
            line, how = q, "typical spacing"
        elif kind == "cable_car":
            line, how = cable_pylons(p, alt), "clearance"
        else:
            line, how = p[[0, -1]], "none"
        name = tag(t, "name", "aerialway:name", "ref") or dict(drag_lift="Ski tow").get(kind) or kind.replace("_", " ").title()
        cap = number(t.get("aerialway:capacity"))
        l = dict(id=slug(name), name=name, type=kind, line=line, seats=seats, speed=speed)
        if cap and cap > 50:
            l["capacity"] = int(cap)
        l.update((overrides or {}).get(name, {}))
        out.append(l)
        info.append((name, kind, round(L), round(rise), len(line) - 2, how, l["speed"], src))
    return out, info


def cable_pylons(p, alt):
    """Towers only where the straight rope would come closer than 15 m to the ground."""
    L = length(p)
    q = resample(p, 10.0)
    h = np.array([alt(*c) for c in q])
    keep = [0, len(q) - 1]
    while len(keep) < 7:
        s = np.arange(len(q))
        top = np.interp(s, keep, [h[k] + (18 if 0 < k < len(q) - 1 else 6) for k in keep])
        gap = top - h
        gap[[max(0, min(len(q) - 1, k + d)) for k in keep for d in range(-12, 13)]] = 99
        k = int(np.argmin(gap))
        if gap[k] > 12:
            break
        keep = sorted(keep + [k])
    return q[keep]


def rail_lift(osm, spec, alt):
    """Shortest track between two points through the mapped railway."""
    graph = {}
    for w in osm.ways.values():
        if w["tags"].get("railway") in ("narrow_gauge", "funicular", "rack") and w["tags"].get("gauge", spec.get("gauge")) == spec.get("gauge", w["tags"].get("gauge")):
            for a, b in zip(w["ids"], w["ids"][1:]):
                d = math.dist(osm.pos[a], osm.pos[b])
                graph.setdefault(a, []).append((b, d))
                graph.setdefault(b, []).append((a, d))
    comp = {}
    for n in graph:
        if n not in comp:
            stack = [n]
            comp[n] = n
            while stack:
                for m, _ in graph[stack.pop()]:
                    if m not in comp:
                        comp[m] = n
                        stack.append(m)
    best = {}
    for n in graph:
        e = best.setdefault(comp[n], [1e9, None, 1e9, None])
        for k, q in ((0, spec["start"]), (2, spec["end"])):
            d = math.dist(osm.pos[n], q)
            if d < e[k]:
                e[k], e[k + 1] = d, n
    _, a, _, b = min(best.values(), key=lambda e: e[0] + e[2])
    dist, prev, heap = {a: 0.0}, {}, [(0.0, a)]
    while heap:
        d, n = heapq.heappop(heap)
        if n == b:
            break
        if d > dist[n]:
            continue
        for m, e in graph[n]:
            if d + e < dist.get(m, 1e18):
                dist[m], prev[m] = d + e, n
                heapq.heappush(heap, (d + e, m))
    path = [b]
    while path[-1] != a:
        path.append(prev[path[-1]])
    p = np.array([osm.pos[i] for i in path[::-1]])
    if alt(*p[0]) > alt(*p[-1]):
        p = p[::-1]
    p = np.array(LineString(resample(p, 10, 6)).simplify(0.8).coords)
    return dict(id=slug(spec["name"]), name=spec["name"], type="funicular", line=p, seats=spec["seats"], speed=spec["speed"])


# ----------------------------------------------------------------- buildings


def building_kind(t, area):
    b = t.get("building", "yes")
    if b in ("church", "chapel", "cathedral") or t.get("amenity") == "place_of_worship":
        return "church"
    if t.get("aerialway") == "station" or b in ("train_station", "transportation", "station") or t.get("public_transport") == "station" or t.get("railway") == "station":
        return "station"
    if b == "hotel" or t.get("tourism") in ("hotel", "guest_house", "hostel", "apartment"):
        return "hotel"
    if t.get("tourism") in ("alpine_hut", "wilderness_hut") or b in ("hut", "cabin") or t.get("amenity") in ("restaurant", "cafe", "bar", "fast_food"):
        return "hut"
    if b in ("house", "residential", "detached", "chalet", "apartments", "farm", "semidetached_house", "terrace", "bungalow"):
        return "house"
    if b == "yes" and 45 <= area <= 500:
        return "house"
    return "other"


def simplify_poly(p):
    tol = 0.3
    q = p
    while True:
        q = p.simplify(tol)
        if q.geom_type != "Polygon" or q.is_empty:
            q = p.minimum_rotated_rectangle
        if len(q.exterior.coords) - 1 <= 12 or tol > 12:
            break
        tol *= 1.35
    if len(q.exterior.coords) - 1 > 12:
        q = p.minimum_rotated_rectangle
    return q


def build_buildings(osm, core_box, chm, g1, drop=()):
    polys = []
    for p, t in osm.polygons(lambda t: t.get("building", "no") not in ("no", "ruins", "roof", "construction") or t.get("aerialway") == "station" and "building" in t):
        for q in getattr(p, "geoms", [p]):
            if q.area >= 20 and core_box.contains(q) and t.get("location") != "underground" and not str(t.get("layer", "0")).startswith("-"):
                polys.append((Polygon(q.exterior), t))
    polys = [(p, t) for p, t in polys if not any(p.contains(Point(q)) for q in drop)]
    names = {}
    pts = [(osm.pos[i], t) for i, t in osm.nodes.items() if t.get("name") and (t.get("tourism") in ("hotel", "alpine_hut", "guest_house", "hostel") or t.get("amenity") in ("restaurant", "place_of_worship", "bar", "cafe") or t.get("railway") in ("station", "halt") or t.get("aerialway") == "station")]
    if polys and pts:
        tree = cKDTree([p.representative_point().coords[0] for p, _ in polys])
        for xy, t in pts:
            for k in tree.query_ball_point(xy, 60):
                if polys[k][0].buffer(1).contains(Point(xy)):
                    names.setdefault(k, t)
                    break
    out = []
    for k, (p, t) in enumerate(polys):
        t = {**names.get(k, {}), **t}
        s = simplify_poly(p)
        if not s.is_valid or s.area < 20:
            continue
        inner = s.buffer(-1.0)
        inner = s if inner.is_empty else inner
        x0, z0, x1, z1 = inner.bounds
        h = None
        if chm is not None:
            i0, i1 = int((x0 - g1.x0)), int((x1 - g1.x0)) + 2
            j0, j1 = int((z0 - g1.z0)), int((z1 - g1.z0)) + 2
            win = chm[max(j0, 0) : j1, max(i0, 0) : i1]
            zz, xx = np.mgrid[max(j0, 0) : max(j0, 0) + win.shape[0], max(i0, 0) : max(i0, 0) + win.shape[1]]
            from shapely import contains_xy

            m = contains_xy(inner, xx + g1.x0, zz + g1.z0) & np.isfinite(win)
            if m.sum() >= 4:
                # Along the eaves the roof is lowest; the 25th percentile skips gaps next to the wall.
                h = float(np.percentile(win[m], 25))
        lv = number(t.get("building:levels"))
        if h is None or h < 1.8:
            h = 2.7 * lv + 0.6 if lv else (5.0 if s.area > 60 else 3.0)
        kind = building_kind(t, s.area)
        h = min(max(h, 2.2), 45.0)
        b = dict(poly=np.array(s.exterior.coords)[:-1], height=round(h, 1), kind=kind)
        if t.get("name"):
            b["name"] = t["name"]
        out.append(b)
    return out


def clip_stations(buildings, stations):
    """Remove the ground of the lift stations from the footprints: the game puts its own station there.
    What is left of a larger house stays, a station hut disappears."""
    out, cut, gone = [], 0, 0
    zones = []
    for s in stations:
        half, back, front = (6, 6, 8) if s["type"] == "magic_carpet" else (14, 14, 14) if s["type"] == "drag_lift" else (14, 14, 24)
        (x, z), u = s["pos"], s["into"]
        n = np.array([-u[1], u[0]])
        zones.append(Polygon([(x, z) + u * a + n * b for a, b in ((-back, -half), (front, -half), (front, half), (-back, half))]))
    for b in buildings:
        p = Polygon(b["poly"])
        q = p
        for z in zones:
            if q.intersects(z):
                q = q.difference(z)
        if q.equals(p):
            out.append(b)
            continue
        q = max(getattr(q, "geoms", [q]), key=lambda g: g.area) if not q.is_empty else q
        q = simplify_poly(Polygon(q.exterior)) if q.area > 1 else q
        if q.area < 60 or q.area < 0.35 * p.area or not q.is_valid or any(q.intersection(z).area > 4 for z in zones):
            gone += 1
            continue
        cut += 1
        out.append({**b, "poly": np.array(q.exterior.coords)[:-1]})
    return out, cut, gone


# --------------------------------------------------------------------- trees


def detect_trees(chm, veg):
    """Local maxima of the 1 m canopy height model; the search window grows with height like a spruce crown."""
    c = np.where(veg, np.nan_to_num(chm), 0).astype(np.float32)
    c = gaussian_filter(c, 0.7)
    top = np.zeros(c.shape, bool)
    for lo, hi, r in ((2.5, 8, 1), (8, 15, 1.5), (15, 23, 2.3), (23, 60, 3.0)):
        k = int(math.ceil(r))
        yy, xx = np.mgrid[-k : k + 1, -k : k + 1]
        m = maximum_filter(c, footprint=xx * xx + yy * yy <= r * r + 0.01)
        top |= (c >= m) & (c >= lo) & (c < hi)
    j, i = np.nonzero(top)
    raw = maximum_filter(np.where(veg, np.nan_to_num(chm), 0), 3)
    return i, j, raw[j, i]


def mean_canopy(chm, forest, sigma):
    """Mean height of the canopy inside forest, gaps included."""
    w = gaussian_filter(forest.astype(np.float32), sigma)
    c = gaussian_filter(np.where(forest, np.nan_to_num(chm), 0).astype(np.float32), sigma)
    return np.where(forest, c / np.maximum(w, 1e-3), 0)
