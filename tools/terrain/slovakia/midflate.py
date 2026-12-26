"""ctypes binding of midflate.c; the library is built into data-src/jasna-dmr/cache on first use."""
import ctypes as C
import os
import subprocess

import numpy as np

import remote

SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "midflate.c")
LIB = os.path.join(remote.CACHE, "midflate.dylib")
WIN = 32768
BLOCK = np.dtype([("bit", "u8"), ("out", "u8"), ("type", "u4"), ("pad", "u4")])


def _lib():
    if not os.path.exists(LIB) or os.path.getmtime(LIB) < os.path.getmtime(SRC):
        tmp = f"{LIB}.{os.getpid()}"
        subprocess.run(["clang", "-O3", "-shared", "-o", tmp, SRC], check=True)
        os.replace(tmp, LIB)
    lib = C.CDLL(LIB)
    p, u64, u32 = C.c_void_p, C.c_uint64, C.c_uint32
    lib.decode.argtypes = [p, u64, u64, p, u64, p, p, p, u32, p]
    lib.find.argtypes = [p, u64, u64, u64, p, u64, u32]
    lib.find.restype = C.c_int64
    return lib


_L = _lib()


class Result:
    """sym: uint16 symbols (>= 0x8000 unresolved), rc, start/end bit, blocks"""


def decode(buf, startbit, cap):
    out = np.empty(WIN + cap, np.uint16)
    out[:WIN] = np.arange(WIN, dtype=np.uint16) | 0x8000
    ol, eb, nb = C.c_uint64(), C.c_uint64(), C.c_uint32()
    blocks = np.zeros(1 << 20, BLOCK)
    r = Result()
    r.rc = _L.decode(buf, len(buf), startbit, out.ctypes.data, len(out), C.byref(ol), C.byref(eb),
                     blocks.ctypes.data, len(blocks), C.byref(nb))
    r.sym = out[WIN:WIN + ol.value]
    r.start, r.end = startbit, eb.value
    r.blocks = blocks[:nb.value + 1].copy()
    r.nblocks = nb.value
    return r


def find(buf, frm=0, to=None, run=3, cap=1 << 24):
    out = np.empty(WIN + cap, np.uint16)
    out[:WIN] = np.arange(WIN, dtype=np.uint16) | 0x8000
    return _L.find(buf, len(buf), frm, len(buf) * 8 if to is None else to, out.ctypes.data, len(out), run)
