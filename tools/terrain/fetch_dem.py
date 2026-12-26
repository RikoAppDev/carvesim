"""Fetch elevation for one resort into data-src/work/<resort>/ as local-frame grids.

  dtm.npy   bare earth, 2 m, float32, core grid
  dsm1.npy  surface model, 1 m, float32, core extent (cell centres at half-metre offsets)
  dtm1.npy  bare earth on the 1 m grid
  far.npy   Copernicus GLO-30 (EGM2008 heights) on the far grid

Usage: fetch_dem.py <resort> [core|far]
"""
import json
import os
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
os.environ.setdefault("CPL_VSIL_CURL_ALLOWED_EXTENSIONS", ".tif")
os.environ.setdefault("GDAL_HTTP_MAX_RETRY", "5")
os.environ.setdefault("GDAL_HTTP_RETRY_DELAY", "2")
import numpy as np  # noqa: E402
import rasterio  # noqa: E402
from rasterio.enums import Resampling  # noqa: E402
from rasterio.io import MemoryFile  # noqa: E402
from scipy.ndimage import map_coordinates  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import CELL, FAR_CELL, FAR_HALF, RESORTS, SRC, WORK  # noqa: E402
from geo import from_local  # noqa: E402

UA = {"User-Agent": "skier-terrain-pipeline/1.0"}


def get(url, tries=5):
    for a in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            print("  retry", str(e)[:80], url[:120], flush=True)
            time.sleep(3 + 4 * a)
    raise SystemExit("download failed " + url)


def core_axes(cfg, cell):
    hx, hz = cfg["half"]
    n = lambda h: int(round(2 * h / cell)) + 1  # noqa: E731
    return -hx + cell * np.arange(n(hx)), -hz + cell * np.arange(n(hz))


def sample(mosaic, x0, y1, cell, xs, ys, order=1):
    """mosaic: north-up array whose first pixel centre is (x0, y1)."""
    return map_coordinates(mosaic, [(y1 - ys) / cell, (xs - x0) / cell], order=order, mode="nearest", prefilter=order > 1)


def resample(cfg, epsg, mosaic, x0, y1, cell, xs, zs, order):
    f = from_local(cfg, f"EPSG:{epsg}")
    out = np.empty((len(zs), len(xs)), np.float32)
    for a in range(0, len(zs), 256):
        X, Z = np.meshgrid(xs, zs[a : a + 256])
        e, n = f(X, Z)
        out[a : a + 256] = sample(mosaic, x0, y1, cell, e, n, order)
    return out


def native_bounds(cfg, epsg, pad=20):
    hx, hz = cfg["half"]
    t = np.linspace(-1, 1, 21)
    X = np.concatenate([t * hx, t * hx, 0 * t - hx, 0 * t + hx])
    Z = np.concatenate([0 * t - hz, 0 * t + hz, t * hz, t * hz])
    e, n = from_local(cfg, f"EPSG:{epsg}")(X, Z)
    return min(e) - pad, min(n) - pad, max(e) + pad, max(n) + pad


# ---------------------------------------------------------------- Switzerland

STAC = "https://data.geo.admin.ch/api/stac/v1/collections/{c}/items?bbox={b}&limit=100"


def swiss_items(cfg, coll):
    """Newest item per 1 km tile."""
    hx, hz = cfg["half"]
    lon, lat = from_local(cfg)([-hx, hx, -hx, hx], [-hz, -hz, hz, hz])
    url = STAC.format(c=coll, b=f"{min(lon):.5f},{min(lat):.5f},{max(lon):.5f},{max(lat):.5f}")
    best = {}
    while url:
        d = json.loads(get(url))
        for it in d["features"]:
            _, year, tile = it["id"].split("_")[:3]
            if tile not in best or year > best[tile][0]:
                best[tile] = (year, it)
        url = next((l["href"] for l in d["links"] if l["rel"] == "next"), None)
    return best


