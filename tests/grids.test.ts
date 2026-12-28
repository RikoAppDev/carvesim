import { describe, expect, it } from 'vitest';
import { ByteGrid, HeightGrid } from '../src/world/grids';
import { bspline } from '../src/world/terrain';

const shape = { cols: 101, rows: 77 };

function heights(wall: number): Float32Array {
  const h = new Float32Array(shape.cols * shape.rows);
  for (let j = 0; j < shape.rows; j++)
    for (let i = 0; i < shape.cols; i++) h[j * shape.cols + i] = Math.round((-900 + 31 * i - 4 * j + 9 * Math.sin(i * j) + (i > 60 && j > 40 ? wall : 0)) * 1000) / 1000;
  return h;
}

describe('heights in 16 bits', () => {
  it('keeps every millimetre, also below zero and across the borders of blocks', () => {
    const h = heights(0);
    const steep = new Float32Array(h.length);
    for (let k = 0; k < h.length; k++) steep[k] = Math.round(h[k] * 100) / 1000;
    const g = new HeightGrid(shape, steep);
    expect(g.step.every((s) => s === 1)).toBe(true);
    for (let j = 0; j < shape.rows; j++) for (let i = 0; i < shape.cols; i++) expect(Math.abs(g.at(i, j) - steep[j * shape.cols + i])).toBeLessThan(1e-4);
  });

  it('widens the steps only beside a high wall', () => {
    const h = heights(400);
    const g = new HeightGrid(shape, h);
    const row = new Float32Array(shape.cols);
    let widest = 0;
    for (let j = 0; j < shape.rows; j++) {
      g.row(j, row);
      for (let i = 0; i < shape.cols; i++) {
        const step = Math.abs(g.step[(j >> 3) * g.across + (i >> 3)]);
        widest = Math.max(widest, step);
        expect(Math.abs(row[i] - h[j * shape.cols + i])).toBeLessThan(step * 0.0005 + 4e-4);
      }
    }
    expect(widest).toBeGreaterThan(6);
    expect(widest).toBeLessThan(15);
  });

  it('takes its rows in any order', () => {
    const h = heights(400);
    const g = new HeightGrid(shape);
    g.put(30, h.subarray(30 * shape.cols));
    g.put(0, h.subarray(0, 30 * shape.cols));
    g.seal();
    const whole = new HeightGrid(shape, h);
    expect(g.low).toEqual(whole.low);
    expect(g.base).toEqual(whole.base);
  });

  it('gives the same surface as the plain numbers', () => {
    const h = heights(400);
    const g = new HeightGrid(shape, h);
    const meta = { ...shape, cell: 2, x0: -50, z0: 10 };
    const a = { v: 0, dx: 0, dz: 0 };
    const b = { v: 0, dx: 0, dz: 0 };
    for (let k = 0; k < 4000; k++) {
      const x = -52 + ((k * 7.317) % 206);
      const z = 8 + ((k * 3.911) % 156);
      bspline(h, meta, x, z, a);
      bspline(g, meta, x, z, b);
      expect(Math.abs(a.v - b.v)).toBeLessThan(0.008);
      expect(Math.hypot(a.dx - b.dx, a.dz - b.dz)).toBeLessThan(0.012);
    }
  });
});

describe('bytes in tiles', () => {
  it('returns every byte and stores only the tiles that differ within', () => {
    const src = new Uint8Array(shape.cols * shape.rows).fill(7);
    for (let j = 20; j < 50; j++) for (let i = 70; i < 101; i++) src[j * shape.cols + i] = (i * j) & 255;
    const g = new ByteGrid(shape, src);
    for (let j = 0; j < shape.rows; j++) for (let i = 0; i < shape.cols; i++) expect(g.at(i, j)).toBe(src[j * shape.cols + i]);
    expect(g.data.length).toBe(4 * 32 * 32);
    const out = new Uint8Array(4 * 51);
    g.row(30, out, 1, 4, 2);
    for (let i = 0; i < 51; i++) expect(out[i * 4 + 1]).toBe(src[30 * shape.cols + i * 2]);
  });
});
