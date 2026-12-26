# /// script
# dependencies = ["pillow", "numpy"]
# ///
"""Packs CC0 rock maps for the player: <name>_a.webp (grey limestone albedo), <name>_n.webp (normal.xy, height)."""
import pathlib

import numpy as np
from PIL import Image, ImageFilter

REPO = pathlib.Path(__file__).resolve().parents[2]
ROOT = REPO / "data-src" / "render"
OUT = REPO / "public" / "textures"

for asset, name in (("marble_cliff_03", "rock1"), ("rock_face_03", "rock2")):
    d = ROOT / asset
    a = np.asarray(Image.open(d / f"{asset}_diff_1k.jpg").convert("RGB"), dtype=np.float32) / 255
    n = np.asarray(Image.open(d / f"{asset}_nor_gl_1k.jpg").convert("RGB"), dtype=np.float32) / 255
    h = Image.open(d / f"{asset}_disp_1k.jpg").convert("L")
    lin = np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)
    y = (lin * [0.2126, 0.7152, 0.0722]).sum(-1, keepdims=True)
    # Remove most of the ochre cast, keep a little warmth, flatten large brightness patches.
    big = np.asarray(Image.fromarray((y[..., 0] * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(90)), dtype=np.float32)[..., None] / 255
    y2 = y * (y.mean() / np.maximum(big, 0.02)) ** 0.7
    chroma = lin / np.maximum(y, 1e-3)
    out = y2 * (1 + 0.22 * (chroma - 1)) * [0.985, 1.0, 1.03]
    out = out * (0.2 / out.mean())
    srgb = np.where(out <= 0.0031308, out * 12.92, 1.055 * np.maximum(out, 1e-6) ** (1 / 2.4) - 0.055)
    Image.fromarray((np.clip(srgb, 0, 1) * 255).astype(np.uint8)).save(OUT / f"{name}_a.webp", quality=82, method=6)
    hh = np.asarray(h, dtype=np.float32)
    hh = (hh - hh.min()) / max(1, hh.max() - hh.min())
    nn = np.stack([n[..., 0], n[..., 1], hh], -1)
    Image.fromarray((np.clip(nn, 0, 1) * 255).astype(np.uint8)).save(OUT / f"{name}_n.webp", quality=84, method=6)
    for s in ("a", "n"):
        print(name, s, (OUT / f"{name}_{s}.webp").stat().st_size // 1024, "KB")
