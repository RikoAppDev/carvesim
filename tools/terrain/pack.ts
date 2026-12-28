/**
 * Packs the grids of public/resorts for the download, the last step after build.py, install.py and the preview.
 *   node tools/terrain/pack.ts [resort...]          packs what is still as build.py wrote it and tells what that changes
 *   node tools/terrain/pack.ts plain <file>         writes one packed grid as build.py wrote it to the standard output
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { isPacked, packGrid, unpackGrid, type GridShape, type Steps } from '../../src/core/pack.ts';

interface Grid extends GridShape {
  cell: number;
}

/** Runs keep their millimetres. Six metres beside them the snow relief of the game is many times rougher than the step. */
const CORE: Steps = { unit: 1, fine: 1, coarse: 10, from: 128 - 4 * 6 };
const FAR: Steps = { unit: 1, fine: 100, coarse: 100, from: 0 };
const BYTES: Steps = { unit: 1, fine: 1, coarse: 1, from: 0 };
const CORE_BANDS = 4;

const HEIGHTS = new Set(['core.bin', 'far.bin']);
const FILES = ['pistedist.bin', 'core.bin', 'far.bin', 'pistedir.bin', 'canopy.bin'];

function readHeights(raw: Uint8Array, { cols, rows }: GridShape): Int32Array {
  const n = cols * rows;
  const v = new Int32Array(n);
  for (let j = 0, o = 0; j < rows; j++)
    for (let i = 0; i < cols; i++, o++) {
      const u = raw[o] | (raw[o + n] << 8) | (raw[o + 2 * n] << 16);
      v[o] = (i ? v[o - 1] : 0) + (j ? v[o - cols] : 0) - (i && j ? v[o - cols - 1] : 0) + ((u >>> 1) ^ -(u & 1));
    }
  return v;
}

function writeHeights(v: Int32Array, { cols, rows }: GridShape): Uint8Array {
  const n = cols * rows;
  const raw = new Uint8Array(3 * n);
  for (let j = 0, o = 0; j < rows; j++)
    for (let i = 0; i < cols; i++, o++) {
      const d = v[o] - (i ? v[o - 1] : 0) - (j ? v[o - cols] : 0) + (i && j ? v[o - cols - 1] : 0);
      const u = (d << 1) ^ (d >> 31);
      raw[o] = u;
      raw[o + n] = u >> 8;
      raw[o + 2 * n] = u >> 16;
    }
  return raw;
}

function readBytes(raw: Uint8Array, { cols, rows }: GridShape): Int32Array {
  const v = new Int32Array(cols * rows);
  for (let j = 0, o = 0; j < rows; j++) for (let i = 0, l = 0; i < cols; i++, o++) v[o] = l = (l + raw[o]) & 255;
  return v;
}

function writeBytes(v: Int32Array, { cols, rows }: GridShape): Uint8Array {
  const raw = new Uint8Array(v.length);
  for (let j = 0, o = 0; j < rows; j++) for (let i = 0; i < cols; i++, o++) raw[o] = v[o] - (i ? v[o - 1] : 0);
  return raw;
}

/** Values of a grid file in either form. */
function read(path: string, shape: GridShape): Int32Array {
  const b = readFileSync(path);
  const name = basename(path);
  if (!isPacked(b)) return (HEIGHTS.has(name) ? readHeights : readBytes)(gunzipSync(b), shape);
  return unpackGrid(b, name === 'core.bin' ? Uint8Array.from(read(join(dirname(path), 'pistedist.bin'), shape)) : null);
}

/* ------------------------------------------------------------------ report */

/** Value, slope and curvature of the B-spline over a grid in the middle between the samples and at them. */
function surface(d: Float64Array, w: number, o: number, half: number, cell: number, out: Float64Array): void {
  const a = half ? [1 / 48, 23 / 48, 23 / 48, 1 / 48] : [1 / 6, 4 / 6, 1 / 6, 0];
  const b = half ? [-1 / 8, -5 / 8, 5 / 8, 1 / 8] : [-1 / 2, 0, 1 / 2, 0];
  const c = half ? [1 / 2, -1 / 2, -1 / 2, 1 / 2] : [1, -2, 1, 0];
  out.fill(0);
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 4; i++) {
      const h = d[o + (j - 1) * w + i - 1];
      out[0] += a[j] * a[i] * h;
      out[1] += (a[j] * b[i] * h) / cell;
      out[2] += (b[j] * a[i] * h) / cell;
      out[3] += (a[j] * c[i] * h) / (cell * cell);
      out[4] += (c[j] * a[i] * h) / (cell * cell);
    }
}

