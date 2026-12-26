"""Raster helpers and the winter surface: snow fill off-piste, grooming inside pistes, horizon blending."""
import gzip

import numpy as np
from affine import Affine
from rasterio.features import rasterize
from scipy.ndimage import distance_transform_edt, gaussian_filter, grey_closing, map_coordinates


class Grid:
    def __init__(self, x0, z0, cell, cols, rows):
        self.x0, self.z0, self.cell, self.cols, self.rows = float(x0), float(z0), float(cell), int(cols), int(rows)
        self.shape = (self.rows, self.cols)
        self.transform = Affine(cell, 0, x0 - cell / 2, 0, cell, z0 - cell / 2)

    def meta(self):
        return dict(cols=self.cols, rows=self.rows, cell=self.cell, x0=self.x0, z0=self.z0)

    def xs(self):
        return self.x0 + self.cell * np.arange(self.cols)

    def zs(self):
        return self.z0 + self.cell * np.arange(self.rows)

    def sample(self, a, x, z, order=1):
        c = [(np.asarray(z, float) - self.z0) / self.cell, (np.asarray(x, float) - self.x0) / self.cell]
        return map_coordinates(a, c, order=order, mode="nearest", prefilter=False)

    def raster(self, shapes, touched=False):
        shapes = [s for s in shapes if s is not None and not s.is_empty]
        if not shapes:
            return np.zeros(self.shape, bool)
        return rasterize(shapes, self.shape, transform=self.transform, all_touched=touched, dtype=np.uint8).astype(bool)

    def border_distance(self):
        x, z = self.xs(), self.zs()
        dx = np.minimum(x - x[0], x[-1] - x)
        dz = np.minimum(z - z[0], z[-1] - z)
        return np.minimum(dx[None, :], dz[:, None])


