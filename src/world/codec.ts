import { isPacked, openGrid, unpackBand, type GridShape, type Steps } from '../core/pack';
import { sliced } from '../core/slices';
import type { Resort, ResortMeta } from '../core/types';
import { ByteGrid, HeightGrid } from './grids';

/** Raster decoding for docs/DATA-FORMAT.md. Runs in the browser and in Node. */

async function gunzip(buf: ArrayBuffer): Promise<Uint8Array> {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Heights as build.py writes them: millimetres, Lorenzo predictor, zigzag, three byte planes. */
export function unpackHeights(raw: Uint8Array, cols: number, rows: number): Float32Array {
  const n = cols * rows;
  if (raw.length !== n * 3) throw new Error(`height raster has ${raw.length} bytes, expected ${n * 3}`);
  const out = new Float32Array(n);
  let prev = new Int32Array(cols);
  let cur = new Int32Array(cols);
  for (let j = 0, o = 0; j < rows; j++) {
    let left = 0;
    let upLeft = 0;
    for (let i = 0; i < cols; i++, o++) {
      const u = raw[o] | (raw[o + n] << 8) | (raw[o + 2 * n] << 16);
      const up = prev[i];
      const v = left + up - upLeft + ((u >>> 1) ^ -(u & 1));
      cur[i] = v;
      left = v;
      upLeft = up;
      out[o] = v * 0.001;
    }
    const t = prev;
    prev = cur;
    cur = t;
  }
  return out;
}

/** Bytes as build.py writes them: horizontal delta per row. */
export function unpackBytes(raw: Uint8Array, cols: number, rows: number): Uint8Array {
  if (raw.length !== cols * rows) throw new Error(`byte raster has ${raw.length} bytes, expected ${cols * rows}`);
  const out = new Uint8Array(raw.length);
  for (let j = 0, o = 0; j < rows; j++) {
    let left = 0;
    for (let i = 0; i < cols; i++, o++) {
      left = (left + raw[o]) & 255;
      out[o] = left;
    }
  }
  return out;
}

/** Trees: planes x u16, z u16 (0.1 m from the core origin), height u8 (0.2 m), seed u8. */
export function unpackTrees(raw: Uint8Array, meta: ResortMeta): Float32Array {
  const n = raw.length / 6;
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = meta.core.x0 + (raw[i] | (raw[n + i] << 8)) * 0.1;
    out[i * 4 + 1] = meta.core.z0 + (raw[2 * n + i] | (raw[3 * n + i] << 8)) * 0.1;
    out[i * 4 + 2] = raw[4 * n + i] * 0.2;
    out[i * 4 + 3] = raw[5 * n + i] / 255;
  }
  return out;
}

export const RESORT_FILES = ['core.bin', 'far.bin', 'pistedist.bin', 'pistedir.bin', 'canopy.bin', 'trees.bin'] as const;

export type ResortFile = (typeof RESORT_FILES)[number];

/** One band of a packed grid, on its way to be unpacked. */
export interface BandJob {
  data: Uint8Array;
  shape: GridShape;
  steps: Steps;
  mask: Uint8Array | null;
  filled: Int32Array | null;
  /** Heights leave as metres, everything else as bytes. */
  metres: boolean;
}

export function unpackJob(j: BandJob): Float32Array | Uint8Array {
  const v = unpackBand(j.data, j.shape, j.steps, j.mask, j.filled);
  if (!j.metres) return Uint8Array.from(v);
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] * 0.001;
  return out;
}

type Unpack = (job: BandJob) => Promise<Float32Array | Uint8Array> | Float32Array | Uint8Array;

/** Unpacks the bands of a grid; `put` takes them as they come. */
async function grid(buf: ArrayBuffer, shape: GridShape, metres: boolean, mask: Uint8Array | null, unpack: Unpack, put: (row: number, band: Float32Array | Uint8Array) => void): Promise<void> {
  const g = openGrid(new Uint8Array(buf));
  if (g.cols !== shape.cols || g.rows !== shape.rows) throw new Error(`grid is ${g.cols} x ${g.rows}, expected ${shape.cols} x ${shape.rows}`);
  await Promise.all(
    g.bands.map(async (b) => {
      const at = b.row * g.cols;
      const rows = mask?.subarray(at, at + b.rows * g.cols) ?? null;
      put(b.row, await unpack({ data: b.data, shape: { cols: g.cols, rows: b.rows }, steps: g.steps, mask: rows, filled: g.filled, metres }));
    }),
  );
}

/** Files may still be on their way; each grid is unpacked as soon as what it needs is there. */
export async function decodeResort(meta: ResortMeta, files: Record<ResortFile, ArrayBuffer | Promise<ArrayBuffer>>, unpack: Unpack = unpackJob): Promise<Resort> {
  const c = meta.core;
  const near = async () => {
    const buf = await files['core.bin'];
    if (!isPacked(new Uint8Array(buf, 0, 4))) return new HeightGrid(c, unpackHeights(await gunzip(buf), c.cols, c.rows));
    const mask = await dist;
    const out = new HeightGrid(c);
    await grid(buf, c, true, mask, unpack, (row, band) => out.put(row, band as Float32Array));
    await sliced(out.sealing());
    return out;
  };
  const horizon = async () => {
    const buf = await files['far.bin'];
    const g = meta.far;
    if (!isPacked(new Uint8Array(buf, 0, 4))) return unpackHeights(await gunzip(buf), g.cols, g.rows);
    const out = new Float32Array(g.cols * g.rows);
    await grid(buf, g, true, null, unpack, (row, band) => out.set(band, row * g.cols));
    return out;
  };
  const bytes = async (f: ResortFile) => {
    const buf = await files[f];
    if (!isPacked(new Uint8Array(buf, 0, 4))) return unpackBytes(await gunzip(buf), c.cols, c.rows);
    const out = new Uint8Array(c.cols * c.rows);
    await grid(buf, c, false, null, unpack, (row, band) => out.set(band, row * c.cols));
    return out;
  };
  const compact = async (from: Promise<Uint8Array>) => sliced(ByteGrid.make(c, await from));
  const dist = bytes('pistedist.bin');
  const [core, far, pisteDist, pisteDir, canopy, trees] = await Promise.all([
    near(),
    horizon(),
    compact(dist),
    compact(bytes('pistedir.bin')),
    compact(bytes('canopy.bin')),
    (async () => unpackTrees(await gunzip(await files['trees.bin']), meta))(),
  ]);
  return { meta, rasters: { core, far, pisteDist, pisteDir, canopy, trees } };
}
