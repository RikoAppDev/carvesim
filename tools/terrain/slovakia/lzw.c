/* TIFF LZW (MSB first, early change). Returns the number of input bytes consumed including the end code, or
 * -1 on any violation: bad code, missing clear, output not exactly `want` bytes, end code missing. */
#include <stdint.h>

int64_t lzw(const uint8_t *in, uint64_t n, uint8_t *out, uint64_t want) {
  static _Thread_local uint32_t start[4097], len[4097];
  uint64_t pos = 0, nbits = n * 8, o = 0;
  int width = 9, next = 258, prev = -1;
  uint32_t ps = 0, pl = 0;
  for (int first = 1;; first = 0) {
    if (pos + width > nbits) return -1;
    uint32_t v = 0;
    for (uint64_t b = pos >> 3, i = 0; i < 4; i++) v = v << 8 | (b + i < n ? in[b + i] : 0);
    uint32_t c = (v << (pos & 7)) >> (32 - width);
    pos += width;
    if (first && c != 256) return -1;
    if (c == 256) { width = 9; next = 258; prev = -1; continue; }
    if (c == 257) return o == want ? (int64_t)((pos + 7) >> 3) : -1;
    uint32_t s = (uint32_t)o, l;
    if (c < 256) {
      if (o + 1 > want) return -1;
      out[o++] = (uint8_t)c; l = 1;
    } else {
      if (prev < 0 || (int)c > next || next > 4096) return -1;
      if ((int)c == next) { l = pl + 1; } else { l = len[c]; }
      if (o + l > want) return -1;
      uint32_t from = (int)c == next ? ps : start[c];
      for (uint32_t i = 0; i < l; i++) out[o++] = out[from + i];
    }
    if (prev >= 0 && next < 4096) { start[next] = ps; len[next] = pl + 1; next++; }
    prev = (int)c; ps = s; pl = l;
    if (next + 1 >= 1 << width && width < 12) width++;
  }
}
