import { describe, expect, it } from 'vitest';
import { felled, Ground } from '../src/game/ground';
import { Terrain } from '../src/world/terrain';
import { makeSyntheticResort } from '../src/world/synthetic';
import { unpackHeights } from '../src/world/codec';

const surf = { h: 0, nx: 0, ny: 0, nz: 0 };

describe('terrain surface', () => {
  const t = new Terrain(makeSyntheticResort());

  it('has normals that match finite differences everywhere, also at piste edges and the core border', () => {
    const e = 1e-3;
    for (let k = 0; k < 4000; k++) {
      const x = Math.sin(k * 12.9898) * 1300;
      const z = Math.cos(k * 78.233) * 1300;
      if (Math.abs(t.borderDistance(x, z)) < 0.01) continue;
      t.surface(x, z, surf);
      const dx = (t.height(x + e, z) - t.height(x - e, z)) / (2 * e);
      const dz = (t.height(x, z + e) - t.height(x, z - e)) / (2 * e);
      expect(Math.abs(-surf.nx / surf.ny - dx)).toBeLessThan(0.02);
      expect(Math.abs(-surf.nz / surf.ny - dz)).toBeLessThan(0.02);
    }
  });

  it('is continuous across the core border', () => {
    for (let z = -900; z < 900; z += 37) {
      expect(Math.abs(t.height(-1024.01, z) - t.height(-1023.99, z))).toBeLessThan(0.05);
    }
  });

  it('reproduces a plane within the millimetre of its heights', () => {
    const p = new Terrain(makeSyntheticResort({ plane: true, slopeDeg: 20, groomedAll: true }));
    p.surface(10.3, -45.7, surf);
    expect(surf.ny).toBeCloseTo(Math.cos((20 * Math.PI) / 180), 4);
    expect(surf.h).toBeCloseTo(620 + 45.7 * Math.tan((20 * Math.PI) / 180), 2);
  });

  it('gives hard groomed snow on the piste and deep loose snow beside it', () => {
    const s = { groomed: 0, loose: 0, density: 0, hardness: 0, shear: 0, mu: 0 };
    const p = new Terrain(makeSyntheticResort({ plane: true }));
    expect(p.snow(0, 0, s).groomed).toBe(1);
    expect(s.loose).toBeLessThan(0.04);
    expect(p.snow(200, 0, s).groomed).toBe(0);
    expect(s.loose).toBeGreaterThan(0.15);
  });
});

describe('station snow', () => {
  const t = new Terrain(makeSyntheticResort());
  const depth = (x: number, z: number) => Math.max(0, 3 - Math.hypot(x, z) / 10);
  const ground = new Ground(t, { footprints: [{ x: 0, z: 0, r: 30 }], groundAt: (x, z) => t.height(x, z) + depth(x, z) });

  it('lies on the mountain only around the station', () => {
    expect(ground.height(4, 3)).toBeCloseTo(t.height(4, 3) + 2.5, 6);
    expect(ground.height(400, 3)).toBe(t.height(400, 3));
    expect(ground.pisteDistance(4, 3)).toBe(t.pisteDistance(4, 3));
  });

  it('leaves no tree standing in it', () => {
    const trees = new Float32Array([0, 0, 12, 0.1, 20, 0, 9, 0.2, 27, 0, 14, 0.3, 200, 50, 18, 0.4]);
    expect([...felled(trees, ground)]).toEqual([...trees.slice(8)]);
    const far = trees.slice(12);
    expect(felled(far, ground)).toBe(far);
  });
});

describe('codec', () => {
  it('round-trips heights to a millimetre', () => {
    const cols = 37;
    const rows = 29;
    const mm = Int32Array.from({ length: cols * rows }, (_, k) => Math.round(900000 + 700000 * Math.sin(k * 0.37)));
    const raw = new Uint8Array(cols * rows * 3);
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const o = j * cols + i;
        const l = i ? mm[o - 1] : 0;
        const u = j ? mm[o - cols] : 0;
        const ul = i && j ? mm[o - cols - 1] : 0;
        const r = mm[o] - (l + u - ul);
        const zz = ((r << 1) ^ (r >> 31)) >>> 0;
        raw[o] = zz & 255;
        raw[o + cols * rows] = (zz >> 8) & 255;
        raw[o + 2 * cols * rows] = (zz >> 16) & 255;
      }
    const out = unpackHeights(raw, cols, rows);
    for (let k = 0; k < mm.length; k++) expect(Math.abs(out[k] - mm[k] / 1000)).toBeLessThan(0.001);
  });
});
