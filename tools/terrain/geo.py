"""Local metric frame: transverse Mercator at the core centre, scaled to ground distance at the mean altitude."""
import numpy as np
from pyproj import CRS, Transformer

EARTH_R = 6371000.0


def local_crs(cfg):
    k = 1.0 + cfg["h0"] / EARTH_R
    return CRS.from_proj4(
        f"+proj=tmerc +lat_0={cfg['lat']} +lon_0={cfg['lon']} +k_0={k:.9f} +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0 +units=m +no_defs"
    )


def to_local(cfg, src="EPSG:4326"):
    """Returns f(x, y) -> (X east, Z south)."""
    t = Transformer.from_crs(src, local_crs(cfg), always_xy=True)

    def f(x, y):
        e, n = t.transform(np.asarray(x, float), np.asarray(y, float))
        return e, -np.asarray(n)

    return f


def from_local(cfg, dst="EPSG:4326"):
    """Returns f(X, Z) -> coordinates in dst (x, y order)."""
    t = Transformer.from_crs(local_crs(cfg), dst, always_xy=True)

    def f(x, z):
        return t.transform(np.asarray(x, float), -np.asarray(z, float))

    return f
