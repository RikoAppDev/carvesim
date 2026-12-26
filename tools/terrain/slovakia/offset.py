"""Separates a horizontal offset between surface and terrain model from the 'highest return per cell' slope bias.

On bare ground: surface - terrain = -dx * dz/dx - dy * dz/dy + k * |slope| + c. An offset has one direction for
all slopes; the bias only depends on the steepness.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import rasterio
import remote

with rasterio.open(os.path.join(remote.DATA, "dmr5_1m.tif")) as d:
    g = d.read(1).astype(np.float64)
with rasterio.open(os.path.join(remote.DATA, "dmp1_1m.tif")) as d:
    s = d.read(1, masked=True).filled(np.nan).astype(np.float64)
r = np.s_[4300:6200, 100:8100]
h = (s - g)[r]
g = g[r]
south, east = np.gradient(g)
north = -south
steep = np.hypot(north, east)
rough = np.abs(np.gradient(steep)[0]) + np.abs(np.gradient(steep)[1])
m = np.isfinite(h) & (g > 1850) & (np.abs(h) < 1.0) & (steep > .2) & (steep < 1.2) & (rough < .15)
print("cells", int(m.sum()))
A = np.stack([-east[m], -north[m], steep[m], np.ones(m.sum())], 1)
c, *_ = np.linalg.lstsq(A, h[m], rcond=None)
print(f"offset of the surface model: east {c[0]:+.3f} m, north {c[1]:+.3f} m; slope bias {c[2]:+.3f} m per unit slope; constant {c[3]:+.3f} m")
for name, k in (("north", north < -.3), ("south", north > .3), ("east", east < -.3), ("west", east > .3)):
    q = m & k
    print(f"  slopes facing {name}: median surface minus terrain {np.median(h[q]):+.3f} m, mean slope {steep[q].mean():.2f}, n {q.sum()}")
