"""Fetch and decode the window's tiles out of the middle of the deflated BigTIFF member.

usage: python -I extract.py <dmr5|dmp1> <first run> <last run, exclusive>
       python -I extract.py selftest
Each run of physically adjacent tiles becomes cache/<key>_run<i>.npz (tile indices, float32 tiles).
"""
import ctypes as C
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import midflate
import remote

RUN_GAP = 4 << 20
PROBE = 640 << 10
WARM = 128 << 10
GRID = 1 << 16


def lzw_lib():
    src = os.path.join(os.path.dirname(os.path.abspath(__file__)), "lzw.c")
    lib = os.path.join(remote.CACHE, "lzw.dylib")
    if not os.path.exists(lib) or os.path.getmtime(lib) < os.path.getmtime(src):
        tmp = f"{lib}.{os.getpid()}"
        subprocess.run(["clang", "-O3", "-shared", "-o", tmp, src], check=True)
        os.replace(tmp, lib)
    f = C.CDLL(lib).lzw
    f.argtypes = [C.c_void_p, C.c_uint64, C.c_void_p, C.c_uint64]
    f.restype = C.c_int64
    return f


_lzw = lzw_lib()


def lzw(data, want=65536):
    """Decoded tile, or None unless the data is one tile whose end code falls on the last byte."""
    out = np.empty(want, np.uint8)
    return out if _lzw(data, len(data), out.ctypes.data, want) == len(data) else None


