import { finish, type Work } from '../core/slices';

/** Compact forms of the large grids of a resort. Every program part reads the same copy, the graphics card included. */

export interface Shape {
  cols: number;
  rows: number;
}

/** Nodes across a block of heights, and nodes around it that its range covers as well. */
const BLOCK = 8;
const RIM = 2;
/** Added to all heights while a grid is filled, so that none is negative, millimetres. A multiple of 65536. */
const BIAS = 1 << 22;
const FULL = 65535;

/**
 * Heights in whole millimetres with sixteen bits a node: the lower bits of the height, whose upper bits follow from the
 * lowest height of the block of 8 x 8 nodes. Only where a wall is higher than 65 m within one block its steps are wider.
 */
export class HeightGrid implements Shape {
  readonly cols: number;
  readonly rows: number;
  /** Blocks in a row of blocks, and rows of blocks. */
  readonly across: number;
  readonly down: number;
  readonly low: Uint16Array;
  /** Lowest height of a block and of two nodes around it, in steps of that block. */
  readonly base: Int32Array;
  /** Step of a block, millimetres; negative when a block beside it has another one. */
  readonly step: Int8Array;
  /** Range of a block and of two nodes around it, metres. */
  readonly lo: Float32Array;
  readonly hi: Float32Array;
  /** Upper bits while the grid is filled. */
  private high: Uint8Array | null;

  constructor({ cols, rows }: Shape, metres?: Float32Array) {
    this.cols = cols;
    this.rows = rows;
    this.across = Math.ceil(cols / BLOCK);
    this.down = Math.ceil(rows / BLOCK);
    const n = this.across * this.down;
    this.low = new Uint16Array(cols * rows);
    this.high = new Uint8Array(cols * rows);
    this.base = new Int32Array(n);
    this.step = new Int8Array(n).fill(1);
    this.lo = new Float32Array(n);
    this.hi = new Float32Array(n);
    if (!metres) return;
    this.put(0, metres);
    this.seal();
  }

  /** Whole rows from `row` on, in any order; `seal` after the last ones. */
  put(row: number, metres: Float32Array): void {
    const { low } = this;
    const high = this.high!;
    for (let k = 0, o = row * this.cols; k < metres.length; k++, o++) {
      const v = Math.round(metres[k] * 1000) + BIAS;
      low[o] = v;
      high[o] = v >>> 16;
    }
  }

  seal(): void {
    finish(this.sealing());
  }

  *sealing(): Work {
    const { cols, rows, across, down, low, base, step } = this;
    const high = this.high!;
    this.high = null;
    for (let j = 0, b = 0; j < down; j++) {
      yield;
      const z0 = Math.max(0, j * BLOCK - RIM);
      const z1 = Math.min(rows - 1, (j + 1) * BLOCK + RIM);
      for (let i = 0; i < across; i++, b++) {
        const x0 = Math.max(0, i * BLOCK - RIM);
        const x1 = Math.min(cols - 1, (i + 1) * BLOCK + RIM);
        let least = 1 << 24;
        let most = 0;
        for (let z = z0; z <= z1; z++)
          for (let o = z * cols + x0, e = z * cols + x1; o <= e; o++) {
            const v = (high[o] << 16) | low[o];
            if (v < least) least = v;
            if (v > most) most = v;
          }
        this.lo[b] = (least - BIAS) * 0.001;
        this.hi[b] = (most - BIAS) * 0.001;
        base[b] = least - BIAS;
        step[b] = Math.min(127, Math.ceil((most - least) / FULL) || 1);
      }
    }
    const steep: number[] = [];
    for (let b = 0; b < step.length; b++) if (step[b] > 1) steep.push(b);
    // The bias does not touch the lower bits, so that all other nodes are finished.
    for (const b of steep) {
      const s = step[b];
      base[b] = Math.floor(base[b] / s);
      const i0 = (b % across) * BLOCK;
      const j0 = Math.floor(b / across) * BLOCK;
      for (let j = j0; j < Math.min(rows, j0 + BLOCK); j++)
        for (let i = i0; i < Math.min(cols, i0 + BLOCK); i++) {
          const o = j * cols + i;
          low[o] = Math.min(base[b] + FULL, Math.round((((high[o] << 16) | low[o]) - BIAS) / s));
        }
    }
    for (const b of steep) {
      const i = b % across;
      const j = Math.floor(b / across);
      for (let y = Math.max(0, j - 1); y <= Math.min(down - 1, j + 1); y++)
        for (let x = Math.max(0, i - 1); x <= Math.min(across - 1, i + 1); x++) step[y * across + x] = -Math.abs(step[y * across + x]);
    }
  }

  /** Height of a node, metres. */
  at(i: number, j: number): number {
    const b = (j >> 3) * this.across + (i >> 3);
    const q = this.base[b];
    return (q + ((this.low[j * this.cols + i] - q) & FULL)) * Math.abs(this.step[b]) * 0.001;
  }

