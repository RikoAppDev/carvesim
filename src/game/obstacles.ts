import type { Resort } from '../core/types';
import { replaced, stationZones } from '../lifts/layout';

const CELL = 16;

export interface Hit {
  kind: 'tree' | 'pylon' | 'building';
  /** Push-out direction in the ground plane and penetration, metres. */
  nx: number;
  nz: number;
  depth: number;
}

/** Trees, lift towers and buildings in a uniform grid; queries cost a handful of distance checks. */
export class Obstacles {
  private readonly cells = new Map<number, number[]>();
  private readonly circles: Float32Array;
  private readonly kinds: Uint8Array;
  private readonly walls: { poly: number[]; height: number; x0: number; z0: number; x1: number; z1: number }[] = [];
  private readonly wallCells = new Map<number, number[]>();
  private readonly hit: Hit = { kind: 'tree', nx: 0, nz: 0, depth: 0 };
  /** Start building, finish arch and boards of the course that is set, x, z, radius. */
  course: ArrayLike<number> = [];

  /** `solids`: x, z, radius of towers and machinery as they are drawn. */
  constructor(resort: Resort, ...solids: ArrayLike<number>[]) {
    const t = resort.rasters.trees;
    const nTrees = t.length / 4;
    const n = nTrees + solids.reduce((a, s) => a + s.length / 3, 0);
    this.circles = new Float32Array(n * 3);
    this.kinds = new Uint8Array(n);
    for (let i = 0; i < nTrees; i++) {
      // Trunk radius from height: spruce diameter at breast height is about 1.6 % of the height.
      this.put(i, t[i * 4], t[i * 4 + 1], 0.1 + t[i * 4 + 2] * 0.009, 0);
    }
    let k = nTrees;
    for (const s of solids) for (let i = 0; i < s.length; i += 3) this.put(k++, s[i], s[i + 1], s[i + 2], 1);
    const zones = stationZones(resort);
    for (const b of resort.meta.buildings) {
      if (replaced(b.poly, zones)) continue;
      const w = { poly: b.poly, height: b.height, x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
      for (let i = 0; i < b.poly.length; i += 2) {
        w.x0 = Math.min(w.x0, b.poly[i]);
        w.x1 = Math.max(w.x1, b.poly[i]);
        w.z0 = Math.min(w.z0, b.poly[i + 1]);
        w.z1 = Math.max(w.z1, b.poly[i + 1]);
      }
      const id = this.walls.push(w) - 1;
      for (let cx = Math.floor((w.x0 - 1) / CELL); cx <= Math.floor((w.x1 + 1) / CELL); cx++)
        for (let cz = Math.floor((w.z0 - 1) / CELL); cz <= Math.floor((w.z1 + 1) / CELL); cz++) push(this.wallCells, key(cx, cz), id);
    }
  }

  private put(i: number, x: number, z: number, r: number, kind: number): void {
    this.circles[i * 3] = x;
    this.circles[i * 3 + 1] = z;
    this.circles[i * 3 + 2] = r;
    this.kinds[i] = kind;
    push(this.cells, key(Math.floor(x / CELL), Math.floor(z / CELL)), i);
  }

  /** Deepest overlap of a circle with an obstacle, or null. The returned object is reused. */
  query(x: number, z: number, radius: number): Hit | null {
    let best = 0;
    const h = this.hit;
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cz - 1; j <= cz + 1; j++) {
        const list = this.cells.get(key(i, j));
        if (!list) continue;
        for (const c of list) {
          const d = this.touch(this.circles, c * 3, x, z, radius, best);
          if (d > best) {
            best = d;
            h.kind = this.kinds[c] === 0 ? 'tree' : 'pylon';
          }
        }
      }
    }
    for (let c = 0; c < this.course.length; c += 3) {
      const d = this.touch(this.course, c, x, z, radius, best);
      if (d > best) {
        best = d;
        h.kind = 'pylon';
      }
    }
    const walls = this.wallCells.get(key(cx, cz));
    if (walls) {
      for (const w of walls) {
        const b = this.walls[w];
        if (x < b.x0 - radius || x > b.x1 + radius || z < b.z0 - radius || z > b.z1 + radius) continue;
        const p = b.poly;
        let inside = false;
        let near = Infinity;
        let nx = 0;
        let nz = 0;
        for (let a = 0, q = p.length - 2; a < p.length; q = a, a += 2) {
          if (p[a + 1] > z !== p[q + 1] > z && x < ((p[q] - p[a]) * (z - p[a + 1])) / (p[q + 1] - p[a + 1]) + p[a]) inside = !inside;
          const ex = p[q] - p[a];
          const ez = p[q + 1] - p[a + 1];
          const t = Math.max(0, Math.min(1, ((x - p[a]) * ex + (z - p[a + 1]) * ez) / (ex * ex + ez * ez || 1)));
          const dx = x - p[a] - t * ex;
          const dz = z - p[a + 1] - t * ez;
          const d = Math.hypot(dx, dz);
          if (d < near) {
            near = d;
            nx = dx / (d || 1);
            nz = dz / (d || 1);
          }
        }
        const depth = inside ? near + radius : radius - near;
        if (depth > best) {
          best = depth;
          h.kind = 'building';
          h.nx = inside ? -nx : nx;
          h.nz = inside ? -nz : nz;
          h.depth = depth;
        }
      }
    }
    return best > 0 ? h : null;
  }

  /** Overlap with one circle; writes direction and depth when it is deeper than `best`. */
  private touch(c: ArrayLike<number>, i: number, x: number, z: number, radius: number, best: number): number {
    const dx = x - c[i];
    const dz = z - c[i + 1];
    const r = radius + c[i + 2];
    const d2 = dx * dx + dz * dz;
    if (d2 >= r * r) return 0;
    const d = Math.sqrt(d2) || 1e-3;
    if (r - d > best) {
      this.hit.nx = dx / d;
      this.hit.nz = dz / d;
      this.hit.depth = r - d;
    }
    return r - d;
  }

  /** Metres of branches between a and b. The lowest ones of a snowy spruce reach about a seventh of its height to the side. */
  branches(ax: number, az: number, bx: number, bz: number): number {
    const l = Math.hypot(bx - ax, bz - az) || 1;
    const ux = (bx - ax) / l;
    const uz = (bz - az) / l;
    let sum = 0;
    for (let i = Math.floor((Math.min(ax, bx) - 4) / CELL); i <= Math.floor((Math.max(ax, bx) + 4) / CELL); i++) {
      for (let j = Math.floor((Math.min(az, bz) - 4) / CELL); j <= Math.floor((Math.max(az, bz) + 4) / CELL); j++) {
        for (const c of this.cells.get(key(i, j)) ?? []) {
          if (this.kinds[c] !== 0) continue;
          const x = this.circles[c * 3] - ax;
          const z = this.circles[c * 3 + 1] - az;
          const r = Math.min(3, (this.circles[c * 3 + 2] - 0.1) * 16);
          const across = x * uz - z * ux;
          if (Math.abs(across) >= r) continue;
          const along = x * ux + z * uz;
          const half = Math.sqrt(r * r - across * across);
          sum += Math.max(0, Math.min(l, along + half) - Math.max(0, along - half));
        }
      }
    }
    return sum;
  }

  /** Share of the way from a to b that is free of buildings, 1 when nothing is in between. */
  sight(ax: number, az: number, bx: number, bz: number, y: number, ground: (x: number, z: number) => number): number {
    let free = 1;
    const dx = bx - ax;
    const dz = bz - az;
    const steps = Math.ceil(Math.hypot(dx, dz) / (CELL * 0.5)) + 1;
    for (let i = 0; i <= steps; i++) {
      const list = this.wallCells.get(key(Math.floor((ax + (dx * i) / steps) / CELL), Math.floor((az + (dz * i) / steps) / CELL)));
      if (!list) continue;
      for (const w of list) {
        const b = this.walls[w];
        const p = b.poly;
        for (let a = 0, q = p.length - 2; a < p.length; q = a, a += 2) {
          const ex = p[a] - p[q];
          const ez = p[a + 1] - p[q + 1];
          const den = dx * ez - dz * ex;
          if (Math.abs(den) < 1e-6) continue;
          const t = ((p[q] - ax) * ez - (p[q + 1] - az) * ex) / den;
          const u = ((p[q] - ax) * dz - (p[q + 1] - az) * dx) / den;
          if (t < 0 || t >= free || u < 0 || u > 1) continue;
          // Eaves plus roof: a camera above that looks over the house.
          if (y < ground(ax + dx * t, az + dz * t) + b.height + 4) free = t;
        }
      }
    }
    return free;
  }
}

function key(cx: number, cz: number): number {
  return (cx + 4096) * 8192 + (cz + 4096);
}

function push(m: Map<number, number[]>, k: number, v: number): void {
  const l = m.get(k);
  if (l) l.push(v);
  else m.set(k, [v]);
}