class Archive:
    def __init__(self, key):
        import plan
        self.key = key
        self.off, self.cnt, self.meta, self.win, idx = plan.tiles(key)
        self.runs = plan.runs(self.off, self.cnt, idx, RUN_GAP)
        self.order = np.argsort(self.off)
        self.so = np.append(self.off[self.order], self.off[self.order[-1]] + self.cnt[self.order[-1]])
        self.data, self.csize = self.meta["member"]["data"], self.meta["member"]["csize"]
        # Empty tiles vanish in the outer deflate, so compressed size is modelled as proportional to the others.
        live = np.diff(self.so) > 1200
        self.live = np.append(0, np.cumsum(np.where(live, np.diff(self.so), 12)))
        self.rho = (self.csize - 22e6) / self.live[-1]
        self.anchors = [(int(self.so[0]), 18000.0)]

    def model(self, u):
        return float(np.interp(u, self.so, self.live))

    def estimate(self, u):
        """Compressed offset (relative to the member data) expected for uncompressed position u."""
        au, ac = min(self.anchors, key=lambda a: abs(a[0] - u))
        return ac + self.rho * (self.model(u) - self.model(au))

    def fetch(self, c, n):
        c = max(0, int(c)) // GRID * GRID
        n = -(-int(n) // GRID) * GRID
        parts = [(self.data + c + i, min(2 << 20, n - i)) for i in range(0, n, 2 << 20)]
        return c, b"".join(remote.get_many(self.key, parts))

    def locate(self, sym, u_guess, span=40000):
        """Uncompressed position of sym[0], from the pattern of tile starts, confirmed by strict LZW decoding."""
        is80 = sym == 0x80
        kc = int(np.searchsorted(self.so, u_guess))
        lo, hi = max(0, kc - span), min(len(self.so) - 12, kc + span)
        k = np.arange(lo, hi)
        rel = [self.so[k + j] - self.so[k] for j in range(1, 9)]
        for p in np.flatnonzero(is80[:min(len(sym), 200000)]):
            m = np.ones(len(k), bool)
            used = 0
            for d in rel:
                q = p + d
                inside = q < len(sym)
                m &= ~inside | is80[np.minimum(q, len(sym) - 1)]
                used += inside
                if not m.any():
                    break
            for i in np.flatnonzero(m & (used >= 3)):
                good = 0
                for j in range(3):
                    a, b = p + int(self.so[k[i] + j] - self.so[k[i]]), p + int(self.so[k[i] + j + 1] - self.so[k[i]])
                    t = sym[a:b]
                    good += b <= len(sym) and (t < 256).all() and lzw(t.astype(np.uint8).tobytes()) is not None
                if good == 3:
                    return int(self.so[k[i]] - p)
        return None

    def probe(self, u):
        """Decode near uncompressed position u; returns (uncompressed, compressed) of one block start."""
        c, buf = self.fetch(self.estimate(u), PROBE)
        s = midflate.find(buf)
        if s < 0:
            raise RuntimeError(f"no deflate block found at {c}")
        r = midflate.decode(buf, s, 1 << 25)
        # skip the part that may hold unresolved bytes
        u0 = self.locate(r.sym, u)
        if u0 is None:
            raise RuntimeError(f"no tile chain at {c}, decoded {len(r.sym)} rc {r.rc}")
        self.anchors.append((u0, c + s / 8))
        return u0, c + s / 8

    def run(self, i):
        path = os.path.join(remote.CACHE, f"{self.key}_run{i}.npz")
        if os.path.exists(path):
            print("run", i, "already done")
            return
        ua, ub, tiles = self.runs[i]
        t0, log = time.time(), []
        for _ in range(6):
            u0, _c = self.probe(ua - WARM * 2)
            log.append(u0 - (ua - WARM * 2))
            if abs(log[-1]) < 1 << 20:
                break
        need = self.rho * (self.model(ub) - self.model(ua))
        before, after = 3 * WARM, WARM * 2
        for _ in range(6):
            c0 = self.estimate(ua) - before
            c, buf = self.fetch(c0, before + need + after)
            s = midflate.find(buf)
            r = midflate.decode(buf, s, int((ub - ua) * 1.3) + (1 << 24))
            u0 = self.locate(r.sym, ua)
            if u0 is None:
                raise RuntimeError(f"run {i}: tile chain lost")
            bad = np.flatnonzero(r.sym > 255)
            first = u0 + (int(bad[-1]) + 1 if len(bad) else 0)
            if first > ua:
                before += int(first - ua) + WARM
            elif u0 + len(r.sym) < ub:
                after += int(ub - u0 - len(r.sym)) + WARM
            else:
                break
        else:
            raise RuntimeError(f"run {i}: did not cover the tiles")
        b = r.sym[ua - u0:ub - u0]
        assert (b < 256).all()
        b = b.astype(np.uint8)
        out = np.empty((len(tiles), 128, 128), "<f4")
        for j, t in enumerate(tiles):
            a = int(self.off[t] - ua)
            d = lzw(b[a:a + int(self.cnt[t])].tobytes())
            if d is None:
                raise RuntimeError(f"tile {t} fails the LZW check")
            out[j] = d.view("<f4").reshape(128, 128)
        np.savez(path, idx=np.array(tiles), data=out)
        types = np.bincount(r.blocks["type"][:r.nblocks], minlength=3)
        print(f"run {i}: {len(tiles)} tiles, probe errors {log}, compressed offset {c}, {len(buf) / 1e6:.2f} MB fetched span, "
              f"stored/fixed/dynamic blocks {types.tolist()}, unresolved {len(bad)}, "
              f"values {out.min():.1f}..{out.max():.1f}, {time.time() - t0:.0f}s", flush=True)


def selftest():
    import io
    import rasterio
    rng = np.random.default_rng(2)
    a = (np.cumsum(rng.normal(0, .3, (512, 512)), 1) + 900).astype(np.float32)
    a[:128, :128] = 3.4e38
    with rasterio.MemoryFile() as mf:
        with mf.open(driver="GTiff", width=512, height=512, count=1, dtype="float32", tiled=True, blockxsize=128,
                     blockysize=128, compress="lzw") as d:
            d.write(a, 1)
        raw = mf.read()
    import head
    tags, _ = head.ifd(raw, head.header(raw)[2], "<", False)
    ok = 0
    for i, (o, n) in enumerate(zip(tags[324][3], tags[325][3])):
        r, c = divmod(i, 4)
        d = lzw(raw[o:o + n])
        ok += d is not None and (d.view("<f4").reshape(128, 128) == a[r * 128:r * 128 + 128, c * 128:c * 128 + 128]).all()
        assert lzw(raw[o:o + n - 1]) is None
    print("LZW tiles equal to GDAL:", int(ok), "of 16")


if __name__ == "__main__":
    if sys.argv[1] == "selftest":
        selftest()
    else:
        A = Archive(sys.argv[1])
        print("runs", len(A.runs), "rho", round(A.rho, 4))
        for i in range(int(sys.argv[2]), min(int(sys.argv[3]), len(A.runs))):
            A.run(i)
        print("downloaded so far", remote.downloaded() / 1e6, "MB")
