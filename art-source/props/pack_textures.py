"""Pack the kit material into two vertical strips of 512 px tiles.

kit_albedo.webp  linear albedo divided by twice its mean, sRGB encoded: the vertex colour sets the average colour
kit_normal.webp  r, g = tangent-space normal (OpenGL), b = roughness
The layer order matches `L` in src/props/kit/geo.ts.
"""
import pathlib

import numpy as np
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC = ROOT / "data-src" / "props"
OUT = ROOT / "public" / "models" / "props"
N = 512
rng = np.random.default_rng(7)


def to_lin(a):
    return np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)


def to_srgb(a):
    a = np.clip(a, 0, 1)
    return np.where(a <= 0.0031308, a * 12.92, 1.055 * a ** (1 / 2.4) - 0.055)


def load(path, linear=False):
    a = np.asarray(Image.open(path).convert("RGB").resize((N, N), Image.LANCZOS), float) / 255
    return a if linear else to_lin(a)


def noise(beta, seed, ax=1.0, ay=1.0):
    """Tileable noise with a power-law spectrum, normalised to zero mean and unit deviation."""
    r = np.random.default_rng(seed)
    fy, fx = np.meshgrid(np.fft.fftfreq(N) * N * ay, np.fft.fftfreq(N) * N * ax, indexing="ij")
    f = np.hypot(fx, fy)
    f[0, 0] = 1
    s = np.fft.fft2(r.normal(size=(N, N))) / f ** (beta / 2)
    s[0, 0] = 0
    v = np.real(np.fft.ifft2(s))
    return (v - v.mean()) / v.std()


def normal(h, k):
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * k
    dy = (np.roll(h, 1, 0) - np.roll(h, -1, 0)) * k
    n = np.stack([-dx, -dy, np.ones_like(h)], -1)
    return n / np.linalg.norm(n, axis=-1, keepdims=True)


def grey(v):
    return np.repeat(v[..., None], 3, -1)


def photo(name, sat=1.0, rough=None, contrast=1.0):
    d = load(SRC / name / "Diffuse.jpg")
    lum = d @ [0.2126, 0.7152, 0.0722]
    d = grey(lum) + (d - grey(lum)) * sat
    m = d.reshape(-1, 3).mean(0)
    # Remove the average hue but keep the variation between boards and stones.
    d = d / m
    d = 1 + (d - 1) * contrast
    n = load(SRC / name / "nor_gl.jpg", True)[..., :2] * 2 - 1
    r = load(SRC / name / "Rough.jpg", True)[..., 0] if (SRC / name / "Rough.jpg").exists() else np.full((N, N), 0.75)
    if rough:
        r = rough + (r - r.mean()) * 0.8
    return d, n, r


def steel():
    """Hot-dip galvanised: faint zinc spangle and streaks."""
    pts = rng.random((420, 2)) * N
    val = rng.normal(size=420)
    yy, xx = np.mgrid[0:N, 0:N]
    best = np.full((N, N), 1e9)
    lab = np.zeros((N, N))
    for (y, x), v in zip(pts, val):
        dy = np.minimum(abs(yy - y), N - abs(yy - y))
        dx = np.minimum(abs(xx - x), N - abs(xx - x))
        d = dx * dx + dy * dy
        m = d < best
        best[m] = d[m]
        lab[m] = v
    a = 1 + 0.045 * lab + 0.07 * noise(2.2, 1, 3, 0.4) + 0.02 * noise(0.5, 2)
    h = noise(1.6, 3)
    return grey(a), normal(h, 0.02)[..., :2], 0.46 + 0.05 * lab + 0.05 * noise(2, 4)


def scratches(count, seed, lmin, lmax):
    r = np.random.default_rng(seed)
    m = np.zeros((N, N))
    for _ in range(count):
        x, y = r.random(2) * N
        ang = r.normal(1.2, 0.7)
        l = r.uniform(lmin, lmax)
        w = r.uniform(0.3, 1)
        t = np.arange(0, l, 0.5)
        ix = (x + np.cos(ang) * t).astype(int) % N
        iy = (y + np.sin(ang) * t).astype(int) % N
        m[iy, ix] = np.maximum(m[iy, ix], w * np.sin(np.linspace(0, np.pi, len(t))))
    return m


def paint():
    s = scratches(70, 5, 8, 70)
    chip = np.clip((noise(1.7, 6) - 2.75) * 3, 0, 1)
    dirt = np.clip(noise(2.6, 8, 2.5, 0.6), -2, 2)
    a = 1 + 0.035 * dirt + 0.02 * noise(1, 9) - 0.35 * s * 0.6 - 0.5 * chip
    h = -s * 0.6 - chip
    return grey(a), normal(h, 0.25)[..., :2], np.clip(0.42 + 0.06 * dirt + 0.2 * s + 0.25 * chip, 0.2, 0.9)


def plaster():
    h = noise(1.1, 11)
    big = noise(2.8, 12)
    return grey(1 + 0.025 * big + 0.03 * h), normal(h, 0.12)[..., :2], np.full((N, N), 0.88) + 0.03 * h


def snow():
    h = noise(1.8, 21)
    f = noise(0.4, 22)
    return grey(1 + 0.02 * h + 0.012 * f), normal(h + 0.25 * f, 0.10)[..., :2], np.full((N, N), 0.72) + 0.04 * f


def plain():
    h = noise(0.8, 31)
    return grey(1 + 0.03 * noise(2, 32) + 0.02 * h), normal(h, 0.05)[..., :2], np.full((N, N), 0.62) + 0.04 * h


LAYERS = [
    steel(),
    paint(),
    photo("concrete_wall_008", 0.5, 0.86),
    photo("wood_plank_wall", 0.9, 0.7),
    photo("weathered_plank_siding", 0.8, 0.82),
    plaster(),
    photo("rustic_stone_wall", 0.55, 0.85),
    photo("box_profile_metal_sheet", 0.3, 0.45),
    snow(),
    plain(),
    photo("wood_shutter", 0.8, 0.7),
    photo("roof_slates_02", 0.8, 0.85),
]

alb = np.zeros((N * len(LAYERS), N, 3), np.uint8)
nrm = np.zeros_like(alb)
for i, (a, n, r) in enumerate(LAYERS):
    alb[i * N : (i + 1) * N] = np.round(to_srgb(a / 2) * 255)
    nrm[i * N : (i + 1) * N, :, :2] = np.round(np.clip(n * 0.5 + 0.5, 0, 1) * 255)
    nrm[i * N : (i + 1) * N, :, 2] = np.round(np.clip(r, 0.05, 1) * 255)
OUT.mkdir(parents=True, exist_ok=True)
Image.fromarray(alb).save(OUT / "kit_albedo.webp", quality=82, method=6)
Image.fromarray(nrm).save(OUT / "kit_normal.webp", quality=74, method=6)
for f in OUT.iterdir():
    print(f.name, f.stat().st_size // 1024, "KB")
