"""Recover the TIFF directory and tile index that sit at the very end of the .tif member.

usage: python -I index.py <dmr5|dmp1> [megabytes of compressed tail]
Writes cache/<key>_index.npz (offsets, counts) and cache/<key>_index.json.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import head
import midflate
import remote

CHUNK = 4 << 20


def main(key, mb):
    m = next(x for x in remote.members(key) if x["name"].endswith(".tif"))
    first = remote.get(key, m["data"], 1 << 21)
    ifd_at = int.from_bytes(midflate.decode(first, 0, 1 << 16).sym[8:16].astype(np.uint8).tobytes(), "little")
    end = m["data"] + m["csize"]
    k = mb * (1 << 20) // CHUNK
    buf = b"".join(remote.get_many(key, [(end - CHUNK * i, CHUNK) for i in range(k, 0, -1)]))
    s = midflate.find(buf)
    r = midflate.decode(buf, s, 1 << 28)
    base = m["size"] - len(r.sym)
    bad = np.flatnonzero(r.sym > 255)
    print("sync at", s / 8, "rc", r.rc, "stream ends", len(buf) - r.end / 8, "B before the member end")
    print("decoded", len(r.sym), "from uncompressed", base, "; IFD at", ifd_at, "relative", ifd_at - base)
    print("unresolved", len(bad), "last at", int(bad[-1]) if len(bad) else -1)
    if r.rc != 1 or ifd_at < base:
        print("tail too short, ask for more megabytes")
        return
    t = r.sym[ifd_at - base:].copy()
    # Bytes copied from the unknown window can only be the zero padding of the directory entries: every other
    # value is preceded by literals. The checks on tag order and array extents below would expose an error.
    un = np.flatnonzero(t > 255)
    ntags = 20 if t[0] > 255 else int(t[0])
    print("unresolved directory bytes", len(un), "last", int(un[-1]) if len(un) else -1, "directory length", 16 + 20 * ntags)
    assert len(un) == 0 or un[-1] < 16 + 20 * ntags
    t[un] = 0
    data = t.astype(np.uint8).tobytes()
    # absolute offsets -> relative to the slice
    n = int.from_bytes(data[:8], "little")
    assert n == ntags or t[0] == 0, n
    tags, order, spans = {}, [], []
    for i in range(n):
        p = 8 + 20 * i
        tag, typ = int.from_bytes(data[p:p + 2], "little"), int.from_bytes(data[p + 2:p + 4], "little")
        cnt = int.from_bytes(data[p + 4:p + 12], "little")
        nb = cnt * head.SIZE.get(typ, 1)
        vp = p + 12 if nb <= 8 else int.from_bytes(data[p + 12:p + 20], "little") - ifd_at
        raw = data[vp:vp + nb]
        order.append(tag)
        if nb > 8:
            spans.append((vp, vp + nb))
        if tag in (324, 325):
            tags[tag] = np.frombuffer(raw, {3: "<u2", 4: "<u4", 16: "<u8"}[typ])
            print(head.TAGS[tag], "type", typ, "count", cnt, "at", vp + ifd_at)
        else:
            v = raw.rstrip(b"\0").decode("latin1") if typ == 2 else np.frombuffer(raw, "<" + {1: "u1", 3: "u2", 4: "u4", 11: "f4", 12: "f8", 16: "u8"}[typ]).tolist()
            tags[tag] = v
            print(head.TAGS.get(tag, tag), v)
    spans.sort()
    print("tags sorted", order == sorted(order), "array gaps", [b[0] - a[1] for a, b in zip(spans, spans[1:])],
          "bytes after the last array", len(data) - spans[-1][1])
    off, cnt = tags.pop(324).astype(np.int64), tags.pop(325).astype(np.int64)
    np.savez(os.path.join(remote.CACHE, f"{key}_index.npz"), off=off, cnt=cnt)
    json.dump({"member": m, "tags": tags}, open(os.path.join(remote.CACHE, f"{key}_index.json"), "w"), indent=1)
    v, c = np.unique(cnt, return_counts=True)
    o = np.argsort(-c)[:4]
    print("tiles", len(off), "most common sizes", list(zip(v[o].tolist(), c[o].tolist())), "max", v[-1])
    d = np.diff(off)
    print("offsets increasing", bool((d > 0).all()), "contiguous", float((d == cnt[:-1]).mean()), "gaps", np.unique(d - cnt[:-1])[:10])
    print("downloaded so far", remote.downloaded() / 1e6, "MB")


main(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 24)