function report(id: string, name: string, before: Int32Array, after: Int32Array, g: Grid, dist: Uint8Array): void {
  const w = g.cols;
  const e = Float64Array.from(before, (v, i) => (after[i] - v) / 1000);
  const own = Float64Array.from(before, (v) => v / 1000);
  const s = new Float64Array(5);
  const t = new Float64Array(5);
  for (const [zone, of] of name === 'core.bin' ? ([['runs and 6 m beside', true], ['open ground', false]] as const) : ([['all', false]] as const)) {
    let n = 0, high = 0, h2 = 0, slope = 0, g2 = 0, bend = 0, k2 = 0, own2 = 0;
    for (let j = 3; j < g.rows - 3; j++)
      for (let i = 3; i < w - 3; i++) {
        const o = j * w + i;
        if (name === 'core.bin' && dist[o] >= CORE.from !== of) continue;
        for (const half of [0, 1]) {
          surface(e, w, o, half, g.cell, s);
          surface(own, w, o, half, g.cell, t);
          n++;
          high = Math.max(high, Math.abs(s[0]));
          h2 += s[0] * s[0];
          const q = Math.hypot(s[1], s[2]);
          slope = Math.max(slope, q);
          g2 += q * q;
          const k = Math.max(Math.abs(s[3]), Math.abs(s[4]));
          bend = Math.max(bend, k);
          k2 += k * k;
          own2 += Math.max(Math.abs(t[3]), Math.abs(t[4])) ** 2;
        }
      }
    let largest = 0;
    e.forEach((x, o) => {
      if (name !== 'core.bin' || dist[o] >= CORE.from === of) largest = Math.max(largest, Math.abs(x));
    });
    const deg = (x: number) => ((Math.atan(x) * 180) / Math.PI).toFixed(3);
    console.log(
      `  ${id} ${name} ${zone}: sample ${(largest * 1000).toFixed(0)} mm at most; surface ${(high * 1000).toFixed(2)} mm at most, ${(Math.sqrt(h2 / n) * 1000).toFixed(2)} mm rms; ` +
        `slope ${deg(slope)}° at most, ${deg(Math.sqrt(g2 / n))}° rms; curvature ${bend.toFixed(5)} 1/m at most, ${Math.sqrt(k2 / n).toFixed(5)} rms (the ground itself ${Math.sqrt(own2 / n).toFixed(5)} rms)`,
    );
  }
}

/* -------------------------------------------------------------------- main */

const root = join(import.meta.dirname, '../..');
const args = process.argv.slice(2);
if (args[0] === 'plain') {
  const meta = JSON.parse(readFileSync(join(dirname(args[1]), 'meta.json'), 'utf8')) as { core: Grid; far: Grid };
  const name = basename(args[1]);
  const g = name === 'far.bin' ? meta.far : meta.core;
  process.stdout.write((HEIGHTS.has(name) ? writeHeights : writeBytes)(read(args[1], g), g));
} else {
  const ids = args.length ? args : (JSON.parse(readFileSync(join(root, 'public/resorts/index.json'), 'utf8')) as string[]);
  for (const id of ids) {
    const dir = join(root, 'public/resorts', id);
    const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as { core: Grid; far: Grid };
    const dist = Uint8Array.from(read(join(dir, 'pistedist.bin'), meta.core));
    for (const name of FILES) {
      const path = join(dir, name);
      const old = readFileSync(path);
      // Packing heights twice would add up the roundings.
      if (isPacked(old)) {
        console.log(`${id} ${name} is packed already`);
        continue;
      }
      const g = name === 'far.bin' ? meta.far : meta.core;
      const before = read(path, g);
      const v = before.slice();
      const steps = name === 'core.bin' ? CORE : name === 'far.bin' ? FAR : { ...BYTES, unit: v.every((x) => x % 4 === 0) ? 4 : 1 };
      const mask = name === 'core.bin' ? dist : null;
      const out = packGrid(v, g, steps, mask, name === 'core.bin' ? CORE_BANDS : 1);
      const again = unpackGrid(out, mask);
      if (!again.every((x, i) => x === v[i])) throw new Error(`${path}: unpacks to something else`);
      if (!HEIGHTS.has(name) && !again.every((x, i) => x === before[i])) throw new Error(`${path}: is not the same any more`);
      writeFileSync(path, out);
      console.log(`${id} ${name}: ${old.length} -> ${out.length} bytes, ${((100 * (old.length - out.length)) / old.length).toFixed(1)} % less`);
      if (HEIGHTS.has(name)) report(id, name, before, v, g, dist);
    }
  }
}
