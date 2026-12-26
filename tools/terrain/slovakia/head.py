"""List an archive, save its small members and dump the start of each TIFF member.

usage: python -I head.py <dmr5|dmr5etrs|dmp1>
"""
import os
import struct
import sys
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import remote

TAGS = {256: "Width", 257: "Height", 258: "Bits", 259: "Compression", 262: "Photometric", 277: "SPP", 278: "RowsPerStrip",
        273: "StripOffsets", 279: "StripByteCounts", 284: "Planar", 317: "Predictor", 322: "TileW", 323: "TileH",
        324: "TileOffsets", 325: "TileByteCounts", 339: "SampleFormat", 254: "SubfileType", 33550: "PixelScale",
        33922: "Tiepoint", 34735: "GeoKeys", 34736: "GeoDoubles", 34737: "GeoAscii", 42113: "NoData", 42112: "GDALMeta"}
SIZE = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 11: 4, 12: 8, 13: 4, 16: 8, 17: 8, 18: 8}
FMT = {1: "B", 3: "H", 4: "I", 11: "f", 12: "d", 13: "I", 16: "Q", 17: "q", 18: "Q"}


def ifd(buf, off, e, big):
    n = struct.unpack_from(e + ("Q" if big else "H"), buf, off)[0]
    p, step = off + (8 if big else 2), 20 if big else 12
    out = {}
    for _ in range(n):
        tag, typ = struct.unpack_from(e + "HH", buf, p)
        cnt = struct.unpack_from(e + ("Q" if big else "I"), buf, p + 4)[0]
        vp = p + (12 if big else 8)
        nb = cnt * SIZE.get(typ, 1)
        if nb > (8 if big else 4):
            vp = struct.unpack_from(e + ("Q" if big else "I"), buf, vp)[0]
        val = None
        if vp + nb <= len(buf):
            val = buf[vp:vp + nb].rstrip(b"\0").decode("latin1") if typ == 2 else struct.unpack_from(e + str(cnt) + FMT.get(typ, "B"), buf, vp)
        out[tag] = (typ, cnt, vp, val)
        p += step
    nxt = struct.unpack_from(e + ("Q" if big else "I"), buf, p)[0]
    return out, nxt


def header(buf):
    e = "<" if buf[:2] == b"II" else ">"
    big = struct.unpack_from(e + "H", buf, 2)[0] == 43
    return e, big, struct.unpack_from(e + ("Q" if big else "I"), buf, 8 if big else 4)[0]


if __name__ == "__main__":
    key = sys.argv[1]
    for m in remote.members(key):
        print(m)
        base = os.path.basename(m["name"])
        if m["size"] < 60e6 and base:
            raw = remote.get(key, m["data"], m["csize"])
            data = raw if m["method"] == 0 else zlib.decompress(raw, -15)
            d = os.path.join(remote.DATA, key + "_small")
            os.makedirs(d, exist_ok=True)
            open(os.path.join(d, base), "wb").write(data)
        elif base:
            raw = remote.get(key, m["data"], 1 << 21)
            data = raw if m["method"] == 0 else zlib.decompressobj(-15).decompress(raw)
            print("  inflated", len(data), data[:32].hex())
            if data[:2] not in (b"II", b"MM"):
                continue
            e, big, off = header(data)
            print("  endian", e, "big", big, "first IFD", off)
            while 0 < off < len(data) - 5000:
                tags, off = ifd(data, off, e, big)
                for t, (typ, cnt, vp, val) in tags.items():
                    s = str(val)
                    print("   ", TAGS.get(t, t), "type", typ, "count", cnt, "at", vp, s[:300])
                print("  next IFD", off)
    print("downloaded so far", remote.downloaded() / 1e6, "MB")
