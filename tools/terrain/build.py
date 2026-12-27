"""Build one resort into public/resorts/<id>/ from the cached sources. Usage: build.py <resort> [--no-install]"""
import json
import math
import shutil
import sys
import time
from pathlib import Path

import numpy as np
from scipy.ndimage import binary_dilation, binary_opening, gaussian_filter, gaussian_filter1d
from scipy.spatial import cKDTree
from shapely.geometry import LineString, Point, box
from shapely.ops import unary_union

sys.path.insert(0, str(Path(__file__).resolve().parent))
import features as F  # noqa: E402
import pads  # noqa: E402
import surface as S  # noqa: E402
from config import CELL, FAR_CELL, FAR_HALF, RESORTS, WORK  # noqa: E402
from curated import CURATED  # noqa: E402
from install import install as put  # noqa: E402
from osm import Osm  # noqa: E402

T0 = time.time()


def log(*a):
    print(f"[{time.time() - T0:5.0f}s]", *a, flush=True)


def stand_height(cur):
    """Mean tree height by altitude: tall spruce in the valley, dwarfed towards the tree line."""
    top = cur.get("tree_line", 1950)
    return lambda y: 4.0 + 21.0 * np.clip((top - y) / 550, 0, 1) ** 0.75


def stand_density(cur):
    top = cur.get("tree_line", 1950)
    return lambda y: 0.12 + 0.68 * np.clip((top - y) / 350, 0, 1) ** 0.8


def heading(dx, dz):
    return round(math.atan2(dx, -dz) % (2 * math.pi), 3)


def flat(p):
    return [round(float(v), 1) for v in np.asarray(p).ravel()]


def along(p):
    return np.concatenate([[0], np.cumsum(np.hypot(*np.diff(p, axis=0).T))])


def course_line(osm, spec):
    """Control points: way ids (int), [x, z] pairs, or (way id, from index, to index)."""
    pts = []
    for c in spec["path"]:
        if isinstance(c, int):
            p = osm.ways[abs(c)]["xy"]
            pts.append(p[::-1] if c < 0 else p)
        elif len(c) == 3:
            pts.append(osm.ways[c[0]]["xy"][c[1] : c[2]])
        else:
            pts.append(np.array([c], float))
    p = np.vstack(pts)
    if "from" in spec:
        L = LineString(p)
        p = np.array(cut(L, L.project(Point(spec["from"])), L.length).coords)
    if "to" in spec:
        L = LineString(p)
        p = np.array(cut(L, 0, L.project(Point(spec["to"]))).coords)
    return F.resample(p, 5.0, spec.get("smooth", 9.0))


def cut(line, a, b):
    from shapely.ops import substring

    return substring(line, a, b)


def line_field(grid, lines, reach):
    """Direction of the nearest line at every cell within reach (radians, undirected) and the cell mask.
    lines: list of (points, priority radius). Lines with a priority radius win inside it."""
    P, A, R = [], [], []
    for p, r in lines:
        q = F.resample(p, 2.0, 10.0)
        t = np.gradient(q, axis=0)
        P.append(q)
        A.append(np.arctan2(t[:, 1], t[:, 0]))
        R.append(np.full(len(q), r))
    P, A, R = np.vstack(P), np.concatenate(A), np.concatenate(R)
    seen = np.zeros(grid.shape, bool)
    ii = np.clip(np.round((P[:, 0] - grid.x0) / grid.cell).astype(int), 0, grid.cols - 1)
    jj = np.clip(np.round((P[:, 1] - grid.z0) / grid.cell).astype(int), 0, grid.rows - 1)
    seen[jj, ii] = True
    from scipy.ndimage import distance_transform_edt

    zone = distance_transform_edt(~seen) * grid.cell <= reach
    j, i = np.nonzero(zone)
    q = np.column_stack([grid.x0 + i * grid.cell, grid.z0 + j * grid.cell])
    d, k = cKDTree(P).query(q, k=12, workers=-1)
    w = np.exp(-((d / (d[:, :1] + 3.0)) ** 2) * 2)
    ang = 0.5 * np.arctan2((w * np.sin(2 * A[k])).sum(1), (w * np.cos(2 * A[k])).sum(1))
    if (R > 0).any():
        pr = R > 0
        dp, kp = cKDTree(P[pr]).query(q, workers=-1)
        hit = dp < R[pr][kp]
        ang[hit] = A[pr][kp[hit]]
    out = np.zeros(grid.shape)
    out[zone] = ang % math.pi
    return out, zone


