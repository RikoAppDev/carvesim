"""Cached HTTP range reads of the national archives, with a ledger of the bytes really transferred."""
import http.client
import io
import json
import os
import struct
import threading
import time
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../.."))
DATA = os.path.join(ROOT, "data-src", "jasna-dmr")
CACHE = os.path.join(DATA, "cache")
BASE = "https://opendata.skgeodesy.sk/static/"
URLS = {
    "dmr5": BASE + "LLS/DMR5/DMR5_0_sjtsk03_bpv.zip",
    "dmr5etrs": BASE + "INSPIRE/Elevation/DTM5_0_etrs89-tm34_h.zip",
    "dmp1": BASE + "LLS/DMP1/DMP1_0_sjtsk03_bpv.zip",
}
_lock = threading.Lock()
_pool = ThreadPoolExecutor(3)


def _log(key, a, n):
    with _lock, open(os.path.join(CACHE, "ledger.txt"), "a") as f:
        f.write(f"{key} {a} {n}\n")


def downloaded():
    p = os.path.join(CACHE, "ledger.txt")
    return sum(int(l.split()[2]) for l in open(p)) if os.path.exists(p) else 0


def get(key, a, n):
    """Bytes [a, a+n) of an archive, cached on disk."""
    path = os.path.join(CACHE, f"{key}_{a}_{n}.bin")
    if os.path.exists(path):
        with open(path, "rb") as f:
            return f.read()
    data, fails = bytearray(), 0
    while len(data) < n:
        before = len(data)
        try:
            req = urllib.request.Request(URLS[key], headers={"Range": f"bytes={a + before}-{a + n - 1}"})
            with urllib.request.urlopen(req, timeout=90) as r:
                if r.status != 206:
                    raise OSError(f"status {r.status}")
                while chunk := r.read1(1 << 16):
                    data += chunk
            if len(data) < n:
                raise OSError("short read")
        except (OSError, http.client.HTTPException) as e:
            fails = 1 if len(data) > before else fails + 1
            if fails == 6:
                raise
            print("resume", key, a, "at", len(data), e, flush=True)
            time.sleep(2 ** (fails + 1))
        finally:
            _log(key, a + before, len(data) - before)
    with open(path + ".tmp", "wb") as f:
        f.write(data)
    os.replace(path + ".tmp", path)
    return bytes(data)


def get_many(key, ranges):
    return list(_pool.map(lambda r: get(key, *r), ranges))


class RemoteFile(io.RawIOBase):
    BLOCK = 1 << 18

    def __init__(self, key):
        self.key = key
        req = urllib.request.Request(URLS[key], method="HEAD")
        with urllib.request.urlopen(req, timeout=30) as r:
            self.size = int(r.headers["Content-Length"])
        self.pos = 0

    def seekable(self):
        return True

    def readable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else (self.pos + off if whence == 1 else self.size + off)
        return self.pos

    def readinto(self, buf):
        n = min(len(buf), self.size - self.pos)
        if n <= 0:
            return 0
        i, o = divmod(self.pos, self.BLOCK)
        a = i * self.BLOCK
        chunk = get(self.key, a, min(self.BLOCK, self.size - a))[o:o + n]
        buf[:len(chunk)] = chunk
        self.pos += len(chunk)
        return len(chunk)


def members(key):
    """[{name, size, csize, method, data}] where data is the absolute offset of the compressed bytes."""
    path = os.path.join(CACHE, f"{key}_members.json")
    if os.path.exists(path):
        return json.load(open(path))
    z = zipfile.ZipFile(io.BufferedReader(RemoteFile(key), 1 << 16))
    out = []
    for i in z.infolist():
        h = get(key, i.header_offset, 30)
        nl, xl = struct.unpack("<HH", h[26:30])
        out.append(dict(name=i.filename, size=i.file_size, csize=i.compress_size, method=i.compress_type,
                        data=i.header_offset + 30 + nl + xl, flags=i.flag_bits, date=i.date_time,
                        system=i.create_system, ver=i.create_version))
    json.dump(out, open(path, "w"), indent=1)
    return out