  /** One row of heights, metres. */
  row(j: number, out: Float32Array): Float32Array {
    const { cols, across, low, base, step } = this;
    const o = j * cols;
    const r = (j >> 3) * across;
    for (let i = 0; i < cols; i += BLOCK) {
      const b = r + (i >> 3);
      const q = base[b];
      const s = Math.abs(step[b]) * 0.001;
      for (let k = i, e = Math.min(cols, i + BLOCK); k < e; k++) out[k] = (q + ((low[o + k] - q) & FULL)) * s;
    }
    return out;
  }

  /** The 4 x 4 nodes from one before (i, j) on, millimetres above the value that is returned. */
  patch(i: number, j: number, out: Float64Array): number {
    const { cols, low } = this;
    const b = (j >> 3) * this.across + (i >> 3);
    const q = this.base[b];
    let o = (j - 1) * cols + i - 1;
    if (this.step[b] > 0) {
      for (let k = 0; k < 16; k += 4, o += cols) {
        out[k] = (low[o] - q) & FULL;
        out[k + 1] = (low[o + 1] - q) & FULL;
        out[k + 2] = (low[o + 2] - q) & FULL;
        out[k + 3] = (low[o + 3] - q) & FULL;
      }
      return q;
    }
    const zero = this.at(i, j) * 1000;
    for (let k = 0; k < 16; k++) out[k] = this.at(i - 1 + (k & 3), j - 1 + (k >> 2)) * 1000 - zero;
    return zero;
  }
}

/** Nodes across a tile of bytes. */
export const TILE = 32;

interface Packed {
  data: Uint8Array;
  tiles: Int32Array;
}

function* pack({ cols, rows }: Shape, src: Uint8Array): Work<Packed> {
  const across = Math.ceil(cols / TILE);
  const tiles = new Int32Array(across * Math.ceil(rows / TILE));
  /** The value of a tile that is the same all over, otherwise -1. */
  const only = (t: number): number => {
    const i0 = (t % across) * TILE;
    const j0 = Math.floor(t / across) * TILE;
    const i1 = Math.min(cols, i0 + TILE);
    const v = src[j0 * cols + i0];
    for (let j = j0; j < Math.min(rows, j0 + TILE); j++) for (let o = j * cols + i0, e = j * cols + i1; o < e; o++) if (src[o] !== v) return -1;
    return v;
  };
  let size = 0;
  for (let t = 0; t < tiles.length; t++) {
    if (t % across === 0) yield;
    const v = only(t);
    tiles[t] = v < 0 ? size : -1 - v;
    if (v < 0) size += TILE * TILE;
  }
  const data = new Uint8Array(size);
  for (let t = 0; t < tiles.length; t++) {
    if (t % across === 0) yield;
    if (tiles[t] < 0) continue;
    const i0 = (t % across) * TILE;
    const j0 = Math.floor(t / across) * TILE;
    for (let j = j0; j < Math.min(rows, j0 + TILE); j++) data.set(src.subarray(j * cols + i0, j * cols + Math.min(cols, i0 + TILE)), tiles[t] + (j - j0) * TILE);
  }
  return { data, tiles };
}

/**
 * Bytes that repeat one value over wide areas, as everything about pistes and forests does: tiles of 32 x 32 nodes,
 * and a single number for those that are the same all over.
 */
export class ByteGrid implements Shape {
  readonly cols: number;
  readonly rows: number;
  /** The tiles that differ within, one after the other. */
  readonly data: Uint8Array;
  private readonly across: number;
  /** Start of a tile in `data`, or the only value of a tile as -1 - value. */
  private readonly tiles: Int32Array;

  constructor({ cols, rows }: Shape, src: Uint8Array | Packed) {
    this.cols = cols;
    this.rows = rows;
    this.across = Math.ceil(cols / TILE);
    const { data, tiles } = src instanceof Uint8Array ? finish(pack({ cols, rows }, src)) : src;
    this.data = data;
    this.tiles = tiles;
  }

  static *make(shape: Shape, src: Uint8Array): Work<ByteGrid> {
    return new ByteGrid(shape, yield* pack(shape, src));
  }

  /** Start of the tile of a node in `data`, or -1 - value where the whole tile has one value. */
  tile(i: number, j: number): number {
    return this.tiles[(j >> 5) * this.across + (i >> 5)];
  }

  at(i: number, j: number): number {
    const t = this.tiles[(j >> 5) * this.across + (i >> 5)];
    return t < 0 ? -1 - t : this.data[t + ((j & 31) << 5) + (i & 31)];
  }

  /** Every `every`-th byte of a row, `stride` places apart in `out` from `to` on. */
  row(j: number, out: Uint8Array, to = 0, stride = 1, every = 1): void {
    for (let i = 0, o = to; i < this.cols; i += every, o += stride) out[o] = this.at(i, j);
  }
}
