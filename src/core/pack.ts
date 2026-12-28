/**
 * Packing of the resort grids, docs/DATA-FORMAT.md. Every sample is predicted from its neighbours, what is left goes
 * through an entropy coder (rANS) with a probability table per roughness of the surroundings.
 * Packing and unpacking run through the same `walk`, so that both see the same predictions. Only operations that IEEE 754
 * rounds exactly are allowed in there: another engine has to arrive at the same bits.
 */

const PROB_BITS = 12;
const PROB = 1 << PROB_BITS;
/** The coder state stays in [LOW, LOW * 256), which fits a signed 32 bit integer. */
const LOW = 1 << 23;
/** Residuals below this have a symbol of their own, larger ones share one per half octave and carry the rest as plain bits. */
const DIRECT = 24;
const SYMBOLS = 72;
const LEVELS = 30;
const CONTEXTS = LEVELS * 2;
const PAD = 4;
const PREDICTORS = 5;
/** Side of the squares that are left out when nothing is in them. */
const TILE = 16;

export interface GridShape {
  cols: number;
  rows: number;
}

/** Steps of the values: `fine` where the mask is at least `from`, `coarse` elsewhere; all in multiples of `unit`. */
export interface Steps {
  unit: number;
  fine: number;
  coarse: number;
  from: number;
}

interface Coder {
  /** Hands over the next residual. A packer notes `wanted` and gives it back, an unpacker reads. */
  next(context: number, wanted: number): number;
  readonly packs: boolean;
}

/**
 * Goes over `v` row by row. Packing reads the values and leaves behind what unpacking will give.
 * `filled` tells which tiles hold anything but zeros; the others are passed over.
 */
function walk(v: Int32Array, { cols, rows }: GridShape, steps: Steps, mask: Uint8Array | null, filled: Int32Array | null, coder: Coder): void {
  const w = cols + 2 * PAD;
  const line = () => new Int32Array(w);
  const wide = () => new Float64Array(w);
  let v0 = line(), v1 = line(), v2 = line();
  let a0 = wide(), a1 = wide(), a2 = wide();
  // Errors of the predictors, interleaved.
  let e0 = new Float64Array(w * PREDICTORS), e1 = new Float64Array(w * PREDICTORS);
  const { fine, coarse, from } = steps;
  const packs = coder.packs;
  for (let j = 0, o = 0; j < rows; j++) {
    for (let k = 1; k <= PAD; k++) v0[PAD - k] = v1[PAD];
    let l = v0[PAD - 1], ll = l;
    let al = 0, all = 0;
    let l0 = 0, l1 = 0, l2 = 0, l3 = 0, l4 = 0;
    const tiles = filled ? (j >> 4) * Math.ceil(cols / TILE) : 0;
    for (let i = PAD; i < cols + PAD; i++, o++) {
      if (filled && ((i - PAD) & (TILE - 1)) === 0) {
        const from = i;
        while (i < cols + PAD && filled[tiles + ((i - PAD) >> 4)] === 0) i += TILE;
        if (i > from) {
          if (i > cols + PAD) i = cols + PAD;
          v0.fill(0, from, i);
          a0.fill(0, from, i);
          e0.fill(0, from * PREDICTORS, i * PREDICTORS);
          o += i - from;
          l = ll = al = all = l0 = l1 = l2 = l3 = l4 = 0;
          if (i === cols + PAD) break;
        }
      }
      const near = mask === null || mask[o] >= from;
      const s = near ? fine : coarse;
      const u = v1[i], ul = v1[i - 1], ur = v1[i + 1], uu = v2[i];
      const q = i * PREDICTORS;
      if (l === u && u === ul && u === ur && u === uu && l === ll) {
        // Level surroundings, most of the byte grids: every predictor says the same.
        const calm = 2 * (al + a1[i]) + a1[i - 1] + a1[i + 1] + all + a2[i] === 0;
        const r = coder.next((calm ? 0 : 1) + (near ? 0 : LEVELS), packs ? Math.round((v[o] - l) / s) : 0) * s;
        const x = l + r;
        v[o] = x;
        v0[i] = x;
        all = al;
        a0[i] = al = e0[q] = e0[q + 1] = e0[q + 2] = e0[q + 3] = e0[q + 4] = l0 = l1 = l2 = l3 = l4 = r < 0 ? -r : r;
        l = x;
        continue;
      }
      const p0 = 2 * l - ll, p1 = 2 * u - uu, p2 = l + u - ul, p3 = l + ur - u;
      const p4 = (p0 + p1 + 2 * p2 + 2 * p3) / 6;
      // Each predictor counts by how well it did around here.
      const f0 = l0 + e1[q - 5] + e1[q] + e1[q + 5] + 1;
      const f1 = l1 + e1[q - 4] + e1[q + 1] + e1[q + 6] + 1;
      const f2 = l2 + e1[q - 3] + e1[q + 2] + e1[q + 7] + 1;
      const f3 = l3 + e1[q - 2] + e1[q + 3] + e1[q + 8] + 1;
      const f4 = l4 + e1[q - 1] + e1[q + 4] + e1[q + 9] + 1;
      const w0 = 1 / (f0 * f0), w1 = 1 / (f1 * f1), w2 = 1 / (f2 * f2), w3 = 1 / (f3 * f3), w4 = 1 / (f4 * f4);
      const p = Math.floor((w0 * p0 + w1 * p1 + w2 * p2 + w3 * p3 + w4 * p4) / (w0 + w1 + w2 + w3 + w4) + 0.5);

      const rough = ((2 * (al + a1[i]) + a1[i - 1] + a1[i + 1] + all + a2[i]) / s + 1) | 0;
      const oct = 31 - Math.clz32(rough);
      const level = oct === 0 ? 0 : 2 * oct - 1 + ((rough >> (oct - 1)) & 1);
      const context = (level < LEVELS ? level : LEVELS - 1) + (near ? 0 : LEVELS);
      const r = coder.next(context, packs ? Math.round((v[o] - p) / s) : 0) * s;

      const x = p + r;
      v[o] = x;
      v0[i] = x;
      ll = l;
      l = x;
      all = al;
      al = r < 0 ? -r : r;
      a0[i] = al;
      e0[q] = l0 = Math.abs(p0 - x);
      e0[q + 1] = l1 = Math.abs(p1 - x);
      e0[q + 2] = l2 = Math.abs(p2 - x);
      e0[q + 3] = l3 = Math.abs(p3 - x);
      e0[q + 4] = l4 = Math.abs(p4 - x);
    }
    for (let k = 0; k < PAD; k++) v0[cols + PAD + k] = l;
    const tv = v2, ta = a2, te = e1;
    v2 = v1;
    v1 = v0;
    v0 = tv;
    a2 = a1;
    a1 = a0;
    a0 = ta;
    e1 = e0;
    e0 = te;
    if (j === 0) v2.set(v1);
  }
}

