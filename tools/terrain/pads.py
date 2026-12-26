"""Level groomed ground around lift stations, and the way from there to the nearest run."""
import math

import numpy as np
from scipy.cluster.hierarchy import fcluster, linkage
from shapely.geometry import LineString, Point

import features as F
import surface as S

RADIUS = 14.0
FLAT = 12.0
BLEND = (10.0, 30.0)
REACH = 60.0
PLATFORM = 44.0
MAX_SLOPE = math.tan(math.radians(3.6))


def stations(lifts, play):
    """Both ends of every lift that is not a railway. into: unit vector along the line, away from the station."""
    out, outside = [], []
    for l in lifts:
        if l["type"] == "funicular":
            continue
        p = np.asarray(l["line"], float)
        for top in (False, True):
            a, b = (p[-1], p[0]) if top else (p[0], p[-1])
            s = dict(lift=l["name"], type=l["type"], top=top, pos=a, into=(b - a) / np.hypot(*(b - a)))
            (out if play.contains(Point(a)) else outside).append(s)
    return out, outside


def connect(stat, runs, houses, sdf_at, alt):
    """Straight way from each station to a groomed run nearby, going down from a top station and down to a bottom one."""
    P = np.vstack([F.resample(r["xy"], 4.0) for r in runs if r["groomed"]])
    H = alt(P[:, 0], P[:, 1])
    solid = [h.buffer(5.5) for h in getattr(houses, "geoms", [houses]) if not h.is_empty]
    linked, lone = 0, []
    for s in stat:
        s["way"] = None
        x, z = s["pos"]
        if sdf_at(np.array([x]), np.array([z]))[0] > 6:
            continue
        h0 = alt(np.array([x]), np.array([z]))[0]
        d = np.hypot(P[:, 0] - x, P[:, 1] - z)
        k = np.nonzero(d < REACH + 25)[0]
        wrong = np.maximum(0, H[k] - h0 - 0.5) if s["top"] else np.maximum(0, h0 - H[k] - 0.5)
        near = [h for h in solid if h.distance(Point(x, z)) < 110]
        for c in k[np.argsort(d[k] + 6 * wrong)][:60]:
            line = LineString([(x, z), P[c]])
            t = np.linspace(0, 1, 40)[:, None]
            q = np.array([x, z]) * (1 - t) + P[c] * t
            gap = (sdf_at(q[:, 0], q[:, 1]) < 0).mean() * line.length
            if gap <= REACH and not any(line.intersects(h) for h in near):
                s["way"] = q if line.length > 6 else None
                linked += line.length > 6
                break
        else:
            lone.append((s["lift"], "top" if s["top"] else "bottom"))
    return linked, lone


def widen(sdf, stat, houses, grid, xs, zs):
    for s in stat:
        x, z = s["pos"]
        if s["way"] is None:
            c = np.array([[x, z]])
        else:
            c = s["way"]
        lo, hi = c.min(0) - 40, c.max(0) + 40
        i0, i1 = (int(max(0, min(grid.cols, (v - grid.x0) / grid.cell))) for v in (lo[0], hi[0]))
        j0, j1 = (int(max(0, min(grid.rows, (v - grid.z0) / grid.cell))) for v in (lo[1], hi[1]))
        w = np.s_[j0:j1, i0:i1]
        X, Z = xs[w], zs[w]
        d = RADIUS - np.hypot(X - x, Z - z)
        if len(c) > 1:
            u = c[-1] - c[0]
            t = np.clip(((X - x) * u[0] + (Z - z) * u[1]) / (u @ u), 0, 1)
            d = np.maximum(d, 5.0 - np.hypot(X - x - t * u[0], Z - z - t * u[1]))
        sdf[w] = np.maximum(sdf[w], d)
    walls = grid.raster([h.buffer(1.0) for h in getattr(houses, "geoms", [houses]) if not h.is_empty])
    sdf[walls] = np.minimum(sdf[walls], -1.0)
    return sdf


def guide_lines(stat):
    """Run direction on the pads: along the lift at the bottom, along the way out at the top."""
    out = []
    for s in stat:
        u = s["into"]
        if s["top"] and s["way"] is not None:
            v = s["way"][-1] - s["way"][0]
            u = v / np.hypot(*v)
        out.append((np.array([s["pos"] - u * RADIUS, s["pos"], s["pos"] + u * RADIUS]), RADIUS))
        if s["way"] is not None:
            out.append((s["way"], 5.0))
    return out


