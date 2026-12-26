/* Raw DEFLATE (RFC 1951) decoding from an unknown position in the middle of a stream.
 *
 * Output symbols are 16 bit: 0..255 is a known byte, 0x8000|i is byte i of the unknown 32 KiB window that
 * precedes the first decoded block. Back references copy symbols, so unresolved bytes stay marked.
 */
#include <stdint.h>
#include <string.h>

#define WIN 32768

typedef struct { const uint8_t *p; uint64_t nbits, pos; } Bits;

static inline uint32_t peek(const Bits *b, int n) {
  uint64_t v = 0, byte = b->pos >> 3, total = b->nbits >> 3;
  if (byte + 8 <= total) memcpy(&v, b->p + byte, 8);
  else for (int i = 0; byte + i < total; i++) v |= (uint64_t)b->p[byte + i] << (8 * i);
  return (uint32_t)((v >> (b->pos & 7)) & ((1ull << n) - 1));
}
static inline uint32_t take(Bits *b, int n) { uint32_t v = peek(b, n); b->pos += n; return v; }

typedef struct { uint16_t t[32768]; } Table; /* symbol << 4 | length, 0 = invalid */

/* 1 complete, 2 a single one-bit code, 0 invalid */
static int kraft(const uint8_t *len, int n, int maxlen) {
  uint32_t sum = 0; int used = 0, one = 0;
  for (int i = 0; i < n; i++) if (len[i]) { sum += 1u << (maxlen - len[i]); used++; one = len[i]; }
  if (sum == 1u << maxlen) return 1;
  return used == 1 && one == 1 ? 2 : 0;
}
static void build(Table *T, const uint8_t *len, int n) {
  uint32_t count[16] = {0}, next[16], code = 0;
  for (int i = 0; i < n; i++) count[len[i]]++;
  count[0] = 0;
  for (int l = 1; l < 16; l++) { code = (code + count[l - 1]) << 1; next[l] = code; }
  memset(T->t, 0, sizeof T->t);
  for (int i = 0; i < n; i++) {
    int l = len[i];
    if (!l) continue;
    uint32_t c = next[l]++, r = 0;
    for (int k = 0; k < l; k++) r |= ((c >> k) & 1) << (l - 1 - k);
    for (; r < 32768; r += 1u << l) T->t[r] = (uint16_t)(i << 4 | l);
  }
}

static const uint16_t LB[29] = {3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258};
static const uint8_t LE[29] = {0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0};
static const uint16_t DB[30] = {1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577};
static const uint8_t DE[30] = {0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13};

/* Reads a dynamic header; b points after the 3 block bits. */
static int dyn_header(Bits *b, uint8_t *lit, uint8_t *dist) {
  static const uint8_t ord[19] = {16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15};
  int hlit = take(b, 5) + 257, hdist = take(b, 5) + 1, hclen = take(b, 4) + 4;
  if (hlit > 286 || hdist > 30) return 0;
  uint8_t cl[19] = {0};
  for (int i = 0; i < hclen; i++) cl[ord[i]] = take(b, 3);
  if (kraft(cl, 19, 7) != 1) return 0;
  uint8_t tab[128] = {0};
  uint32_t code = 0;
  for (int l = 1; l <= 7; l++) {
    for (int s = 0; s < 19; s++) if (cl[s] == l) {
      uint32_t r = 0;
      for (int k = 0; k < l; k++) r |= ((code >> k) & 1) << (l - 1 - k);
      for (; r < 128; r += 1u << l) tab[r] = s << 3 | l;
      code++;
    }
    code <<= 1;
  }
  uint8_t len[320];
  int n = 0, tot = hlit + hdist;
  while (n < tot) {
    uint8_t e = tab[peek(b, 7)];
    b->pos += e & 7;
    int s = e >> 3;
    if (s < 16) len[n++] = s;
    else {
      int rep, v = 0;
      if (s == 16) { if (!n) return 0; v = len[n - 1]; rep = 3 + take(b, 2); }
      else if (s == 17) rep = 3 + take(b, 3);
      else rep = 11 + take(b, 7);
      if (n + rep > tot) return 0;
      while (rep--) len[n++] = v;
    }
  }
  if (b->pos > b->nbits || !len[256]) return 0;
  memset(lit, 0, 288); memset(dist, 0, 32);
  memcpy(lit, len, hlit); memcpy(dist, len + hlit, hdist);
  if (kraft(lit, 288, 15) != 1) return 0;
  int any = 0;
  for (int i = 0; i < 30; i++) any |= dist[i];
  return !any || kraft(dist, 30, 15);
}

typedef struct { uint64_t bit, out; uint32_t type, pad; } Block;

