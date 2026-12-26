"""Acceptance checks: summit altitude, tile seams, comparison with Copernicus GLO-30, hillshade images.

usage: python -I verify.py <dmr5|dmp1>
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import remote
import rasterio
from rasterio.warp import Resampling, reproject, transform, transform_bounds

GLO = ("https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_N48_00_E019_00_DEM/"
       "Copernicus_DSM_COG_10_N48_00_E019_00_DEM.tif")


# Positions and heights from OpenStreetMap, except the first: the coordinates given in the task.
PEAKS = [("Chopok (task coordinates)", 19.5914, 48.9434, 2024), ("Chopok", 19.5927162, 48.9430096, 2024),
         ("Ďumbier", 19.6402664, 48.9363995, 2046), ("Dereše", 19.5728044, 48.9405315, 2004),
         ("Konské", 19.6058390, 48.9414289, 1889), ("Krúpova hoľa", 19.6307158, 48.9390401, 1922),
         ("Krakova hoľa", 19.6328395, 48.9846089, 1752), ("Tanečnica", 19.6322731, 48.9676921, 1681),
         ("Konský grúň", 19.5997323, 48.9501587, 1771), ("Pálenica", 19.5795474, 48.9170756, 1653)]


def shade(a, res, az=315, alt=40):
    gy, gx = np.gradient(a, res)
    sl, asp = np.arctan(np.hypot(gx, gy)), np.arctan2(gy, -gx)
    z, s = np.radians(90 - alt), np.radians(90 - az)
    return np.clip(np.cos(z) * np.cos(sl) + np.sin(z) * np.sin(sl) * np.cos(s - asp), 0, 1)


def png(path, h):
    v = (np.nan_to_num(h) * 255).astype(np.uint8)
    with rasterio.open(path, "w", driver="PNG", width=v.shape[1], height=v.shape[0], count=1, dtype="uint8") as d:
        d.write(v, 1)


def seams(a):
    """Median and 99th percentile of the second difference across tile edges and inside tiles."""
    for name, m in (("vertical edges", a), ("horizontal edges", a.T)):
        d2 = np.abs((m[:, 2:-1] - m[:, 1:-2]) - (m[:, 1:-2] - m[:, :-3] + m[:, 3:] - m[:, 2:-1]) / 2)
        step = np.abs(m[:, 2:-1] - m[:, 1:-2])
        edge = (np.arange(m.shape[1] - 3) + 2) % 128 == 0
        e, i = step[:, edge], step[:, ~edge]
        ec, ic = d2[:, edge], d2[:, ~edge]
        print(f"  {name}: step median {np.nanmedian(e):.4f} at edges, {np.nanmedian(i):.4f} inside; "
              f"curvature median {np.nanmedian(ec):.4f} / {np.nanmedian(ic):.4f}, p99 {np.nanpercentile(ec, 99):.3f} / {np.nanpercentile(ic, 99):.3f}")
        # one bad tile would stand out against its neighbours
        rows = m.shape[0] // 128
        per = np.nanmedian(ec[:rows * 128].reshape(rows, 128, -1), 1)
        inner = np.nanmedian(ic[:rows * 128].reshape(rows, 128, -1), (1, 2))[:, None]
        print(f"  worst single tile edge {np.nanmax(per):.3f} m, worst ratio to the inside of its row {np.nanmax(per / inner):.2f}")


def main(key):
    with rasterio.open(os.path.join(remote.DATA, f"{key}_1m.tif")) as d:
        a, t, crs, b = d.read(1, masked=True).filled(np.nan), d.transform, d.crs, d.bounds
    print("CRS", crs, "bounds", tuple(b), "geographic", [round(v, 5) for v in transform_bounds(crs, "EPSG:4326", *b)])
    print("range", np.nanmin(a), np.nanmax(a), "empty cells", int(np.isnan(a).sum()))
    lon, lat = np.meshgrid(np.linspace(19.545, 19.645, 60), np.linspace(48.915, 48.985, 60))
    x, y = map(np.array, transform("EPSG:4326", crs, lon.ravel(), lat.ravel()))
    print("target window inside", bool(((x > b.left) & (x < b.right) & (y > b.bottom) & (y < b.top)).all()))

    def near(lo, la, r):
        (px,), (py,) = transform("EPSG:4326", crs, [lo], [la])
        c, ro = int(px - b.left), int(b.top - py)
        yy, xx = np.mgrid[ro - r:ro + r + 1, c - r:c + r + 1]
        w = np.where(np.hypot(yy - ro, xx - c) <= r, a[yy, xx], np.nan)
        i = np.unravel_index(np.nanargmax(w), w.shape)
        return float(np.nanmax(w)), float(np.hypot(i[0] - r, i[1] - r))

    for name, lo, la, h in PEAKS:
        v, dist = near(lo, la, 60)
        print(f"{name}: maximum within 60 m = {v:.2f} m at {dist:.0f} m from the point, reference {h}, difference {v - h:+.2f}")
    seams(a)

    gdir = os.path.join(remote.DATA, "glo30")
    os.makedirs(gdir, exist_ok=True)
    g = os.path.join(gdir, "window.tif")
    if not os.path.exists(g):
        # The original is a cloud-optimised GeoTIFF: only the blocks under the window are transferred.
        with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_TIMEOUT=60, GDAL_HTTP_MAX_RETRY=4), rasterio.open(GLO) as d:
            w = d.window(19.52, 48.90, 19.67, 49.00).round_offsets().round_lengths()
            prof = dict(driver="GTiff", width=w.width, height=w.height, count=1, dtype="float32", crs=d.crs,
                        transform=d.window_transform(w))
            data = d.read(1, window=w)
        with rasterio.open(g, "w", **prof) as o:
            o.write(data, 1)
    # Compare on the GLO-30 grid, with the 1 m model averaged to its cells.
    with rasterio.open(g) as d:
        ref, rt, rcrs = d.read(1).astype(np.float64), d.transform, d.crs
    lid = np.full(ref.shape, np.nan)
    reproject(a.astype(np.float64), lid, src_transform=t, src_crs=crs, dst_transform=rt, dst_crs=rcrs,
              src_nodata=np.nan, dst_nodata=np.nan, resampling=Resampling.average)
    gy, gx = np.gradient(lid, 30.9, 20.3)
    slope = np.degrees(np.arctan(np.hypot(gx, gy)))
    ok = np.isfinite(lid) & np.isfinite(slope)
    ok[:2] = ok[-2:] = False
    ok[:, :2] = ok[:, -2:] = False
    for name, m in (("all cells", ok), ("above 1700 m, treeless", ok & (lid > 1700)),
                    ("above 1700 m, slope under 20 deg", ok & (lid > 1700) & (slope < 20))):
        d = ref[m] - lid[m]
        print(f"GLO-30 minus model, {name}: n {m.sum()}, median {np.median(d):+.2f} m, median abs {np.median(abs(d)):.2f} m, "
              f"p95 abs {np.percentile(abs(d), 95):.2f} m, correlation {np.corrcoef(ref[m], lid[m])[0, 1]:.6f}")
    best = []
    m = ok & (lid > 1700)
    for dy in range(-2, 3):
        for dx in range(-2, 3):
            s = np.roll(ref, (dy, dx), (0, 1))
            best.append((np.std((s - lid)[m]), dy, dx))
    print("best alignment (std, row shift, column shift)", min(best), "at zero", [q[0] for q in best if q[1:] == (0, 0)])
    k = 6
    s = a[:a.shape[0] // k * k, :a.shape[1] // k * k].reshape(a.shape[0] // k, k, a.shape[1] // k, k).mean((1, 3))
    png(os.path.join(remote.DATA, f"{key}_hillshade.png"), shade(s, k))
    (px,), (py,) = transform("EPSG:4326", crs, [19.5927162], [48.9430096])
    c, r = int(px - b.left), int(b.top - py)
    png(os.path.join(remote.DATA, f"{key}_hillshade_detail.png"), shade(a[r - 1300:r + 100, c - 700:c + 700], 1))
    print("downloaded so far", remote.downloaded() / 1e6, "MB")


main(sys.argv[1])