def track_bed(h, line, sdf, grid, xs, zs):
    """Cutting for a railway and a nearly level platform at both of its ends. Runs that cross it keep their snow."""
    from scipy.ndimage import gaussian_filter1d
    from scipy.spatial import cKDTree

    q = F.resample(line, 2.0)
    s = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(q, axis=0).T))])
    bed = gaussian_filter1d(grid.sample(h, q[:, 0], q[:, 1]), 10.0, mode="nearest")
    end = np.minimum(s, s[-1] - s)
    for near in (s < s[-1] / 2, s >= s[-1] / 2):
        mid = near & (end < PLATFORM)
        k, e = np.polyfit(s[mid], bed[mid], 1)
        c = s[mid].mean()
        flat = k * c + e + np.clip(k, -MAX_SLOPE, MAX_SLOPE) * (s - c)
        w = 1 - S.smoothstep((end - PLATFORM) / 40.0)
        bed = np.where(near, bed + (flat - bed) * w, bed)
    lo, hi = q.min(0) - 26, q.max(0) + 26
    i0, i1 = (int(max(0, min(grid.cols, (v - grid.x0) / grid.cell))) for v in (lo[0], hi[0]))
    j0, j1 = (int(max(0, min(grid.rows, (v - grid.z0) / grid.cell))) for v in (lo[1], hi[1]))
    w = np.s_[j0:j1, i0:i1]
    d, k = cKDTree(q).query(np.column_stack([xs[w].ravel(), zs[w].ravel()]))
    d, k = d.reshape(xs[w].shape), k.reshape(xs[w].shape)
    platform = 1 - S.smoothstep((end[k] - PLATFORM) / 10.0)
    off = bed[k] - h[w]
    v = 1 - S.smoothstep((d - 3.5 - 5.0 * platform) / (6.0 + 8.0 * platform))
    v *= 1 - S.smoothstep((sdf[w] + 6.0) / 6.0)
    out = h.copy()
    out[w] += np.where(off < 0, off, off * platform) * v
    return out


def level(h, stat, courses, grid, xs, zs):
    """Neighbouring stations share one plane. The given race lines keep their profile."""
    P = np.array([s["pos"] for s in stat])
    group = fcluster(linkage(P, "single"), 2 * FLAT, "distance") if len(P) > 1 else np.ones(1, int)
    num, den, cover = (np.zeros(grid.shape) for _ in range(3))
    for g in np.unique(group):
        Q = P[group == g]
        lo, hi = Q.min(0) - FLAT - BLEND[1] - 4, Q.max(0) + FLAT + BLEND[1] + 4
        i0, i1 = (int(max(0, min(grid.cols, (v - grid.x0) / grid.cell))) for v in (lo[0], hi[0]))
        j0, j1 = (int(max(0, min(grid.rows, (v - grid.z0) / grid.cell))) for v in (lo[1], hi[1]))
        w = np.s_[j0:j1, i0:i1]
        X, Z = xs[w], zs[w]
        shape = LineString(Q) if len(Q) > 1 else Point(Q[0])
        from shapely import distance, points

        d = distance(points(X, Z), shape if len(Q) < 3 else shape.convex_hull)
        m = d < FLAT
        c = np.array([X[m].mean(), Z[m].mean()])
        A = np.column_stack([X[m] - c[0], Z[m] - c[1], np.ones(m.sum())])
        a, b, e = np.linalg.lstsq(A, h[w][m], rcond=None)[0]
        k = min(1.0, MAX_SLOPE / max(math.hypot(a, b), 1e-9))
        plane = e + k * (a * (X - c[0]) + b * (Z - c[1]))
        # The higher the bank a platform needs on a steep slope, the longer it runs out.
        off = plane - h[w]
        edge = np.abs(off)[(d > FLAT - 2) & (d < FLAT + 2)]
        v = 1 - S.smoothstep((d - FLAT) / np.clip(7 * np.percentile(edge, 90), *BLEND))
        # Beside a summit station the ground falls away as steeply as it really does.
        most = np.where(d < FLAT, np.inf, 4.0 + np.percentile(edge, 75))
        r = v / (1 - v + 1e-6)
        num[w] += r * (h[w] + np.clip(off, -most, most))
        den[w] += r
        cover[w] = np.maximum(cover[w], v)
    for line, half in courses:
        q = F.resample(line, 2.0)
        from scipy.spatial import cKDTree

        j, i = np.nonzero(cover > 0)
        d, _ = cKDTree(q).query(np.column_stack([xs[j, i], zs[j, i]]))
        cover[j, i] *= S.smoothstep((d - half) / 8)
    m = cover > 0
    out = h.copy()
    out[m] += (num[m] / den[m] - h[m]) * cover[m]
    return out, len(np.unique(group))
