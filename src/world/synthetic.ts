import type { GridMeta, Resort, ResortMeta } from '../core/types';
import { ByteGrid, HeightGrid } from './grids';
import { hash2, noise2 } from './relief';

/**
 * A made-up 2 x 2 km slope for tests, falling towards +Z.
 * `plane` gives a perfectly flat incline for physics measurements.
 */
export function makeSyntheticResort(opts: { slopeDeg?: number; plane?: boolean; groomedAll?: boolean } = {}): Resort {
  const tan = Math.tan(((opts.slopeDeg ?? 16) * Math.PI) / 180);
  const core: GridMeta = { cols: 1024, rows: 1024, cell: 2, x0: -1024, z0: -1024 };
  const far: GridMeta = { cols: 256, rows: 256, cell: 60, x0: -7680, z0: -7680 };
  const n = { v: 0, dx: 0, dz: 0 };
  const y = (x: number, z: number) => {
    let h = 620 - z * tan;
    if (opts.plane) return h;
    h += 60 * noise2(x / 700, z / 700, n).v + 14 * noise2(x / 190 + 5, z / 190, n).v;
    h += 2.2 * noise2(x / 55 - 9, z / 55, n).v;
    const r = Math.max(0, Math.hypot(x, z) - 2200);
    return h + r * 0.12 + 260 * noise2(x / 2600 + 2, z / 2600, n).v * Math.min(1, r / 1500);
  };
  const fill = (g: GridMeta) => {
    const a = new Float32Array(g.cols * g.rows);
    for (let j = 0; j < g.rows; j++)
      for (let i = 0; i < g.cols; i++) a[j * g.cols + i] = y(g.x0 + i * g.cell, g.z0 + j * g.cell);
    return a;
  };
  const coreH = fill(core);
  const px = (z: number) => (opts.plane ? 0 : 90 * Math.sin(z / 260) + 30 * Math.sin(z / 97));
  const line: number[] = [];
  for (let z = -900; z <= 900; z += 10) line.push(px(z), z);

  const dist = new Uint8Array(core.cols * core.rows);
  const dir = new Uint8Array(core.cols * core.rows);
  const canopy = new Uint8Array(core.cols * core.rows);
  const trees: number[] = [];
  const half = 22;
  for (let j = 0; j < core.rows; j++) {
    const z = core.z0 + j * core.cell;
    const slopeX = (px(z + 1) - px(z - 1)) / 2;
    const cos = 1 / Math.hypot(1, slopeX);
    let ang = Math.atan2(1, slopeX);
    if (ang < 0) ang += Math.PI;
    for (let i = 0; i < core.cols; i++) {
      const x = core.x0 + i * core.cell;
      const d = opts.groomedAll ? 30 : half - Math.abs(x - px(z)) * cos;
      const o = j * core.cols + i;
      dist[o] = Math.max(0, Math.min(255, Math.round(128 + d * 4)));
      dir[o] = Math.min(255, Math.floor((ang / Math.PI) * 256));
      const forest = noise2(x / 160 + 40, z / 160, n).v > -0.15 && d < -6 && z > -500;
      if (forest && !opts.plane) {
        canopy[o] = 60;
        if (hash2(i, j) < 0.11) {
          trees.push(x + hash2(i + 9, j) * 2, z + hash2(i, j + 9) * 2, 9 + 15 * hash2(i + 3, j + 5), hash2(i + 7, j + 1));
        }
      }
    }
  }

  const top = coreH[0];
  const meta: ResortMeta = {
    id: 'jasna',
    name: 'Test slope',
    country: '-',
    region: '-',
    lat: 48.96,
    lon: 19.59,
    baseAltitude: 1000,
    minAltitude: 1000,
    maxAltitude: 1000 + top,
    core,
    far,
    pistes: [
      { id: 'p1', name: 'Test 1', ref: '1', difficulty: 'intermediate', groomed: true, width: 44, line, length: 1900, drop: 520 },
    ],
    lifts: [
      { id: 'l1', name: 'Test chair', type: 'chair_lift', line: [150, 880, 150, 440, 150, 0, 150, -440, 150, -880], seats: 4, speed: 5 },
    ],
    buildings: [{ poly: [40, 905, 60, 905, 60, 918, 40, 918], height: 6, kind: 'hut', name: 'Test hut' }],
    courses: [{ id: 'c1', name: 'Test GS', discipline: 'GS', line, sections: [{ name: 'Start', at: 0 }], length: 1900, drop: 520 }],
    places: [],
    spawns: [
      { name: 'Top', x: px(-890), z: -890, heading: Math.PI, kind: 'piste' },
      { name: 'Wild', x: 400, z: -880, heading: Math.PI, kind: 'freeride' },
    ],
    attribution: [],
  };
  return {
    meta,
    rasters: {
      core: new HeightGrid(core, coreH), far: fill(far), trees: new Float32Array(trees),
      pisteDist: new ByteGrid(core, dist), pisteDir: new ByteGrid(core, dir), canopy: new ByteGrid(core, canopy),
    },
  };
}