def swiss_mosaic(cfg, coll, gsd_asset, cell, folder):
    e0, n0, e1, n1 = native_bounds(cfg, 2056)
    kx0, ky0, kx1, ky1 = int(e0 // 1000), int(n0 // 1000), int(e1 // 1000), int(n1 // 1000)
    items = swiss_items(cfg, coll)
    n = int(1000 / cell)
    mos = np.full(((ky1 - ky0 + 1) * n, (kx1 - kx0 + 1) * n), np.nan, np.float32)
    folder.mkdir(parents=True, exist_ok=True)

    def one(tile):
        kx, ky = map(int, tile.split("-"))
        if not (kx0 <= kx <= kx1 and ky0 <= ky <= ky1):
            return None
        year, it = items[tile]
        cache = folder / f"{it['id']}_{cell:g}m.npy"
        if cache.exists():
            a = np.load(cache)
        else:
            href = next(a["href"] for k, a in it["assets"].items() if f"_{gsd_asset}_2056_5728.tif" in k)
            for tr in range(15):
                try:
                    with rasterio.open("/vsicurl/" + href) as ds:
                        assert ds.crs.to_epsg() == 2056 and abs(ds.bounds.left - kx * 1000) < 0.01 and abs(ds.bounds.top - (ky + 1) * 1000) < 0.01, (ds.crs, ds.bounds)
                        a = ds.read(1, out_shape=(n, n), resampling=Resampling.average).astype(np.float32)
                        if ds.nodata is not None:
                            a[a == np.float32(ds.nodata)] = np.nan
                    break
                except rasterio.errors.RasterioIOError as e:
                    print("  retry", tile, str(e)[:80], flush=True)
                    if tr == 14:
                        raise
                    time.sleep(3 + 2 * tr)
            a[a < -100] = np.nan
            np.save(cache, a)
        return kx, ky, a, year

    years = {}
    with ThreadPoolExecutor(8) as ex:
        for r in ex.map(one, list(items)):
            if r is None:
                continue
            kx, ky, a, year = r
            years[year] = years.get(year, 0) + 1
            mos[(ky1 - ky) * n : (ky1 - ky + 1) * n, (kx - kx0) * n : (kx - kx0 + 1) * n] = a
    print(coll, "tiles by year", years, "missing cells", int(np.isnan(mos).sum()), flush=True)
    return mos, kx0 * 1000 + cell / 2, (ky1 + 1) * 1000 - cell / 2


def fill(m):
    """Replace missing cells by the nearest valid one."""
    bad = np.isnan(m)
    if bad.any():
        from scipy.ndimage import distance_transform_edt

        idx = distance_transform_edt(bad, return_distances=False, return_indices=True)
        m = m[tuple(idx)]
    return m


def core_swiss(cfg, xs, zs, xs1, zs1):
    base = SRC / "swisstopo"
    m, x0, y1 = swiss_mosaic(cfg, "ch.swisstopo.swissalti3d", 2, 2.0, base / "swissalti3d")
    m = fill(m)
    yield "dtm", resample(cfg, 2056, m, x0, y1, 2.0, xs, zs, 3)
    yield "dtm1", resample(cfg, 2056, m, x0, y1, 2.0, xs1, zs1, 1)
    m, x0, y1 = swiss_mosaic(cfg, "ch.swisstopo.swisssurface3d-raster", 0.5, 1.0, base / "swisssurface3d")
    yield "dsm1", resample(cfg, 2056, m, x0, y1, 1.0, xs1, zs1, 1)


# ---------------------------------------------------------------------- Tyrol

WCS = "https://gis.tirol.gv.at/arcgis/services/Service_Public/terrain/MapServer/WCSServer?SERVICE=WCS&VERSION=1.0.0&REQUEST=GetCoverage&COVERAGE={c}&CRS=EPSG:31255&BBOX={b}&WIDTH={w}&HEIGHT={w}&FORMAT=GeoTIFF"


def tirol_mosaic(cfg, cov, folder):
    """1 m mosaic read in 1 km tiles."""
    e0, n0, e1, n1 = native_bounds(cfg, 31255)
    kx0, ky0, kx1, ky1 = int(e0 // 1000), int(n0 // 1000), int(e1 // 1000), int(n1 // 1000)
    folder.mkdir(parents=True, exist_ok=True)
    n = 1000
    mos = np.full(((ky1 - ky0 + 1) * n, (kx1 - kx0 + 1) * n), np.nan, np.float32)

    def one(k):
        kx, ky = k
        cache = folder / f"cov{cov}_{kx}_{ky}_1m.npy"
        if cache.exists():
            return kx, ky, np.load(cache)
        for tr in range(5):
            raw = get(WCS.format(c=cov, b=f"{kx * 1000},{ky * 1000},{kx * 1000 + 1000},{ky * 1000 + 1000}", w=n))
            try:
                with MemoryFile(raw) as mf, mf.open() as ds:
                    a = ds.read(1).astype(np.float32)
                    assert a.shape == (n, n) and abs(ds.bounds.left - kx * 1000) < 0.6 and abs(ds.bounds.top - ky * 1000 - 1000) < 0.6, ds.bounds
                    if ds.nodata is not None:
                        a[a == np.float32(ds.nodata)] = np.nan
                break
            except rasterio.errors.RasterioIOError:
                print("  bad response", raw[:200], flush=True)
        a[(a < 0) | (a > 5000)] = np.nan
        np.save(cache, a)
        return kx, ky, a

    tiles = [(x, y) for x in range(kx0, kx1 + 1) for y in range(ky0, ky1 + 1)]
    with ThreadPoolExecutor(4) as ex:
        for i, (kx, ky, a) in enumerate(ex.map(one, tiles)):
            mos[(ky1 - ky) * n : (ky1 - ky + 1) * n, (kx - kx0) * n : (kx - kx0 + 1) * n] = a
    print("coverage", cov, len(tiles), "tiles, missing cells", int(np.isnan(mos).sum()), flush=True)
    return mos, kx0 * 1000 + 0.5, (ky1 + 1) * 1000 - 0.5


def core_tirol(cfg, xs, zs, xs1, zs1):
    from scipy.ndimage import gaussian_filter

    m, x0, y1 = tirol_mosaic(cfg, 9, SRC / "tirol" / "dtm")
    m = fill(m)
    yield "dtm1", resample(cfg, 31255, m, x0, y1, 1.0, xs1, zs1, 1)
    yield "dtm", resample(cfg, 31255, gaussian_filter(m, 0.7), x0, y1, 1.0, xs, zs, 1)
    m, x0, y1 = tirol_mosaic(cfg, 10, SRC / "tirol" / "dsm")
    yield "dsm1", resample(cfg, 31255, m, x0, y1, 1.0, xs1, zs1, 1)


# ------------------------------------------------------------------- Slovakia


def core_slovakia(cfg, xs, zs, xs1, zs1):
    folder = SRC / "jasna-dmr"
    for name, file in (("dtm", "dmr5_2m.tif"), ("dtm1", "dmr5_1m.tif"), ("dsm1", "dmp1_1m.tif")):
        path = folder / file
        if not path.exists():
            print("missing", path)
            continue
        with rasterio.open(path) as ds:
            a = ds.read(1).astype(np.float32)
            if ds.nodata is not None:
                a[a == np.float32(ds.nodata)] = np.nan
            a[(a < 0) | (a > 3000)] = np.nan
            t, epsg = ds.transform, ds.crs.to_epsg()
            print(file, ds.crs, ds.bounds, t, "missing", int(np.isnan(a).sum()), flush=True)
        if name != "dsm1":
            a = fill(a)
        args = (cfg, epsg, a, t.c + t.a / 2, t.f + t.e / 2, t.a)
        yield name, resample(*args, xs, zs, 3) if name == "dtm" else resample(*args, xs1, zs1, 1)


# -------------------------------------------------------------------- horizon

GLO = "/vsicurl/https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_N{la:02d}_00_E{lo:03d}_00_DEM/Copernicus_DSM_COG_10_N{la:02d}_00_E{lo:03d}_00_DEM.tif"


def glo30(cfg, xs, zs):
    X, Z = np.meshgrid(xs, zs)
    lon, lat = from_local(cfg)(X, Z)
    out = np.full(X.shape, np.nan, np.float32)
    for la in range(int(lat.min() // 1), int(lat.max() // 1) + 1):
        for lo in range(int(lon.min() // 1), int(lon.max() // 1) + 1):
            m = (lat >= la) & (lat < la + 1) & (lon >= lo) & (lon < lo + 1)
            if not m.any():
                continue
            with rasterio.open(GLO.format(la=la, lo=lo)) as ds:
                t = ds.transform
                c0 = max(0, int((lon[m].min() - t.c) / t.a) - 4)
                c1 = min(ds.width, int((lon[m].max() - t.c) / t.a) + 5)
                r0 = max(0, int((t.f - lat[m].max()) / -t.e) - 4)
                r1 = min(ds.height, int((t.f - lat[m].min()) / -t.e) + 5)
                a = ds.read(1, window=((r0, r1), (c0, c1))).astype(np.float32)
                r = (lat[m] - t.f) / t.e - 0.5 - r0
                c = (lon[m] - t.c) / t.a - 0.5 - c0
                out[m] = map_coordinates(a, [r, c], order=1, mode="nearest")
            print("GLO-30", la, lo, a.shape, float(a.min()), float(a.max()), flush=True)
    assert not np.isnan(out).any()
    return out


def main(rid, part):
    cfg = RESORTS[rid]
    out = WORK / rid
    out.mkdir(parents=True, exist_ok=True)
    if part in ("far", "all"):
        n = int(round(FAR_HALF / FAR_CELL))
        ax = FAR_CELL * np.arange(-n, n + 1)
        a = glo30(cfg, ax, ax)
        np.save(out / "far.npy", a)
        print(rid, "far", a.shape, a.min(), a.max())
    if part in ("glocore",):
        xs, zs = core_axes(cfg, CELL)
        np.save(out / "glocore.npy", glo30(cfg, xs, zs))
    if part in ("core", "all"):
        xs, zs = core_axes(cfg, CELL)
        hx, hz = cfg["half"]
        xs1 = np.arange(-hx + 0.5, hx, 1.0)
        zs1 = np.arange(-hz + 0.5, hz, 1.0)
        for name, a in {"swiss": core_swiss, "tirol": core_tirol, "slovakia": core_slovakia}[cfg["dem"]](cfg, xs, zs, xs1, zs1):
            np.save(out / f"{name}.npy", a)
            print(rid, name, a.shape, float(np.nanmin(a)), float(np.nanmax(a)), "nan", int(np.isnan(a).sum()), flush=True)


main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "all")