def off_level(grid, g1, dtm, lines):
    """Cells too far above or below the run beside them to belong to it: cliffs, steep banks, the ground under a bridge."""
    P = np.vstack([F.resample(p, 4.0) for p in lines])
    H = grid.sample(dtm, P[:, 0], P[:, 1])
    xs, zs = np.meshgrid(grid.xs(), grid.zs())
    d, k = cKDTree(P).query(np.column_stack([xs.ravel(), zs.ravel()]), k=10, distance_upper_bound=26.0, workers=-1)
    ok = np.isfinite(d)
    dh = np.abs(np.where(ok, H[np.where(ok, k, 0)], 0) - dtm.ravel()[:, None])
    excess = np.where(ok, dh - (1.5 + 0.6 * np.where(ok, d, 0)), np.inf).min(1).reshape(grid.shape)
    bad = binary_opening((excess > 0) & np.isfinite(excess), iterations=1)
    return grid.sample(gaussian_filter(bad.astype(np.float32), 0.7), *np.meshgrid(g1.xs(), g1.zs())) > 0.5


def corridors(osm, grid):
    """Roads, paths and tracks that cut into the ground, as a raster."""
    half = dict(path=2.5, footway=2.5, steps=2.5, bridleway=2.5, track=4.0, service=4.5, unclassified=5.0, residential=5.0, tertiary=6.0, secondary=7.0)
    shapes = []
    for w in osm.ways.values():
        t = w["tags"]
        if t.get("tunnel") == "yes":
            continue
        r = half.get(t.get("highway"))
        if t.get("railway") in ("narrow_gauge", "rail", "funicular", "rack"):
            r = 8.0
        if t.get("waterway") in ("stream", "ditch", "drain") and t.get("tunnel") != "culvert":
            r = 3.0
        if r:
            shapes.append(LineString(w["xy"]).buffer(r))
    return grid.raster(shapes)