/* Decodes blocks from bit `start`. out[0..WIN) must be filled with the window. Returns
 * 0 input exhausted, 1 final block done, 2 output full, -1 invalid data. */
int decode(const uint8_t *in, uint64_t n, uint64_t start, uint16_t *out, uint64_t cap, uint64_t *outlen,
           uint64_t *endbit, Block *blocks, uint32_t maxblocks, uint32_t *nblocks) {
  static _Thread_local Table L, D;
  Bits b = {in, n * 8, start};
  uint64_t o = WIN;
  uint32_t nb = 0;
  int rc;
  for (;;) {
    *outlen = o - WIN; *endbit = b.pos; *nblocks = nb;
    if (b.pos + 3 > b.nbits) return 0;
    uint64_t bstart = b.pos;
    int fin = take(&b, 1), type = take(&b, 2);
    if (nb < maxblocks) blocks[nb] = (Block){bstart, o - WIN, type, 0};
    if (type == 3) return -1;
    if (type == 0) {
      while (b.pos & 7) if (take(&b, 1)) return -1;
      if (b.pos + 32 > b.nbits) return 0;
      uint32_t len = take(&b, 16), nlen = take(&b, 16);
      if ((len ^ nlen) != 0xffff) return -1;
      const uint8_t *s = in + (b.pos >> 3);
      uint64_t avail = n - (b.pos >> 3), m = len < avail ? len : avail;
      if (o + m > cap) { *outlen = o - WIN; return 2; }
      for (uint64_t i = 0; i < m; i++) out[o++] = s[i];
      b.pos += m * 8;
      if (m < len) { *outlen = o - WIN; *endbit = b.pos; *nblocks = nb + 1; return 0; }
    } else {
      uint8_t lit[288], dist[32];
      if (type == 1) {
        for (int i = 0; i < 288; i++) lit[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
        memset(dist, 5, 32);
      } else if (!dyn_header(&b, lit, dist)) return b.pos >= b.nbits ? 0 : -1;
      build(&L, lit, 288); build(&D, dist, 32);
      for (;;) {
        uint32_t e = L.t[peek(&b, 15)];
        if (b.pos + 48 > b.nbits && b.pos + (e & 15) > b.nbits) { rc = 0; goto partial; }
        if (!e) { rc = -1; goto partial; }
        b.pos += e & 15;
        int s = e >> 4;
        if (s < 256) { if (o >= cap) { rc = 2; goto partial; } out[o++] = s; continue; }
        if (s == 256) break;
        s -= 257;
        if (s > 28) { rc = -1; goto partial; }
        int len = LB[s] + take(&b, LE[s]);
        e = D.t[peek(&b, 15)];
        if (!e || (e >> 4) > 29) { rc = b.pos + 32 > b.nbits ? 0 : -1; goto partial; }
        b.pos += e & 15;
        uint32_t d = DB[e >> 4] + take(&b, DE[e >> 4]);
        if (b.pos > b.nbits) { rc = 0; goto partial; }
        if (o + len > cap) { rc = 2; goto partial; }
        for (int i = 0; i < len; i++, o++) out[o] = out[o - d];
      }
    }
    nb++;
    if (fin) { *outlen = o - WIN; *endbit = b.pos; *nblocks = nb; return 1; }
    continue;
  partial:
    *outlen = o - WIN; *endbit = b.pos; *nblocks = nb;
    return rc;
  }
}

/* First bit >= from where a run of at least `run` blocks (or a final block that ends with the input) decodes cleanly.
 * Returns -1 if none before `to`. */
int64_t find(const uint8_t *in, uint64_t n, uint64_t from, uint64_t to, uint16_t *out, uint64_t cap, uint32_t run) {
  Block bl[4];
  uint8_t lit[288], dist[32];
  for (uint64_t p = from; p < to; p++) {
    Bits b = {in, n * 8, p};
    uint32_t h = peek(&b, 3);
    if (h & 1) continue;
    if (h == 0) {
      uint64_t q = (p + 3 + 7) & ~7ull;
      Bits c = {in, n * 8, p};
      if (peek(&c, (int)(q - p))) continue;
      c.pos = q;
      if (q + 32 > n * 8) return -1;
      uint32_t len = take(&c, 16);
      if ((len ^ take(&c, 16)) != 0xffff) continue;
    } else if (h == 4) {
      b.pos += 3;
      if (!dyn_header(&b, lit, dist)) continue;
    } else continue;
    uint64_t ol, eb; uint32_t nb;
    int rc = decode(in, n, p, out, cap, &ol, &eb, bl, 4, &nb);
    if ((rc == 1 && eb + 8 > n * 8) || ((rc == 0 || rc == 2) && nb >= run)) return (int64_t)p;
  }
  return -1;
}
