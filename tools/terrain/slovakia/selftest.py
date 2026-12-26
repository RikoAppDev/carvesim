"""Check midflate against a stream built like the archive (deflate over zlib-compressed float tiles).

usage: python -I selftest.py
"""
import os
import sys
import time
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import midflate
import remote

rng = np.random.default_rng(1)
tiles = []
for i in range(120):
    if i % 5 == 0:
        t = np.full((128, 128), -3.4e38, np.float32)
    else:
        t = (np.cumsum(rng.normal(0, .3, (128, 128)), 1) + 1000).astype(np.float32)
    tiles.append(zlib.compress(t.tobytes(), 6))
truth = b"".join(tiles)
ok = True
for level in (1, 6, 9):
    c = zlib.compressobj(level, zlib.DEFLATED, -15)
    comp = c.compress(truth) + c.flush()
    print("level", level, "ratio", round(len(comp) / len(truth), 4))
    for _ in range(12):
        a = int(rng.integers(0, len(comp) * 3 // 4))
        buf = comp[a:]
        t0 = time.time()
        s = midflate.find(buf)
        r = midflate.decode(buf, s, len(truth))
        sym = r.sym
        good = sym < 256
        ref = np.frombuffer(truth, np.uint8)[len(truth) - len(sym):]
        same = r.rc == 1 and bool((sym[good] == ref[good]).all())
        ok &= same
        last = int(np.flatnonzero(~good)[-1]) if (~good).any() else -1
        print(f"  start {a} sync +{s / 8:.0f} B rc {r.rc} out {len(sym)} exact {same} "
              f"unresolved {int((~good).sum())} last at {last} {time.time() - t0:.2f}s")
print("PASS" if ok else "FAIL")

m = [x for x in remote.members("dmr5") if x["name"].endswith((".tif", ".ovr"))]
for x in m:
    r = midflate.decode(remote.get("dmr5", x["data"], 1 << 21), 0, 1 << 28)
    ref = np.frombuffer(zlib.decompressobj(-15).decompress(remote.get("dmr5", x["data"], 1 << 21)), np.uint8)
    n = min(len(ref), len(r.sym))
    b = r.blocks
    print(x["name"], "rc", r.rc, "equal to zlib", bool((r.sym[:n] == ref[:n]).all()), n, "blocks", r.nblocks,
          "types", np.bincount(b["type"], minlength=3), "median compressed block", np.median(np.diff(b["bit"])) / 8)
