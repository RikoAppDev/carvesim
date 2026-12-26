"""List the members of a remote ZIP over HTTP range requests, without downloading it.

usage: python -I zip_peek.py <url> [name-filter]
"""
import io
import sys
import urllib.request
import zipfile


class HttpFile(io.RawIOBase):
    """Seekable read-only file over HTTP ranges with a small block cache."""

    BLOCK = 1 << 20

    def __init__(self, url: str):
        self.url = url
        req = urllib.request.Request(url, method="HEAD")
        with urllib.request.urlopen(req, timeout=20) as r:
            self.size = int(r.headers["Content-Length"])
        self.pos = 0
        self.cache: dict[int, bytes] = {}
        self.fetched = 0

    def seekable(self):
        return True

    def readable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else (self.pos + off if whence == 1 else self.size + off)
        return self.pos

    def _block(self, i: int) -> bytes:
        if i not in self.cache:
            a = i * self.BLOCK
            b = min(self.size, a + self.BLOCK) - 1
            req = urllib.request.Request(self.url, headers={"Range": f"bytes={a}-{b}"})
            with urllib.request.urlopen(req, timeout=30) as r:
                self.cache[i] = r.read()
            self.fetched += len(self.cache[i])
            if len(self.cache) > 64:
                self.cache.pop(next(iter(self.cache)))
        return self.cache[i]

    def readinto(self, buf):
        n = min(len(buf), self.size - self.pos)
        if n <= 0:
            return 0
        i, o = divmod(self.pos, self.BLOCK)
        chunk = self._block(i)[o : o + n]
        buf[: len(chunk)] = chunk
        self.pos += len(chunk)
        return len(chunk)


if __name__ == "__main__":
    f = HttpFile(sys.argv[1])
    z = zipfile.ZipFile(io.BufferedReader(f, 1 << 16))
    want = sys.argv[2] if len(sys.argv) > 2 else ""
    infos = [i for i in z.infolist() if want in i.filename]
    print(f"{len(z.infolist())} members, {f.fetched / 1e6:.1f} MB fetched")
    for i in infos[:25]:
        kind = {0: "stored", 8: "deflate"}.get(i.compress_type, i.compress_type)
        print(f"{i.filename}  {i.file_size / 1e6:.1f} MB  {kind}  offset={i.header_offset}")
