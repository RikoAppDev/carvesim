"""Grid files of a resort, as build.py writes them or packed by pack.ts for the download."""
import gzip
import subprocess
from pathlib import Path

import numpy as np

PACK = Path(__file__).resolve().parent / "pack.ts"


def raw(path):
    b = path.read_bytes()
    if b[:4] == b"CSG1":
        return subprocess.run(["node", str(PACK), "plain", str(path)], check=True, capture_output=True).stdout
    return gzip.decompress(b)


def heights(path, g):
    p = np.frombuffer(raw(path), np.uint8).reshape(3, g["rows"], g["cols"]).astype(np.int64)
    u = p[0] | p[1] << 8 | p[2] << 16
    r = (u >> 1) ^ -(u & 1)
    return np.cumsum(np.cumsum(r, 0), 1) / 1000.0


def bytes_(path, g):
    return np.cumsum(np.frombuffer(raw(path), np.uint8).reshape(g["rows"], g["cols"]), 1, dtype=np.uint8)