def main(rid, install=True):
    cfg, cur = RESORTS[rid], CURATED[rid]
    work = WORK / rid
    hx, hz = cfg["half"]
    grid = S.Grid(-hx, -hz, CELL, 2 * hx / CELL + 1, 2 * hz / CELL + 1)
    g1 = S.Grid(-hx + 0.5, -hz + 0.5, 1.0, 2 * hx, 2 * hz)
    n = int(FAR_HALF / FAR_CELL)
    fgrid = S.Grid(-n * FAR_CELL, -n * FAR_CELL, FAR_CELL, 2 * n + 1, 2 * n + 1)
    dtm = np.load(work / "dtm.npy").astype(np.float64)
    assert dtm.shape == grid.shape, (dtm.shape, grid.shape)
    glo = np.load(work / "far.npy").astype(np.float64)
    chm = None
    if (work / "dsm1.npy").exists():
        chm = np.load(work / "dsm1.npy") - np.load(work / "dtm1.npy")
        chm[(chm < -3) | (chm > 60)] = np.nan
    osm = Osm(rid, cfg)
    core_box = box(-hx, -hz, hx, hz)
    # Outside this frame the game already mixes in the horizon grid.
    play = core_box.buffer(-130, join_style=2)
    log(rid, "loaded; altitude", round(dtm.min(), 1), round(dtm.max(), 1), "osm ways", len(osm.ways))

    def alt(x, z):
        return float(grid.sample(dtm, [x], [z])[0])

    # ---- lifts
    lifts, linfo = F.build_lifts(osm, alt, core_box, cur.get("drop_lifts", ()), cur.get("lift_overrides"))
    for spec in cur.get("extra_lifts", []):
        w = osm.ways[spec["way"]]
        p = w["xy"]
        ids = w["ids"]
        if alt(*p[0]) > alt(*p[-1]):
            p, ids = p[::-1], ids[::-1]
        k = [0, *[i for i in range(1, len(ids) - 1) if osm.nodes.get(ids[i], {}).get("aerialway") == "pylon"], len(ids) - 1]
        lifts.append(dict(id=F.slug(spec["name"]), name=spec["name"], type=spec["type"], line=p[k], seats=spec["seats"], speed=spec["speed"]))
    for spec in cur.get("rail_lifts", []):
        lifts.append(F.rail_lift(osm, spec, alt))
    for i in linfo:
        log("  lift", i)
    stat, outside = pads.stations(lifts, core_box.buffer(-90, join_style=2))
    log("stations", len(stat), "outside the playable map", [(s["lift"], "top" if s["top"] else "bottom") for s in outside])
    rope = unary_union([LineString(l["line"]).buffer(5 if l["type"] in ("drag_lift", "magic_carpet") else 6.5) for l in lifts])

    # ---- buildings
    buildings = F.build_buildings(osm, core_box, chm, g1, cur.get("drop_buildings", ()))
    buildings, cut_b, gone_b = F.clip_stations(buildings, stat)
    from shapely.geometry import Polygon

    bpoly = unary_union([Polygon(b["poly"]) for b in buildings]) if buildings else box(0, 0, 0, 0).buffer(-1)
    log("buildings", len(buildings), "cut back at stations", cut_b, "replaced by the station", gone_b)

    # ---- pistes
    pieces, areas = F.piste_pieces(osm, alt)
    pieces = [p for p in pieces if p["id"] not in cur.get("drop_ways", ())]
    for p in pieces:
        for k, v in cur.get("way_tags", {}).get(p["id"], {}).items():
            p[k] = v
    runs = F.chain(pieces)
    courses = []
    for spec in cur["courses"]:
        courses.append(dict(spec=spec, line=course_line(osm, spec)))
    wide_berth, close_berth = ([q.buffer(b) for q in getattr(bpoly, "geoms", [bpoly]) if not q.is_empty] for b in (7.0, 4.0))
    moved = 0
    done = []
    for r in runs:
        whole = r["xy"]
        xy = F.clip_line(whole, play)
        if xy is None or len(xy) < 2:
            continue
        r["xy"] = F.resample(xy, 10.0, 8.0)
        r["xy"], m = F.detour(r["xy"], wide_berth)
        moved += m
        if m:
            r["xy"] = F.resample(r["xy"], 5.0, 3.0)
        for a, b in cur.get("shortcuts", ()):
            r["xy"] = F.shortcut(r["xy"], a, b)
        # A stub cut off by the edge of the map is no run.
        if F.length(r["xy"]) < 350 < F.length(whole):
            continue
        r["len"] = F.length(r["xy"])
        done.append(r)
    runs = done
    log("piste pieces", len(pieces), "areas", len(areas), "runs", len(runs), "detours around buildings", moved)

    if chm is not None:
        solid = np.nan_to_num(chm) > 2.5
        solid = binary_opening(solid, iterations=1)
        tall = gaussian_filter(solid.astype(np.float32), 2.0) > 0.45
    else:
        tall = np.zeros(g1.shape, bool)
    roof = g1.raster([bpoly.buffer(2.0)]) if not bpoly.is_empty else np.zeros(g1.shape, bool)
    tall &= ~g1.raster([bpoly.buffer(3), rope.buffer(6)])
    good_areas = [p.intersection(play) for p, t in areas if F.is_groomed(t)]
    outline = unary_union([p.buffer(0) for p in good_areas]) if good_areas else box(0, 0, 0, 0).buffer(-1)
    wide, keep = [], []
    for r in runs:
        if not r["groomed"]:
            continue
        line = LineString(r["xy"])
        rest = line.difference(outline.buffer(2))
        w = F.WIDTH[r["diff"]] if r["len"] > 120 else 16.0
        if not rest.is_empty:
            wide.append(rest.buffer(w / 2))
        keep.append(line.buffer(7.0))
    m1 = g1.raster(wide) & ~tall & ~off_level(grid, g1, dtm, [r["xy"] for r in runs if r["groomed"]])
    m1 = binary_opening(m1, iterations=3)
    m1 |= g1.raster([outline]) | g1.raster(keep)
    for c in courses:
        half = c["spec"].get("half", 14.0)
        m1 |= g1.raster([LineString(c["line"]).buffer(half)]) & ~g1.raster([Point(x, z).buffer(rad) for x, z, rad in c["spec"].get("rocks", [])])
        # Narrow passages between rocks or walls: keep only the corridor along the line.
        for x, z, rad, half, *_ in c["spec"].get("tight", []):
            m1 &= ~(g1.raster([Point(x, z).buffer(rad)]) & ~g1.raster([LineString(c["line"]).buffer(half)]))
    m1 &= ~roof
    m1 = gaussian_filter(m1.astype(np.float32), 2.0) > 0.5
    sd1 = S.signed_distance(m1, 1.0)
    sd1 = gaussian_filter(sd1, 1.5)
    xs, zs = np.meshgrid(grid.xs(), grid.zs())
    sdf = g1.sample(sd1, xs, zs)
    for r in runs:
        if r["groomed"]:
            r["xy"] = F.centre(r["xy"], lambda x, z: grid.sample(sdf, x, z))
            q, m = F.detour(r["xy"], close_berth)
            if m:
                q = F.resample(q, 5.0, 1.0)
            r["xy"] = q
            r["len"] = F.length(q)
    # Between houses and at hairpins the line itself always stays on snow.
    P = np.vstack([F.resample(r["xy"], 1.0) for r in runs if r["groomed"]] + [c["line"] for c in courses])
    d, _ = cKDTree(P).query(np.column_stack([xs.ravel(), zs.ravel()]), distance_upper_bound=4.0, workers=-1)
    sdf = np.maximum(sdf, np.where(np.isfinite(d), 3.5 - d, -np.inf).reshape(grid.shape))
    linked, lone = pads.connect(stat, runs, bpoly, lambda x, z: grid.sample(sdf, x, z), lambda x, z: grid.sample(dtm, x, z))
    sdf = pads.widen(sdf, stat, bpoly, grid, xs, zs)
    log("stations linked to a run", linked, "without a run within reach", lone)
    log("groomed area ha", round((sdf > 0).sum() * CELL**2 / 1e4, 1))

    # ---- winter surface
    lines = [(r["xy"], 0) for r in runs if r["groomed"]] + [(c["line"], c["spec"].get("half", 14.0) + 2) for c in courses] + pads.guide_lines(stat)
    ang, near = line_field(grid, lines, 90.0)
    h, slope = S.winter_surface(dtm, CELL)
    lake = grid.raster([p for p, t in osm.polygons(lambda t: t.get("natural") == "water" and t.get("water") not in ("river", "stream", "canal")) if p.area > 400])
    if lake.any():
        from scipy.ndimage import label

        lab, cnt = label(lake)
        for k in range(1, cnt + 1):
            m = lab == k
            if np.ptp(np.percentile(dtm[m], [10, 90])) > 3:
                lake[m] = False
                continue
            h[m] = np.median(dtm[m]) + 0.4
        w = S.smoothstep(gaussian_filter(lake.astype(float), 2))
        h = h + (gaussian_filter(h, 2.0) - h) * np.clip(4 * w * (1 - w), 0, 1)
    cross = corridors(osm, grid) & near
    sig = np.full(grid.shape, 5.0)
    sig_c = np.full(grid.shape, 9.0)
    for c in courses:
        cs = grid.raster([LineString(c["line"]).buffer(c["spec"].get("half", 14.0))])
        sig[cs] = 4.0
        for x, z, rad in c["spec"].get("jumps_at", []):
            sig[(np.hypot(xs - x, zs - z) < rad) & cs] = 2.2
        for x, z, rad, half, across, lengthwise in c["spec"].get("tight", []):
            m = np.hypot(xs - x, zs - z) < rad
            sig[m], sig_c[m] = lengthwise, across
            cross &= ~m
    for op in cur.get("openings", []):
        # An embankment or bridge the run passes underneath: take the ground from before and behind it.
        cross |= grid.raster([Point(op[0], op[1]).buffer(op[2])])
    sd_g = np.where(near, sdf, -99.0)
    h, bridged = S.groom(h, grid, sd_g, ang, cross, sig, sig_c)
    log("groomed; cells bridged over roads and tracks", bridged)
    for spec in cur.get("rail_lifts", []):
        if spec.get("bed"):
            h = pads.track_bed(h, next(l["line"] for l in lifts if l["name"] == spec["name"]), sdf, grid, xs, zs)
    h, pad_groups = pads.level(h, stat, [(c["line"], c["spec"].get("half", 14.0)) for c in courses if c["spec"]["discipline"] == "DH"], grid, xs, zs)
    log("station pads levelled", pad_groups)

    # ---- horizon
    forest_polys = [p for p, t in osm.polygons(lambda t: t.get("natural") == "wood" or t.get("landuse") == "forest")]
    forest = grid.raster(forest_polys)
    k = int(FAR_CELL / CELL)
    far, fstat = S.horizon(h, grid, glo, fgrid, binary_dilation(forest, iterations=15)[::k, ::k])
    bd = grid.border_distance()
    ring = bd < 60
    fv = S.bspline_eval(far, fgrid, xs[ring], zs[ring])
    w = S.smoothstep(bd[ring] / 60)
    h[ring] = fv + (h[ring] - fv) * w
    log("horizon datum offset", fstat)

    # ---- integer grids
    base = math.floor(min(h.min(), far.min()) / 10) * 10
    core_mm = np.round((h - base) * 1000).astype(np.int64)
    # Wild ground carries centimetre noise anyway; 5 mm steps there save a quarter of the file.
    core_mm = np.where(sdf < -6, np.round(core_mm / 5).astype(np.int64) * 5, core_mm)
    # Beyond the core a decimetre is far below the size of a horizon cell.
    far_mm = np.round((far - base) * 1000).astype(np.int64)
    i0 = int((grid.x0 - fgrid.x0) / FAR_CELL) - 4
    j0 = int((grid.z0 - fgrid.z0) / FAR_CELL) - 4
    i1, j1 = i0 + int(2 * hx / FAR_CELL) + 9, j0 + int(2 * hz / FAR_CELL) + 9
    coarse = np.round(far_mm / 100).astype(np.int64) * 100
    coarse[j0:j1, i0:i1] = far_mm[j0:j1, i0:i1]
    far_mm = coarse
    core = core_mm / 1000.0
    farf = far_mm / 1000.0

    def y(p):
        """Height the game will show (without snow relief)."""
        return S.bspline_eval(core, grid, p[:, 0], p[:, 1])

    # ---- rasters
    dist_b = np.clip(np.round(128 + 4 * sdf), 0, 255).astype(np.uint8)
    dir_b = np.where(near & (sdf > -14), np.round(ang / math.pi * 256).astype(int) % 256, 0).astype(np.uint8)

    # ---- metadata: pistes
    pistes, used = [], {}
    for r in runs:
        p = r["xy"]
        hh = y(p)
        if hh[-1] > hh[0]:
            p, hh = p[::-1], hh[::-1]
        drop = float(hh[0] - hh[-1])
        named = bool(r["name"] or r["ref"])
        if r["len"] < (120 if named else 220) or drop < 6:
            continue
        name = r["name"] or (f"Piste {r['ref']}" if r["ref"] else "Piste")
        pid = F.slug(f"{r['ref']} {r['name']}" if named else f"piste {r['diff']}")
        used[pid] = used.get(pid, 0) + 1
        if used[pid] > 1:
            pid += f"-{used[pid]}"
        width = F.WIDTH[r["diff"]]
        if r["groomed"]:
            width = float(np.clip(2 * np.median(grid.sample(sdf, p[:, 0], p[:, 1])), 10, 90))
        d = dict(id=pid, name=name)
        if r["ref"]:
            d["ref"] = r["ref"]
        L3 = float(np.hypot(np.hypot(*np.diff(p, axis=0).T), np.diff(hh)).sum())
        d.update(difficulty=r["diff"], groomed=bool(r["groomed"]), width=round(width, 1), line=flat(p), length=round(L3, 1), drop=round(drop, 1))
        pistes.append(d)
    pistes.sort(key=lambda d: (not d["groomed"], -d["length"]))

    # ---- metadata: courses
    cmeta = []
    for c in courses:
        sp, p = c["spec"], c["line"]
        fine = F.resample(p, 1.0)
        hh = y(fine)
        s3 = np.concatenate([[0], np.cumsum(np.hypot(np.hypot(*np.diff(fine, axis=0).T), np.diff(hh)))])
        secs = []
        for name, *at in sp["sections"]:
            if len(at) == 2:
                k = int(np.argmin(np.hypot(*(fine - np.array(at)).T)))
            elif at[0] == "start":
                k = 0
            elif at[0] == "finish":
                k = len(fine) - 1
            else:
                k = int(np.argmin(np.abs(hh + base - at[0])))
            secs.append(dict(name=name, at=round(float(s3[k]), 1)))
        d = dict(id=sp["id"], name=sp["name"], discipline=sp["discipline"], line=flat(p), sections=sorted(secs, key=lambda e: e["at"]),
                 length=round(float(s3[-1]), 1), drop=round(float(hh[0] - hh[-1]), 1))
        if sp.get("reference"):
            d["reference"] = sp["reference"]
        cmeta.append(d)
        log("  course", sp["name"], "length", d["length"], "horizontal", round(F.length(fine), 1), "drop", d["drop"], "start", round(hh[0] + 0, 1) + base, "finish", round(hh[-1], 1) + base)

    # ---- trees
    keep_out = g1.raster([rope.buffer(2), bpoly.buffer(2), *[LineString(w["xy"]).buffer(14) for w in osm.ways.values() if w["tags"].get("power") in ("line", "minor_line")],
                          *[LineString(w["xy"]).buffer(5) for w in osm.ways.values() if w["tags"].get("railway") in ("narrow_gauge", "rail")]])
    f1 = g1.raster(forest_polys)
    rng = np.random.default_rng(7)
    line_pts = np.vstack([F.resample(np.array(d["line"]).reshape(-1, 2), 20) for d in pistes] + [F.resample(c["line"], 20) for c in courses])
    if chm is not None:
        sl1 = grid.sample(slope, *np.meshgrid(g1.xs(), g1.zs()))
        veg = (f1 | (sl1 < 45)) & ~keep_out & (sl1 < 58)
        i, j, ht = F.detect_trees(chm, veg)
        tx, tz = g1.x0 + i, g1.z0 + j
        lone = ~f1[j, i]
        # Outside mapped forest accept only shapes that stand free like a tree: not walls, rocks or masts.
        flatness = gaussian_filter(np.nan_to_num(chm), 3.0)[j, i]
        ok = ~(lone & ((ht > 28) | (ht < 3.0) | (sl1[j, i] > 40) | (flatness < 0.12 * ht)))
        inside = grid.sample(sdf, tx, tz) > -1.5
        # Taller than any spruce here: a cliff edge, crane or cable.
        # Above the tree line the two surveys differ by melted ice and rock edges, not by trees.
        ok &= ~inside & (ht <= 48) & (grid.sample(dtm, tx, tz) < cur.get("tree_top", 2150))
        tx, tz, ht = tx[ok].astype(float), tz[ok].astype(float), ht[ok]
        cm = F.mean_canopy(np.where(f1 | (sl1 < 45), np.nan_to_num(chm), 0) * ~g1.raster([bpoly.buffer(3), rope.buffer(4)]), f1, 5.0)
        canopy = g1.sample(cm.astype(np.float32), xs, zs)
        del sl1
    else:
        tx, tz, ht = synthetic_trees(cur, grid, g1, h, slope, f1, sdf, keep_out, rng)
        canopy = gaussian_filter(np.where(forest, stand_height(cur)(h), 0), 3.0) * 0.6
    found = len(tx)
    canopy = np.where((canopy > 1.0) & (sdf < 0), canopy, 0)
    canopy_b = np.clip(np.round(canopy) * 4, 0, 255).astype(np.uint8)
    d, _ = cKDTree(line_pts).query(np.column_stack([tx, tz]), workers=-1)
    limit = cur.get("max_trees", 118000)
    close = d < 150
    p = np.ones(len(tx))
    if len(tx) > limit:
        room = limit - close.sum()
        if room < 0.15 * limit:
            # Too many even near the pistes: thin with distance, small trees first.
            score = rng.random(len(tx)) * (1 + (np.maximum(d, 20) / 60) ** 1.5) / np.clip(ht / 12, 0.5, 1.6)
        else:
            score = np.where(close, 0, 1 + rng.random(len(tx)) * (1 + d / 600) / np.clip(ht / 12, 0.5, 1.6))
        p = score <= np.partition(score, limit)[limit]
        p = p.astype(bool)
        tx, tz, ht = tx[p], tz[p], ht[p]
    m = (np.abs(tx) < hx - 1) & (np.abs(tz) < hz - 1)
    tx, tz, ht = tx[m], tz[m], ht[m]
    log("trees found", found, "within 150 m", int(close.sum()), "kept", len(tx))

    # ---- places and spawns
    places = []
    seen = set()
    for i, t in osm.nodes.items():
        nm = t.get("name")
        pos = osm.pos[i]
        if not nm or not core_box.contains(Point(pos)) or nm in cur.get("drop_places", ()):
            continue
        kind = None
        if t.get("natural") == "peak":
            kind = "peak"
        elif t.get("natural") == "saddle" or t.get("mountain_pass") == "yes":
            kind = "pass"
        elif t.get("place") in ("village", "town", "hamlet", "suburb"):
            kind = "village"
        elif t.get("tourism") in ("alpine_hut", "wilderness_hut") or (t.get("amenity") == "restaurant" and alt(*pos) > cur.get("hut_min_altitude", 1e9)):
            kind = "hut"
        if kind and (nm, kind) not in seen:
            seen.add((nm, kind))
            ele = F.number(t.get("ele"))
            places.append(dict(name=nm, x=round(pos[0], 1), z=round(pos[1], 1), altitude=round(ele if ele else alt(*pos)), kind=kind))
    for b in buildings:
        if b.get("name") and b["kind"] == "hut" and (b["name"], "hut") not in seen:
            c = b["poly"].mean(0)
            if alt(*c) > cur.get("hut_min_altitude", 1e9):
                seen.add((b["name"], "hut"))
                places.append(dict(name=b["name"], x=round(c[0], 1), z=round(c[1], 1), altitude=round(alt(*c)), kind="hut"))
    for e in cur.get("extra_places", []):
        places = [q for q in places if q["name"] != e[0]]
        places.append(dict(name=e[0], x=e[1], z=e[2], altitude=round(alt(e[1], e[2])), kind=e[3]))

    spawns = []
    for c, d in zip(courses, cmeta):
        q = c["line"]
        spawns.append(dict(name=d["name"], x=round(q[0][0], 1), z=round(q[0][1], 1), heading=heading(*(q[4] - q[0])), kind="race"))
    tops = [(q, np.array(q["line"]).reshape(-1, 2)) for q in pistes if q["groomed"] and q["length"] > 350]
    for nm in cur["spawn_lifts"]:
        l = next((l for l in lifts if l["name"] == nm), None)
        if l is None:
            log("  spawn lift missing", nm)
            continue
        e = np.array(l["line"][-1])
        best = None
        for q, ln in tops:
            dd = np.hypot(*(ln - e).T)
            kk = int(np.argmin(dd))
            if kk > len(ln) - 25:
                continue
            sc = dd[kk] + 0.3 * kk
            if best is None or sc < best[0]:
                best = (sc, q, ln, kk, dd[kk])
        _, q, ln, kk, dd = best
        # Clear of the station itself.
        ka = next((k for k in range(kk, len(ln) - 4) if np.hypot(*(ln[k] - e)) > 26), kk + 1)
        a, b = ln[ka], ln[ka + 3]
        spawns.append(dict(name=nm, x=round(a[0], 1), z=round(a[1], 1), heading=heading(*(b - a)), kind="piste"))
        log("  spawn", nm, "on", q["name"], q.get("ref"), "distance from lift", round(dd))
    for nm, x, z, kind, *hd in cur["spawns"]:
        if hd:
            hdg = hd[0]
        else:
            e = 12.0
            gx = (y(np.array([[x + e, z]])) - y(np.array([[x - e, z]])))[0]
            gz = (y(np.array([[x, z + e]])) - y(np.array([[x, z - e]])))[0]
            hdg = heading(-gx, -gz)
        spawns.append(dict(name=nm, x=x, z=z, heading=hdg, kind=kind))

    # ---- write
    lids = {}
    for l in lifts:
        lids[l["id"]] = lids.get(l["id"], 0) + 1
        if lids[l["id"]] > 1:
            l["id"] += f"-{lids[l['id']]}"
        l["line"] = flat(l["line"])
    for b in buildings:
        b["poly"] = flat(b["poly"])
        # Only mountain huts on the map carry their name; shops and firms do not belong in the game.
        if b.get("name") not in {q["name"] for q in places if q["kind"] == "hut"}:
            b.pop("name", None)
    meta = dict(
        id=rid, name=cfg["name"], country=cfg["country"], region=cfg["region"], lat=cfg["lat"], lon=cfg["lon"],
        baseAltitude=base, minAltitude=round(float(core.min()) + base, 1), maxAltitude=round(float(core.max()) + base, 1),
        core=grid.meta(), far=fgrid.meta(), pistes=pistes, lifts=lifts, buildings=buildings, courses=cmeta,
        places=places, spawns=spawns, attribution=cur["attribution"],
    )
    tmp = work / "out"
    if tmp.exists():
        shutil.rmtree(tmp)
    tmp.mkdir()
    (tmp / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")))
    (tmp / "core.bin").write_bytes(S.pack_heights(core_mm))
    (tmp / "far.bin").write_bytes(S.pack_heights(far_mm))
    (tmp / "pistedist.bin").write_bytes(S.pack_bytes(dist_b))
    (tmp / "pistedir.bin").write_bytes(S.pack_bytes(dir_b))
    (tmp / "canopy.bin").write_bytes(S.pack_bytes(canopy_b))
    seed = rng.integers(0, 256, len(tx))
    (tmp / "trees.bin").write_bytes(S.pack_trees(tx, tz, ht, seed, grid))
    # Reference copies for the decoder check.
    core_mm.astype("<i4").tofile(work / "check_core.i32")
    far_mm.astype("<i4").tofile(work / "check_far.i32")
    dist_b.tofile(work / "check_dist.u8")
    dir_b.tofile(work / "check_dir.u8")
    canopy_b.tofile(work / "check_canopy.u8")
    np.save(work / "check_trees.npy", np.column_stack([tx, tz, ht])[S.tree_order(tx, tz, grid)])
    sizes = {f.name: f.stat().st_size for f in sorted(tmp.iterdir())}
    log("sizes", sizes, "total MB", round(sum(sizes.values()) / 1e6, 2))
    log("pistes", len(pistes), "lifts", len(lifts), "trees", len(tx), "buildings", len(buildings), "courses", len(cmeta), "places", len(places), "spawns", len(spawns))
    if install:
        log("installed", put(rid))


def synthetic_trees(cur, grid, g1, h, slope, f1, sdf, keep_out, rng):
    """Natural stand inside OSM forest polygons when no surface model exists: jittered grid thinned towards the tree line."""
    out = []
    step = cur.get("tree_step", 5.0)
    gx, gz = np.meshgrid(np.arange(grid.x0 + 2, -grid.x0 - 2, step), np.arange(grid.z0 + 2, -grid.z0 - 2, step))
    x = (gx + rng.uniform(-0.48, 0.48, gx.shape) * step).ravel()
    z = (gz + rng.uniform(-0.48, 0.48, gx.shape) * step).ravel()
    i = np.clip((x - g1.x0).round().astype(int), 0, g1.cols - 1)
    j = np.clip((z - g1.z0).round().astype(int), 0, g1.rows - 1)
    y = grid.sample(h, x, z)
    patch = gaussian_filter(rng.standard_normal(grid.shape), 14)
    patch = patch / patch.std()
    top = cur.get("tree_line", 1950)
    dens = stand_density(cur)(y) + 0.18 * grid.sample(patch, x, z)
    ok = f1[j, i] & (grid.sample(sdf, x, z) < -1.5) & ~keep_out[j, i] & (grid.sample(slope, x, z) < 50) & (rng.random(len(x)) < dens) & (y < top)
    x, z, y = x[ok], z[ok], y[ok]
    ht = stand_height(cur)(y) * np.clip(rng.normal(1.0, 0.24, len(y)), 0.35, 1.5)
    return x, z, np.maximum(ht, 1.5)


if __name__ == "__main__":
    main(sys.argv[1], "--no-install" not in sys.argv)
