import type { Resort, ResortId, ResortMeta } from '../core/types';

/** Raster decoding for docs/DATA-FORMAT.md. Runs in the browser and in Node. */

async function gunzip(buf: ArrayBuffer): Promise<Uint8Array> {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Heights: millimetres, Lorenzo predictor, zigzag, three byte planes. */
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

/** Bytes: horizontal delta per row. */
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

export async function decodeResort(
  meta: ResortMeta,
  files: Record<(typeof RESORT_FILES)[number], ArrayBuffer>,
): Promise<Resort> {
  const [core, far, dist, dir, canopy, trees] = await Promise.all(RESORT_FILES.map((f) => gunzip(files[f])));
  const c = meta.core;
  return {
    meta,
    rasters: {
      core: unpackHeights(core, c.cols, c.rows),
      far: unpackHeights(far, meta.far.cols, meta.far.rows),
      pisteDist: unpackBytes(dist, c.cols, c.rows),
      pisteDir: unpackBytes(dir, c.cols, c.rows),
      canopy: unpackBytes(canopy, c.cols, c.rows),
      trees: unpackTrees(trees, meta),
    },
  };
}

export async function loadResort(id: ResortId, onProgress?: (fraction: number) => void): Promise<Resort> {
  const base = `${import.meta.env.BASE_URL}resorts/${id}/`;
  const meta = (await (await fetch(base + 'meta.json')).json()) as ResortMeta;
  let done = 0;
  const entries = await Promise.all(
    RESORT_FILES.map(async (f) => {
      const res = await fetch(base + f);
      if (!res.ok) throw new Error(`${f}: HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      onProgress?.(++done / RESORT_FILES.length);
      return [f, buf] as const;
    }),
  );
  return decodeResort(meta, Object.fromEntries(entries) as Record<(typeof RESORT_FILES)[number], ArrayBuffer>);
}