/* ------------------------------------------------------------------ bytes */

class Writer {
  private buf = new Uint8Array(1 << 16);
  length = 0;
  byte(b: number): void {
    if (this.length === this.buf.length) {
      const n = new Uint8Array(this.buf.length * 2);
      n.set(this.buf);
      this.buf = n;
    }
    this.buf[this.length++] = b;
  }
  varint(n: number): void {
    for (; n > 127; n = Math.floor(n / 128)) this.byte((n % 128) | 128);
    this.byte(n);
  }
  bytes(b: Uint8Array): void {
    for (const x of b) this.byte(x);
  }
  done(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

class Reader {
  readonly buf: Uint8Array;
  at: number;
  constructor(buf: Uint8Array, at = 0) {
    this.buf = buf;
    this.at = at;
  }
  varint(): number {
    let n = 0;
    for (let k = 1; ; k *= 128) {
      if (this.at >= this.buf.length) throw new Error('packed grid ends too early');
      const b = this.buf[this.at++];
      n += (b & 127) * k;
      if (b < 128) return n;
    }
  }
  take(n: number): Uint8Array {
    if (this.at + n > this.buf.length) throw new Error('packed grid ends too early');
    this.at += n;
    return this.buf.subarray(this.at - n, this.at);
  }
}

/* ---------------------------------------------------------------- packing */

class Packer implements Coder {
  readonly packs = true;
  private readonly symbols: number[] = [];
  private readonly counts = new Uint32Array(CONTEXTS * SYMBOLS);
  private readonly plain = new Writer();
  private bits = 0;
  private filled = 0;

  next(context: number, r: number): number {
    const z = r >= 0 ? 2 * r : -2 * r - 1;
    let s = z;
    if (z >= DIRECT) {
      const oct = 31 - Math.clz32(z);
      const n = oct - 1;
      s = DIRECT + 2 * (oct - 4) + ((z >> n) & 1);
      if (s >= SYMBOLS) throw new Error(`residual ${r} is too large`);
      for (let k = n - 1; k >= 0; k--) this.bit((z >> k) & 1);
    }
    this.symbols.push(context * SYMBOLS + s);
    this.counts[context * SYMBOLS + s]++;
    return r;
  }

  private bit(b: number): void {
    this.bits = (this.bits << 1) | b;
    if (++this.filled === 8) {
      this.plain.byte(this.bits);
      this.bits = this.filled = 0;
    }
  }

  done(): Uint8Array {
    while (this.filled) this.bit(0);
    const out = new Writer();
    const freq = new Uint32Array(this.counts.length);
    const start = new Uint32Array(this.counts.length);
    for (let c = 0; c < CONTEXTS; c++) {
      const f = scale(this.counts.subarray(c * SYMBOLS, (c + 1) * SYMBOLS));
      let used = SYMBOLS;
      while (used > 0 && f[used - 1] === 0) used--;
      out.varint(used);
      for (let s = 0, sum = 0; s < used; s++) {
        out.varint(f[s]);
        freq[c * SYMBOLS + s] = f[s];
        start[c * SYMBOLS + s] = sum;
        sum += f[s];
      }
    }
    // Last symbol first, so that the reader runs forwards.
    const back: number[] = [];
    let x = LOW;
    for (let k = this.symbols.length - 1; k >= 0; k--) {
      const f = freq[this.symbols[k]];
      const max = (LOW >> PROB_BITS) * 256 * f;
      while (x >= max) {
        back.push(x & 255);
        x >>= 8;
      }
      x = (Math.floor(x / f) << PROB_BITS) + (x % f) + start[this.symbols[k]];
    }
    for (let k = 0; k < 4; k++) {
      back.push(x & 255);
      x >>>= 8;
    }
    out.varint(back.length);
    out.bytes(Uint8Array.from(back.reverse()));
    out.bytes(this.plain.done());
    return out.done();
  }
}

/** Frequencies that add up to PROB, at least 1 for everything that occurs. */
function scale(counts: Uint32Array): Uint32Array {
  const out = new Uint32Array(counts.length);
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return out;
  let sum = 0;
  for (let i = 0; i < counts.length; i++) if (counts[i]) sum += out[i] = Math.max(1, Math.round((counts[i] * PROB) / total));
  while (sum !== PROB) {
    const d = sum > PROB ? -1 : 1;
    let best = -1;
    let cost = Infinity;
    for (let i = 0; i < counts.length; i++) {
      if (!counts[i] || out[i] + d < 1) continue;
      const c = counts[i] * Math.log2(out[i] / (out[i] + d));
      if (c < cost) {
        cost = c;
        best = i;
      }
    }
    out[best] += d;
    sum += d;
  }
  return out;
}

/* -------------------------------------------------------------- unpacking */

class Unpacker implements Coder {
  readonly packs = false;
  private readonly symbol = new Uint8Array(CONTEXTS * PROB);
  private readonly freq = new Uint16Array(CONTEXTS * PROB);
  private readonly rest = new Uint16Array(CONTEXTS * PROB);
  private readonly buf: Uint8Array;
  private at: number;
  private plain: number;
  private free = 0;
  private x = 0;

  constructor(r: Reader) {
    for (let c = 0; c < CONTEXTS; c++) {
      const used = r.varint();
      let p = c * PROB;
      for (let s = 0; s < used; s++) {
        const f = r.varint();
        for (let k = 0; k < f; k++, p++) {
          this.symbol[p] = s;
          this.freq[p] = f;
          this.rest[p] = k;
        }
      }
      if (used && p !== (c + 1) * PROB) throw new Error('packed grid has a broken table');
    }
    const n = r.varint();
    this.buf = r.buf;
    this.at = r.at;
    this.plain = r.at + n;
    if (this.plain > r.buf.length) throw new Error('packed grid ends too early');
    for (let k = 0; k < 4; k++) this.x = (this.x << 8) | this.buf[this.at++];
  }

  next(context: number): number {
    const slot = (context << PROB_BITS) | (this.x & (PROB - 1));
    let x = this.freq[slot] * (this.x >> PROB_BITS) + this.rest[slot];
    while (x < LOW && x > 0) x = (x << 8) | this.buf[this.at++];
    this.x = x;
    let z = this.symbol[slot];
    if (z >= DIRECT) {
      const oct = 4 + ((z - DIRECT) >> 1);
      z = 2 | ((z - DIRECT) & 1);
      for (let k = oct - 1; k > 0; k--) {
        z = (z << 1) | ((this.buf[this.plain] >> (7 - this.free)) & 1);
        if (++this.free === 8) {
          this.free = 0;
          this.plain++;
        }
      }
    }
    return z & 1 ? -((z + 1) >> 1) : z >> 1;
  }

  /** The coder ends in the state in which the packer began, unless something in between was damaged. */
  check(): void {
    if (this.x !== LOW) throw new Error('packed grid is damaged');
  }
}

/* ------------------------------------------------------------------ files */

const MAGIC = [0x43, 0x53, 0x47, 0x31];

export interface PackedGrid extends GridShape {
  steps: Steps;
  /** Tiles that hold something, null when all are packed. */
  filled: Int32Array | null;
  /** Horizontal bands, each packed for itself so that they can be unpacked side by side. */
  bands: { row: number; rows: number; data: Uint8Array }[];
}

/** 1 for every tile with a value other than 0, or null when nearly all of them are like that. */
function filledTiles(v: Int32Array, { cols, rows }: GridShape): Int32Array | null {
  const w = Math.ceil(cols / TILE);
  const map = new Int32Array(w * Math.ceil(rows / TILE));
  for (let j = 0, o = 0; j < rows; j++) for (let i = 0; i < cols; i++, o++) if (v[o] !== 0) map[(j >> 4) * w + (i >> 4)] = 1;
  return map.reduce((a, b) => a + b, 0) > 0.9 * map.length ? null : map;
}

const tileShape = (s: GridShape): GridShape => ({ cols: Math.ceil(s.cols / TILE), rows: Math.ceil(s.rows / TILE) });
const PLAIN: Steps = { unit: 1, fine: 1, coarse: 1, from: 0 };

/** Packs a grid. `v` afterwards holds the values that unpacking gives, and has to consist of multiples of the unit. */
export function packGrid(v: Int32Array, shape: GridShape, steps: Steps = PLAIN, mask: Uint8Array | null = null, bands = 1): Uint8Array {
  if (v.length !== shape.cols * shape.rows) throw new Error('grid does not have the size it claims');
  const { unit } = steps;
  if (unit !== 1) for (let i = 0; i < v.length; i++) v[i] /= unit;
  const filled = bands === 1 && v.length > 65536 ? filledTiles(v, shape) : null;
  const out = new Writer();
  for (const b of MAGIC) out.byte(b);
  for (const n of [shape.cols, shape.rows, unit, steps.fine, steps.coarse, steps.from, bands]) out.varint(n);
  const map = filled ? packGrid(filled, tileShape(shape)) : new Uint8Array(0);
  out.varint(map.length);
  out.bytes(map);
  const parts: Uint8Array[] = [];
  for (let b = 0; b < bands; b++) {
    const from = Math.floor((shape.rows * b) / bands) * shape.cols;
    const to = Math.floor((shape.rows * (b + 1)) / bands) * shape.cols;
    const packer = new Packer();
    walk(v.subarray(from, to), { cols: shape.cols, rows: (to - from) / shape.cols }, steps, mask?.subarray(from, to) ?? null, filled, packer);
    parts.push(packer.done());
  }
  if (unit !== 1) for (let i = 0; i < v.length; i++) v[i] *= unit;
  for (const p of parts) out.varint(p.length);
  for (const p of parts) out.bytes(p);
  return out.done();
}

export function isPacked(buf: Uint8Array): boolean {
  return MAGIC.every((b, i) => buf[i] === b);
}

export function openGrid(buf: Uint8Array): PackedGrid {
  if (!isPacked(buf)) throw new Error('not a packed grid');
  const r = new Reader(buf, MAGIC.length);
  const cols = r.varint(), rows = r.varint();
  const steps = { unit: r.varint(), fine: r.varint(), coarse: r.varint(), from: r.varint() };
  const n = r.varint();
  const map = r.take(r.varint());
  const filled = map.length ? unpackGrid(map) : null;
  const sizes = Array.from({ length: n }, () => r.varint());
  const bands = sizes.map((size, b) => {
    const row = Math.floor((rows * b) / n);
    return { row, rows: Math.floor((rows * (b + 1)) / n) - row, data: r.take(size) };
  });
  return { cols, rows, steps, filled, bands };
}

/** Unpacks one band; `mask` holds the rows of this band. */
export function unpackBand(data: Uint8Array, shape: GridShape, steps: Steps, mask: Uint8Array | null = null, filled: Int32Array | null = null): Int32Array {
  const v = new Int32Array(shape.cols * shape.rows);
  const u = new Unpacker(new Reader(data));
  walk(v, shape, steps, mask, filled, u);
  u.check();
  if (steps.unit !== 1) for (let i = 0; i < v.length; i++) v[i] *= steps.unit;
  return v;
}

export function unpackGrid(buf: Uint8Array, mask: Uint8Array | null = null): Int32Array {
  const g = openGrid(buf);
  const out = new Int32Array(g.cols * g.rows);
  for (const b of g.bands) {
    const at = b.row * g.cols;
    out.set(unpackBand(b.data, { cols: g.cols, rows: b.rows }, g.steps, mask?.subarray(at, at + b.rows * g.cols) ?? null, g.filled), at);
  }
  return out;
}