def smoothstep(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def slope_deg(h, cell, sigma):
    gz, gx = np.gradient(gaussian_filter(h, sigma / cell), cell)
    return np.degrees(np.arctan(np.hypot(gx, gz)))


def winter_surface(dtm, cell):
    """Snowpack on bare ground. Hollows fill up to about 1.2 m, boulders and path edges are rounded,
    ground steeper than about 43 degrees sheds the snow and keeps its shape."""
    slope = slope_deg(dtm, cell, 5.0)
    hold = 1 - smoothstep((slope - 34) / 9)
    r = int(round(5 / cell))
    yy, xx = np.mgrid[-r : r + 1, -r : r + 1]
    closed = grey_closing(dtm, footprint=(xx * xx + yy * yy) <= r * r + 1)
    mean = gaussian_filter(dtm, 4.0 / cell)
    # Fill to the closing, and to the local mean where the ground lies below it.
    fill = np.maximum(0.7 * (closed - dtm), 0.8 * (mean - dtm))
    fill = 1.2 * np.tanh(np.maximum(fill, 0) / 1.2)
    h = dtm + fill * hold
    soft = gaussian_filter(h, 2.6 / cell)
    cut = np.clip(soft - h, -0.8, 0.8)
    return h + cut * hold, slope


def oriented_fit(h, w, cx, cz, ux, uz, sigma, reach, step, cell):
    """Weighted local straight-line fit through each cell along (ux, uz); returns the fitted height and weight sum.
    cx, cz: fractional column and row. Straight-line fits leave a plane untouched, unlike a plain blur."""
    s0 = np.zeros(cx.shape)
    s1 = s0.copy()
    s2 = s0.copy()
    t0 = s0.copy()
    t1 = s0.copy()
    base = map_coordinates(h, [cz, cx], order=1, mode="nearest")
    for d in np.arange(-reach, reach + 1e-6, step):
        c = [cz + uz * d / cell, cx + ux * d / cell]
        g = np.exp(-0.5 * (d / sigma) ** 2) * map_coordinates(w, c, order=1, mode="constant")
        v = map_coordinates(h, c, order=1, mode="nearest") - base
        s0 += g
        s1 += g * d
        s2 += g * d * d
        t0 += g * v
        t1 += g * d * v
    det = s0 * s2 - s1 * s1
    ok = (s0 > 0.4) & (det > 1e-2 * np.maximum(s0, 1e-9) ** 2 * sigma**2)
    fit = np.where(ok, (s2 * t0 - s1 * t1) / np.where(ok, det, 1), 0.0)
    return base + fit, ok, s0


def groom(h, grid, sdf, ang, cross, along_sigma, cross_sigma):
    """Level pistes across the fall line. sdf: metres to the piste edge, positive inside; ang: run direction, atan2(z, x);
    cross: corridors of roads, paths and railways that must not be felt; along_sigma, cross_sigma: smoothing lengths, metres."""
    cell = grid.cell
    zone = sdf > -8
    jj, ii = np.nonzero(zone)
    cx, cz = ii.astype(float), jj.astype(float)
    dx, dz = np.cos(ang[zone]), np.sin(ang[zone])
    inside = smoothstep((sdf + 8) / 6).astype(np.float32)
    out = h.astype(np.float64).copy()

    # 1. Bridge crossing roads and embankments with the slope above and below them.
    bridged = 0
    cr = cross[zone]
    if cr.any():
        free = np.where(cross, 0.0, 1.0).astype(np.float32)
        for sigma, reach in ((9.0, 26.0), (16.0, 46.0)):
            sel = cross[zone] if sigma == 9.0 else todo
            a, ok, s0 = oriented_fit(out, free, cx[sel], cz[sel], dx[sel], dz[sel], sigma, reach, 2.0, cell)
            tmp = out[jj[sel], ii[sel]]
            tmp[ok] = a[ok]
            bridged += int(ok.sum())
            out[jj[sel], ii[sel]] = tmp
            todo = sel.copy()
            todo[np.nonzero(sel)[0][ok]] = False
            if not todo.any():
                break
    # 2. Across, then along the run, twice.
    for shrink in (1.0, 0.78):
        for v in np.unique(cross_sigma[zone]):
            m = cross_sigma[zone] == v
            sig_c = shrink * float(v)
            a, ok, _ = oriented_fit(out, inside, cx[m], cz[m], -dz[m], dx[m], sig_c, 2.2 * sig_c, min(2.0, sig_c / 2), cell)
            cur = out[jj[m], ii[m]]
            out[jj[m], ii[m]] = np.where(ok, a, cur)
        for v in np.unique(along_sigma[zone]):
            m = along_sigma[zone] == v
            s = float(v)
            a, ok, _ = oriented_fit(out, inside, cx[m], cz[m], dx[m], dz[m], s, 2.4 * s, max(1.0, s / 2.5), cell)
            cur = out[jj[m], ii[m]]
            out[jj[m], ii[m]] = np.where(ok, a, cur)
    w = smoothstep((sdf + 7) / 7)
    res = h + (out - h) * w
    # Soften the joint without touching the groomed inside.
    ring = np.exp(-(((sdf + 4) / 4) ** 2))
    res = res + (gaussian_filter(res, 1.2) - res) * ring
    return res, bridged


def signed_distance(mask, cell):
    return (distance_transform_edt(mask) - distance_transform_edt(~mask)) * cell


def bspline_eval(a, grid, x, z):
    """Uniform cubic B-spline with the samples as control points, as src/world/terrain.ts evaluates it."""
    c = [(np.asarray(z, float) - grid.z0) / grid.cell, (np.asarray(x, float) - grid.x0) / grid.cell]
    return map_coordinates(a.astype(np.float64), c, order=3, mode="nearest", prefilter=False)


def horizon(core, grid, glo, fgrid, forest_far, blend=1200.0):
    """Shift the coarse surface model onto the core datum and make it follow the core inside and near the core."""
    n = int(round((grid.cols - 1) * grid.cell / fgrid.cell)) + 1
    m = int(round((grid.rows - 1) * grid.cell / fgrid.cell)) + 1
    i0 = int(round((grid.x0 - fgrid.x0) / fgrid.cell))
    j0 = int(round((grid.z0 - fgrid.z0) / fgrid.cell))
    assert abs(fgrid.x0 + i0 * fgrid.cell - grid.x0) < 1e-6 and abs(fgrid.z0 + j0 * fgrid.cell - grid.z0) < 1e-6
    k = int(round(fgrid.cell / grid.cell))
    smooth = gaussian_filter(core, 14.0 / grid.cell)[::k, ::k]
    assert smooth.shape == (m, n), (smooth.shape, m, n)
    diff = smooth - glo[j0 : j0 + m, i0 : i0 + n]
    open_ = ~forest_far
    offset = float(np.median(diff[open_])) if open_.sum() > 500 else float(np.median(diff))
    stats = dict(offset=offset, spread=float(np.percentile(np.abs(diff[open_] - offset), 68)))
    corr = np.full(glo.shape, np.nan)
    corr[j0 : j0 + m, i0 : i0 + n] = diff
    bad = np.isnan(corr)
    dist, idx = distance_transform_edt(bad, return_indices=True)
    near = corr[tuple(idx)]
    # The nearest-border value alone would draw stripes away from the core; widen the average with distance.
    d = dist * fgrid.cell
    s1 = gaussian_filter(near, 2.0)
    s2 = gaussian_filter(near, 6.0)
    ext = near + (s1 - near) * smoothstep(d / 120) + (s2 - s1) * smoothstep((d - 120) / 500)
    out = glo + offset + (ext - offset) * (1 - smoothstep(d / blend))
    out[j0 : j0 + m, i0 : i0 + n] = smooth
    return out, stats


# ------------------------------------------------------------------ encoding


def gz(b):
    return gzip.compress(b, 9, mtime=0)


def pack_heights(mm):
    v = mm.astype(np.int64)
    p = np.zeros((v.shape[0] + 1, v.shape[1] + 1), np.int64)
    p[1:, 1:] = v
    r = p[1:, 1:] - p[1:, :-1] - p[:-1, 1:] + p[:-1, :-1]
    zz = (r << 1) ^ (r >> 63)
    assert zz.min() >= 0 and zz.max() < 1 << 24, zz.max()
    return gz(b"".join(((zz >> s) & 255).astype(np.uint8).tobytes() for s in (0, 8, 16)))


def pack_bytes(a):
    a = a.astype(np.uint8)
    d = a.copy()
    d[:, 1:] = a[:, 1:] - a[:, :-1]
    return gz(d.tobytes())


def tree_order(x, z, grid):
    """Trees of one 64 m tile stand together in the file, which compresses better."""
    xi, zi = np.round((x - grid.x0) * 10).astype(int), np.round((z - grid.z0) * 10).astype(int)
    return np.lexsort((xi, xi // 640, zi // 640))


def pack_trees(x, z, h, seed, grid):
    xi = np.round((x - grid.x0) * 10).astype(int)
    zi = np.round((z - grid.z0) * 10).astype(int)
    assert xi.min() >= 0 and zi.min() >= 0 and xi.max() < 65536 and zi.max() < 65536
    o = tree_order(x, z, grid)
    xi, zi = xi[o], zi[o]
    hi = np.clip(np.round(h[o] / 0.2), 1, 255).astype(int)
    planes = [xi & 255, xi >> 8, zi & 255, zi >> 8, hi, seed[o]]
    return gz(b"".join(p.astype(np.uint8).tobytes() for p in planes))
