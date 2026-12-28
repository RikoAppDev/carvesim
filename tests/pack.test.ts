import { describe, expect, it } from 'vitest';
import { packMesh, unpackMesh } from '../src/core/mesh-pack';
import { isPacked, openGrid, packGrid, unpackBand, unpackGrid } from '../src/core/pack';

/** Repeatable random numbers, 0..1. */
function dice(seed: number): () => number {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

/** Hills with a rough patch, mm. */
function hills(cols: number, rows: number): Int32Array {
  const r = dice(7);
  return Int32Array.from({ length: cols * rows }, (_, o) => {
    const i = o % cols;
    const j = Math.floor(o / cols);
    return Math.round(900000 * Math.sin(i / 60) * Math.cos(j / 45) + 40000 * Math.sin(i / 7 + j / 11) + (i > cols / 2 ? 900 * r() : 0));
  });
}

describe('packed grids', () => {
  it('gives back every value when nothing is rounded', () => {
    const shape = { cols: 143, rows: 97 };
    const v = hills(shape.cols, shape.rows);
    const b = packGrid(v.slice(), shape);
    expect(isPacked(b)).toBe(true);
    expect(unpackGrid(b)).toEqual(v);
    expect(b.length).toBeLessThan(v.length * 2);
  });

  it('keeps extreme values, single rows, single columns and one value', () => {
    for (const [cols, rows] of [[1, 1], [1, 50], [50, 1], [9, 9]]) {
      const r = dice(cols * 100 + rows);
      const v = Int32Array.from({ length: cols * rows }, () => Math.floor((r() - 0.5) * 2 ** 26));
      expect(unpackGrid(packGrid(v.slice(), { cols, rows }))).toEqual(v);
    }
  });

  it('rounds only where the mask allows it, and never by more than half a step', () => {
    const shape = { cols: 120, rows: 110 };
    const v = hills(shape.cols, shape.rows);
    const mask = Uint8Array.from(v, (_, o) => (o % shape.cols) * 2);
    const w = v.slice();
    const b = packGrid(w, shape, { unit: 1, fine: 1, coarse: 10, from: 104 }, mask, 4);
    const u = unpackGrid(b, mask);
    expect(u).toEqual(w);
    let largest = 0;
    u.forEach((x, o) => {
      if (mask[o] >= 104) expect(x).toBe(v[o]);
      else largest = Math.max(largest, Math.abs(x - v[o]));
    });
    expect(largest).toBeGreaterThan(0);
    expect(largest).toBeLessThanOrEqual(5);
  });

  it('unpacks the bands one by one, in any order', () => {
    const shape = { cols: 80, rows: 90 };
    const v = hills(shape.cols, shape.rows);
    const g = openGrid(packGrid(v.slice(), shape, { unit: 1, fine: 1, coarse: 1, from: 0 }, null, 4));
    expect(g.bands).toHaveLength(4);
    const out = new Int32Array(v.length);
    for (const b of [...g.bands].reverse()) out.set(unpackBand(b.data, { cols: g.cols, rows: b.rows }, g.steps, null, g.filled), b.row * g.cols);
    expect(out).toEqual(v);
  });

  it('stores large empty areas in almost nothing', () => {
    const shape = { cols: 400, rows: 300 };
    const v = new Int32Array(shape.cols * shape.rows);
    for (let j = 100; j < 140; j++) for (let i = 50; i < 90; i++) v[j * 400 + i] = 4 * ((i * j) % 60);
    const b = packGrid(v.slice(), shape, { unit: 4, fine: 1, coarse: 1, from: 0 });
    expect(unpackGrid(b)).toEqual(v);
    expect(b.length).toBeLessThan(2600);
  });

  it('notices damage', () => {
    const shape = { cols: 90, rows: 90 };
    const b = packGrid(hills(90, 90), shape);
    b[Math.floor(b.length * 0.7)] ^= 0x55;
    expect(() => unpackGrid(b)).toThrow();
  });
});

describe('packed mesh', () => {
  // Two small parts laid out like public/models/skier.bin, with the padding between and behind them.
  const load = async (): Promise<ArrayBuffer> => {
    const r = dice(3);
    const meshes: Record<string, Record<string, number>> = {};
    let at = 0;
    const room = (bytes: number) => {
      const start = at;
      at = (at + bytes + 3) & ~3;
      return start;
    };
    for (const [name, verts, tris] of [['suit', 701, 1300], ['head', 233, 407]] as const)
      meshes[name] = { verts, tris, position: room(verts * 6), normal: room(verts * 4), uv: room(verts * 4), bones: room(verts * 4), weights: room(verts * 4), zone: room(verts), index: room(tris * 6) };
    const text = new TextEncoder().encode(JSON.stringify({ meshes }).padEnd(1000));
    const out = new Uint8Array(1004 + at);
    new DataView(out.buffer).setUint32(0, 1000, true);
    out.set(text, 4);
    for (const m of Object.values(meshes))
      for (const [o, n] of [[m.position, m.verts * 6], [m.normal, m.verts * 4], [m.uv, m.verts * 4], [m.bones, m.verts * 4], [m.weights, m.verts * 4], [m.zone, m.verts], [m.index, m.tris * 6]])
        for (let i = 0, v = 0; i < n; i++) out[1004 + o + i] = v += Math.floor(r() * 9) - 4;
    return out.buffer;
  };
  const gzip = (b: Uint8Array) => new Response(new Blob([b as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();

  it('is the same after the way through the build and back', async () => {
    const plain = await load();
    const raw = new Uint8Array(plain);
    const sent = await gzip(packMesh(raw));
    const back = new Uint8Array(await unpackMesh(sent));
    expect(back.every((x, i) => x === raw[i])).toBe(true);
    // Nothing but padding may be missing at the end.
    expect(raw.subarray(back.length).every((x) => x === 0)).toBe(true);
  });

  it('loses nothing of the figure of the game', async () => {
    const { readFileSync } = await import('node:fs' as string);
    const raw = new Uint8Array(readFileSync(new URL('../public/models/skier.bin', import.meta.url)));
    const back = new Uint8Array(await unpackMesh(await gzip(packMesh(raw))));
    expect(raw.findIndex((x, i) => x !== (back[i] ?? 0))).toBe(-1);
  });

  it('takes the file as it is in public/ too', async () => {
    const plain = await load();
    expect(await unpackMesh(plain)).toBe(plain);
  });
});
