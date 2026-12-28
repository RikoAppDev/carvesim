import { isPacked, openGrid, unpackBand, type GridShape, type Steps } from '../core/pack';
import type { Resort, ResortMeta } from '../core/types';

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

async function grid<T extends Float32Array | Uint8Array>(buf: ArrayBuffer, shape: GridShape, out: T, mask: Uint8Array | null, unpack: Unpack): Promise<T> {
  const g = openGrid(new Uint8Array(buf));
  if (g.cols !== shape.cols || g.rows !== shape.rows) throw new Error(`grid is ${g.cols} x ${g.rows}, expected ${shape.cols} x ${shape.rows}`);
  const metres = out instanceof Float32Array;
  await Promise.all(
    g.bands.map(async (b) => {
      const at = b.row * g.cols;
      const rows = mask?.subarray(at, at + b.rows * g.cols) ?? null;
      out.set(await unpack({ data: b.data, shape: { cols: g.cols, rows: b.rows }, steps: g.steps, mask: rows, filled: g.filled, metres }), at);
    }),
  );
  return out;
}

/** Files may still be on their way; each grid is unpacked as soon as what it needs is there. */
export async function decodeResort(meta: ResortMeta, files: Record<ResortFile, ArrayBuffer | Promise<ArrayBuffer>>, unpack: Unpack = unpackJob): Promise<Resort> {
  const heights = async (f: ResortFile, g: GridShape, mask: Promise<Uint8Array> | null) => {
    const buf = await files[f];
    if (!isPacked(new Uint8Array(buf, 0, 4))) return unpackHeights(await gunzip(buf), g.cols, g.rows);
    return grid(buf, g, new Float32Array(g.cols * g.rows), await mask, unpack);
  };
  const c = meta.core;
  const bytes = async (f: ResortFile) => {
    const buf = await files[f];
    if (!isPacked(new Uint8Array(buf, 0, 4))) return unpackBytes(await gunzip(buf), c.cols, c.rows);
    return grid(buf, c, new Uint8Array(c.cols * c.rows), null, unpack);
  };
  const dist = bytes('pistedist.bin');
  const [core, far, pisteDist, pisteDir, canopy, trees] = await Promise.all([
    heights('core.bin', c, dist),
    heights('far.bin', meta.far, null),
    dist,
    bytes('pistedir.bin'),
    bytes('canopy.bin'),
    (async () => unpackTrees(await gunzip(await files['trees.bin']), meta))(),
  ]);
  return { meta, rasters: { core, far, pisteDist, pisteDir, canopy, trees } };
}
