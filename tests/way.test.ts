import { describe, expect, it } from 'vitest';
import type { ResortMeta, SnowSample, SurfaceSample } from '../src/core/types';
import { standingRoom, type Site } from '../src/game/spawns';
import { WAY_SLOPE, WayFinder, type Way } from '../src/game/way';
import type { Terrain } from '../src/world/terrain';

interface Ground {
  height(x: number, z: number): number;
  /** Metres inside (+) or outside (-) the edge of a run. */
  piste(x: number, z: number): number;
  rock?(x: number, z: number): number;
  /** Trunks, x, z, radius. */
  trunks?: number[][];
}

const LINE = [100, -200, 100, 200];

function site(g: Ground): Site {
  const meta = { lifts: [], pistes: [{ line: LINE }], spawns: [], buildings: [] } as unknown as ResortMeta;
  const terrain = {
    meta,
    height: g.height,
    surface(x: number, z: number, out: SurfaceSample) {
      const e = 0.25;
      const gx = (g.height(x + e, z) - g.height(x - e, z)) / (2 * e);
      const gz = (g.height(x, z + e) - g.height(x, z - e)) / (2 * e);
      out.ny = 1 / Math.sqrt(1 + gx * gx + gz * gz);
      out.nx = -gx * out.ny;
      out.nz = -gz * out.ny;
      out.h = g.height(x, z);
      return out;
    },
    snow(_x: number, _z: number, out: SnowSample) {
      return Object.assign(out, { groomed: 1, loose: 0, density: 400, hardness: 4e7, shear: 9e4, mu: 0.04 });
    },
    pisteDistance: g.piste,
    borderDistance: () => 1000,
    rock: g.rock ?? (() => 0),
  } as unknown as Terrain;
  const solid: Site['solid'] = (x, z, r) => {
    let best: { nx: number; nz: number; depth: number } | null = null;
    for (const [tx, tz, tr] of g.trunks ?? []) {
      const d = Math.hypot(x - tx, z - tz) || 1e-6;
      const depth = r + tr - d;
      if (depth > (best?.depth ?? 0)) best = { nx: (x - tx) / d, nz: (z - tz) / d, depth };
    }
    return best;
  };
  return { terrain, ground: terrain, solid };
}

function find(s: Site): Way | null {
  const f = new WayFinder(s, s.terrain.meta);
  f.start(0, 0);
  while (!f.step(5));
  return f.way;
}

/** A run whose edge is the line x = 90, the slope falls towards it. */
const piste = (x: number) => Math.max(-32, x - 90);

describe('way to the run', () => {
  it('goes straight there over open snow and ends inside the edge', () => {
    const w = find(site({ height: (x) => -0.2 * x, piste }))!;
    const n = w.pts.length;
    expect(piste(w.pts[n - 2])).toBeGreaterThan(1);
    expect(piste(w.pts[n - 2])).toBeLessThan(6);
    expect(w.length).toBeLessThan(105);
    /* Skis across a slope that falls to the east. */
    expect(Math.abs(Math.sin(w.heading))).toBeLessThan(0.05);
    expect(w.seconds).toBeGreaterThan(w.length / 1.5);
  });

  it('walks round a row of trees at a distance from their branches', () => {
    const trunks = Array.from({ length: 41 }, (_, i) => [40, i * 1.2 - 30, 0.2]);
    const w = find(site({ height: (x) => -0.1 * x, piste, trunks }))!;
    let least = Infinity;
    for (let i = 0; i < w.pts.length; i += 2) for (const [x, z, r] of trunks) least = Math.min(least, Math.hypot(w.pts[i] - x, w.pts[i + 1] - z) - r);
    expect(least).toBeGreaterThan(1.2);
  });

  it('never crosses ground that is too steep, and takes the ramp instead', () => {
    /* A step of 20 m on 45 degrees at x = 40 .. 60, with a gentle ramp north of z = -40. */
    const height = (x: number, z: number) => {
      const t = Math.max(0, Math.min(1, (x - 40) / (z < -40 ? 45 : 20)));
      return -20 * t;
    };
    const s = site({ height, piste });
    const w = find(s)!;
    const surf = { h: 0, nx: 0, ny: 1, nz: 0 };
    let steepest = 0;
    let north = 0;
    for (let i = 0; i < w.pts.length; i += 2) {
      steepest = Math.max(steepest, (Math.acos(s.ground.surface(w.pts[i], w.pts[i + 1], surf).ny) * 180) / Math.PI);
      north = Math.min(north, w.pts[i + 1]);
    }
    expect(steepest).toBeLessThanOrEqual(WAY_SLOPE);
    expect(north).toBeLessThan(-40);
  });

  it('finds none across a band of rock without a gap', () => {
    expect(find(site({ height: (x) => -0.2 * x, piste, rock: (x) => (x > 40 && x < 50 ? 1 : 0) }))).toBeNull();
  });

  it('finds none when there is no run within reach', () => {
    expect(find(site({ height: (x) => -0.2 * x, piste: () => -32 }))).toBeNull();
  });
});

describe('getting up beside a tree', () => {
  /* The slope falls to the south, the trunk stands at the origin. */
  const height = (_x: number, z: number) => -z * 0.35;
  const s = site({ height, piste: () => 10, trunks: [[0, 0, 0.12]] });

  it.each([
    ['above', 0.02, -0.4],
    ['below', 0.03, 0.42],
    ['to the left', -0.41, 0.05],
    ['to the right', 0.41, -0.05],
  ])('somebody who lies %s the trunk stays on that side', (_side, x, z) => {
    const room = standingRoom(s, x, z + 0.5, Math.PI / 2, { x, z })!;
    /* Nearest point of the way to the trunk, not counting what the body touches already. */
    let near = Infinity;
    for (let t = 0; t <= 1; t += 0.02) near = Math.min(near, Math.hypot(x + (room.x - x) * t, z + (room.z - z) * t));
    expect(near).toBeGreaterThan(0.2);
    expect(s.solid(room.x, room.z, 0.5)).toBeNull();
  });
});
