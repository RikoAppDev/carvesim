import { finish, type Work } from '../core/slices';
import type { Impact, Resort } from '../core/types';
import { replaced, stationZones } from '../lifts/layout';
import { BODY } from '../props/bodies';
import type { NetRun } from '../props/nets';
import { footprint } from '../props/plan';
import { flagsOf, HIDES, NET, type Shapes } from './occluders';
import { boughs, treeHeight, treeSeed, treeVariant, treeWidth, trunkRadius } from '../render/tree-outline';

export type Solid = 'tree' | 'pylon' | 'building' | 'person';

export interface Hit extends Impact {
  kind: Solid;
  /** Share of the way that was free. */
  t: number;
  /** Nearest point of the axis of the body and its half thickness, metres. */
  x: number;
  z: number;
  r: number;
  padded: boolean;
  /** The long side of a wall or a board, not a post. */
  flat: boolean;
}

/** Boughs around a point. */
export interface Boughs {
  /** 0 outside, 1 where they are as thick as they get. */
  density: number;
  /** From the trunk to the point. */
  nx: number;
  nz: number;
  /** Trunk, height and crown radius near the snow. */
  x: number;
  z: number;
  h: number;
  r: number;
}

/** Part of the body with which a marker is hit, -1 (left) .. 1 (right). */
export interface MarkerHit {
  index: number;
  side: number;
}

/** Where a point lies beside a net. */
export interface NetHit {
  run: NetRun | null;
  /** Place along the net, in columns. */
  u: number;
  /** Distance beyond the front row, away from the course, and the direction in which it grows. */
  d: number;
  nx: number;
  nz: number;
}

/** Where markers stand and which are still up. */
export interface MarkerField {
  readonly count: number;
  readonly at: Float32Array;
  readonly up: Uint8Array;
}

/** Heights between which boughs touch a skier, m. */
const LOW = 0.35;
const HIGH = 1.75;
/** Trees up to this height bend instead of standing like a post. */
export const SAPLING = 3;
/** Most that a mesh hangs out of the line of its poles, m. */
const SLACK = 0.2;
/** Rows of a net and the bulge of the last one, m. */
const DEEP = 10;
/** Values per tree: x, z, trunk radius, radius of the boughs, height. */
const TREE = 5;
/** Values per wall: both ends, outward normal, height. */
const WALL = 7;
/** Half thickness of the rails around the queues, whose posts reach up to here, m. */
const RAIL = 0.085;
const RAIL_TOP = 1.05;

const box = new Float64Array(4);
/** Result of `cross`: share of the way, normal, nearest point and whether it lies on a long side. */
const met = new Float64Array(6);

/** Fixed bodies sorted into square cells. */
class Grid {
  private readonly x0: number;
  private readonly z0: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly start: Uint32Array;
  private readonly items: Uint32Array;

  /** `bounds` writes the extent of item i into `box`. */
  constructor(private readonly cell: number, n: number, bounds: (i: number) => void) {
    let x0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      bounds(i);
      x0 = Math.min(x0, box[0]);
      z0 = Math.min(z0, box[1]);
      x1 = Math.max(x1, box[2]);
      z1 = Math.max(z1, box[3]);
    }
    this.x0 = n ? x0 : 0;
    this.z0 = n ? z0 : 0;
    this.cols = n ? Math.floor((x1 - x0) / cell) + 1 : 0;
    this.rows = n ? Math.floor((z1 - z0) / cell) + 1 : 0;
    this.start = new Uint32Array(this.cols * this.rows + 1);
    const each = (f: (c: number, i: number) => void) => {
      for (let i = 0; i < n; i++) {
        bounds(i);
        const [a, b, c, d] = [this.col(box[0]), this.row(box[1]), this.col(box[2]), this.row(box[3])];
        for (let z = b; z <= d; z++) for (let x = a; x <= c; x++) f(z * this.cols + x, i);
      }
    };
    each((c) => void this.start[c + 1]++);
    for (let c = 0; c < this.cols * this.rows; c++) this.start[c + 1] += this.start[c];
    const next = this.start.slice();
    this.items = new Uint32Array(this.start[this.cols * this.rows]);
    each((c, i) => void (this.items[next[c]++] = i));
  }

  private col(x: number): number {
    return Math.floor((x - this.x0) / this.cell);
  }

  private row(z: number): number {
    return Math.floor((z - this.z0) / this.cell);
  }

  /** Items in the cells that touch the rectangle; one that spans several cells can appear twice. */
  gather(x0: number, z0: number, x1: number, z1: number, out: Int32Array): number {
    const a = Math.max(0, this.col(x0));
    const b = Math.min(this.cols - 1, this.col(x1));
    const c = Math.max(0, this.row(z0));
    const d = Math.min(this.rows - 1, this.row(z1));
    let n = 0;
    for (let z = c; z <= d; z++) {
      const e = this.start[z * this.cols + b + 1];
      for (let k = this.start[z * this.cols + a]; k < e && n < out.length; k++) out[n++] = this.items[k];
    }
    return n;
  }
}

/** Trunk and lowest boughs of every tree. */
export function* stems(resort: Resort, height: (x: number, z: number) => number): Work<Float32Array> {
  const src = resort.rasters.trees;
  const n = src.length / 4;
  const t = new Float32Array(n * TREE);
  for (let i = 0; i < n; i++) {
    if (i % 1000 === 0) yield;
    const x = src[i * 4];
    const z = src[i * 4 + 1];
    const h = treeHeight(src[i * 4 + 2]);
    const a = treeSeed(src[i * 4 + 3], i);
    const v = treeVariant(a, x, z, h, resort.meta.baseAltitude + height(x, z));
    const w = treeWidth(a);
    t[i * TREE] = x;
    t[i * TREE + 1] = z;
    t[i * TREE + 2] = trunkRadius(v, h, w, 0.9);
    t[i * TREE + 3] = boughs(v, h, w, LOW, HIGH);
    t[i * TREE + 4] = h;
  }
  return t;
}

/** Distance of a point from a segment. */
function apart(x: number, z: number, ax: number, az: number, bx: number, bz: number): number {
  const ex = bx - ax;
  const ez = bz - az;
  const l = ex * ex + ez * ez;
  const t = l > 0 ? Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l)) : 0;
  return Math.hypot(x - ax - t * ex, z - az - t * ez);
}

/**
 * First contact of a point that moves from p by d with a segment that is R thick on all sides. Writes the share of
 * the way, the normal and the nearest point of the segment; false without a contact or when the point moves away.
 */
function cross(px: number, pz: number, dx: number, dz: number, ax: number, az: number, bx: number, bz: number, R: number): boolean {
  const ex = bx - ax;
  const ez = bz - az;
  const l2 = ex * ex + ez * ez;
  const near = (x: number, z: number): number => (l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l2)) : 0);
  let t = 2;
  const u = near(px, pz);
  if ((px - ax - u * ex) ** 2 + (pz - az - u * ez) ** 2 <= R * R) t = 0;
  else {
    const l = Math.sqrt(l2);
    if (l > 0) {
      const mx = -ez / l;
      const mz = ex / l;
      const s = (px - ax) * mx + (pz - az) * mz;
      const v = dx * mx + dz * mz;
      if (v !== 0) {
        const q = ((s > 0 ? R : -R) - s) / v;
        if (q >= 0 && q <= 1) {
          const w = ((px + dx * q - ax) * ex + (pz + dz * q - az) * ez) / l2;
          if (w >= 0 && w <= 1) t = q;
        }
      }
    }
    const a = dx * dx + dz * dz;
    if (a > 0)
      for (let k = 0; k < (l > 0 ? 2 : 1); k++) {
        const fx = px - (k ? bx : ax);
        const fz = pz - (k ? bz : az);
        const b = fx * dx + fz * dz;
        const c = fx * fx + fz * fz - R * R;
        const e = b * b - a * c;
        if (b >= 0 || e < 0) continue;
        const q = (-b - Math.sqrt(e)) / a;
        if (q >= 0 && q < t) t = q;
      }
  }
  if (t > 1) return false;
  const x = px + dx * t;
  const z = pz + dz * t;
  const w = near(x, z);
  const cx = ax + w * ex;
  const cz = az + w * ez;
  let nx = x - cx;
  let nz = z - cz;
  let d = Math.hypot(nx, nz);
  if (d < 1e-6) {
    nx = -dx;
    nz = -dz;
    d = Math.hypot(nx, nz) || 1;
  }
  nx /= d;
  nz /= d;
  if ((dx !== 0 || dz !== 0) && dx * nx + dz * nz >= 0) return false;
  met[0] = t;
  met[1] = nx;
  met[2] = nz;
  met[3] = cx;
  met[4] = cz;
  met[5] = l2 > 0.25 && w > 0 && w < 1 ? 1 : 0;
  return true;
}

/** Trees, posts, boards, walls, markers and nets, each where it is drawn. Nothing here allocates while skiing. */
export class Obstacles {
  /** x, z, trunk radius, radius of the boughs near the snow, height. */
  readonly trees: Float32Array;
  private readonly forest: Grid;
  readonly fixed: Float32Array;
  private readonly fixedGrid: Grid;
  readonly walls: Float32Array;
  private readonly wallGrid: Grid;
  private readonly houses: { poly: number[]; height: number }[] = [];
  private readonly markerGrid: Grid;
  private extra: ArrayLike<number> = [];
  private extraGrid: Grid | null = null;
  private runs: readonly NetRun[] = [];
  private hung = new Int32Array(0);
  private netGrid: Grid | null = null;
  /** Last search in which a piece of net was met: it lies in more than one cell. */
  private met = new Int32Array(0);
  private search = 0;

  private readonly found = new Int32Array(4096);
  private readonly hit: Hit = { kind: 'tree', nx: 0, nz: 0, depth: 0, t: 1, x: 0, z: 0, r: 0, padded: false, flat: false };
  private readonly leaves: Boughs = { density: 0, nx: 0, nz: 0, x: 0, z: 0, h: 0, r: 0 };
  private readonly pole: MarkerHit = { index: -1, side: 0 };
  private readonly caught: NetHit = { run: null, u: 0, d: 0, nx: 1, nz: 0 };

  /** `height` of the ground or the finished `stems`; `posts`: x, z, radius of towers and machinery; `bodies`: lists of `Bodies`. */
  constructor(
    resort: Resort,
    height: ((x: number, z: number) => number) | Float32Array,
    posts: ArrayLike<number> = [],
    private readonly markers: MarkerField = { count: 0, at: new Float32Array(0), up: new Uint8Array(0) },
    ...bodies: ArrayLike<number>[]
  ) {
    const t = (this.trees = height instanceof Float32Array ? height : finish(stems(resort, height)));
    this.forest = new Grid(10, t.length / TREE, (i) => {
      box[0] = box[2] = t[i * TREE];
      box[1] = box[3] = t[i * TREE + 1];
    });

    const total = posts.length / 3 + bodies.reduce((s, b) => s + b.length / BODY, 0);
    const f = (this.fixed = new Float32Array(total * BODY));
    let o = 0;
    for (let i = 0; i < posts.length; i += 3, o += BODY) f.set([posts[i], posts[i + 1], posts[i], posts[i + 1], posts[i + 2], 0, 50, 0], o);
    for (const b of bodies) {
      f.set(b, o);
      o += b.length;
    }
    this.fixedGrid = grid(f);

    const zones = stationZones(resort);
    const walls: number[] = [];
    for (const b of resort.meta.buildings) {
      const p = replaced(b.poly, zones) ? null : footprint(b.poly);
      if (!p) continue;
      this.houses.push({ poly: p, height: b.height });
      let area = 0;
      for (let a = 0, q = p.length - 2; a < p.length; q = a, a += 2) area += p[q] * p[a + 1] - p[a] * p[q + 1];
      const s = area > 0 ? 1 : -1;
      for (let a = 0, q = p.length - 2; a < p.length; q = a, a += 2) {
        const ex = p[a] - p[q];
        const ez = p[a + 1] - p[q + 1];
        const l = Math.hypot(ex, ez);
        if (l > 0.01) walls.push(p[q], p[q + 1], p[a], p[a + 1], (ez / l) * s, (-ex / l) * s, b.height);
      }
    }
    const w = (this.walls = new Float32Array(walls));
    this.wallGrid = new Grid(16, w.length / WALL, (i) => {
      box[0] = Math.min(w[i * WALL], w[i * WALL + 2]);
      box[1] = Math.min(w[i * WALL + 1], w[i * WALL + 3]);
      box[2] = Math.max(w[i * WALL], w[i * WALL + 2]);
      box[3] = Math.max(w[i * WALL + 1], w[i * WALL + 3]);
    });
    this.houseGrid = new Grid(24, this.houses.length, (i) => {
      const p = this.houses[i].poly;
      box[0] = box[1] = Infinity;
      box[2] = box[3] = -Infinity;
      for (let a = 0; a < p.length; a += 2) {
        box[0] = Math.min(box[0], p[a]);
        box[1] = Math.min(box[1], p[a + 1]);
        box[2] = Math.max(box[2], p[a]);
        box[3] = Math.max(box[3], p[a + 1]);
      }
    });
    this.markerGrid = new Grid(16, markers.count, (i) => {
      box[0] = box[2] = markers.at[i * 3];
      box[1] = box[3] = markers.at[i * 3 + 2];
    });
  }
  private readonly houseGrid: Grid;

  /** Counts the courses that were set. */
  course = 0;

  /** Structures and nets of the course that is set; empty lists without one. */
  setCourse(bodies: ArrayLike<number>, runs: readonly NetRun[]): void {
    this.course++;
    this.extra = bodies;
    this.extraGrid = bodies.length ? grid(bodies) : null;
    this.runs = runs;
    const list: number[] = [];
    runs.forEach((r, k) => {
      for (let i = 0; i + 1 < r.n; i++) list.push(k, i);
    });
    const h = (this.hung = new Int32Array(list));
    this.met = new Int32Array(h.length / 2);
    this.search = 0;
    this.netGrid = h.length
      ? new Grid(12, h.length / 2, (i) => {
          const s = runs[h[i * 2]];
          const c = h[i * 2 + 1];
          box[0] = Math.min(s.x[c], s.x[c + 1]);
          box[1] = Math.min(s.z[c], s.z[c + 1]);
          box[2] = Math.max(s.x[c], s.x[c + 1]);
          box[3] = Math.max(s.z[c], s.z[c + 1]);
        })
      : null;
  }

  /** Free distance around a point, up to `max`, m; negative within boughs or a wall. */
  room(x: number, z: number, max: number): number {
    const { found } = this;
    let d = max;
    // Boughs reach up to 3.6 m out of a trunk.
    let n = this.forest.gather(x - d - 3.6, z - d - 3.6, x + d + 3.6, z + d + 3.6, found);
    const t = this.trees;
    for (let k = 0; k < n; k++) {
      const o = found[k] * TREE;
      const dx = t[o] - x;
      const dz = t[o + 1] - z;
      const r = Math.max(t[o + 2], t[o + 3]);
      if (dx * dx + dz * dz < (d + r) * (d + r)) d = Math.sqrt(dx * dx + dz * dz) - r;
    }
    d = this.roomOf(this.fixed, this.fixedGrid, x, z, d);
    if (this.extraGrid) d = this.roomOf(this.extra, this.extraGrid, x, z, d);
    const w = this.walls;
    const e = Math.max(0.5, d);
    n = this.wallGrid.gather(x - e, z - e, x + e, z + e, found);
    for (let k = 0; k < n; k++) {
      const o = found[k] * WALL;
      d = Math.min(d, apart(x, z, w[o], w[o + 1], w[o + 2], w[o + 3]));
    }
    n = this.markerGrid.gather(x - e, z - e, x + e, z + e, found);
    const { at, up } = this.markers;
    for (let k = 0; k < n; k++) if (up[found[k]]) d = Math.min(d, Math.hypot(at[found[k] * 3] - x, at[found[k] * 3 + 2] - z));
    if (this.netGrid) {
      n = this.netGrid.gather(x - e - DEEP, z - e - DEEP, x + e + DEEP, z + e + DEEP, found);
      for (let k = 0; k < n; k++) {
        const o = found[k] * 2;
        const s = this.runs[this.hung[o]];
        const c = this.hung[o + 1];
        d = Math.min(d, apart(x, z, s.x[c], s.z[c], s.x[c + 1], s.z[c + 1]) - (s.rows - 1) * s.gap - s.bulged - SLACK);
      }
    }
    return d;
  }

  private roomOf(b: ArrayLike<number>, g: Grid, x: number, z: number, d: number): number {
    const e = Math.max(0.5, d);
    const n = g.gather(x - e, z - e, x + e, z + e, this.found);
    for (let k = 0; k < n; k++) {
      const o = this.found[k] * BODY;
      d = Math.min(d, apart(x, z, b[o], b[o + 1], b[o + 2], b[o + 3]) - b[o + 4]);
    }
    return d;
  }

  /**
   * First hard body on the way from a to b of somebody `radius` wide who fills the heights from..to over the snow.
   * Saplings are not hard. The returned object is reused.
   */
  sweep(ax: number, az: number, bx: number, bz: number, radius: number, from = 0, to = 1.7): Hit | null {
    const { hit, found } = this;
    const dx = bx - ax;
    const dz = bz - az;
    hit.t = 2;
    const x0 = Math.min(ax, bx) - radius - 0.5;
    const z0 = Math.min(az, bz) - radius - 0.5;
    const x1 = Math.max(ax, bx) + radius + 0.5;
    const z1 = Math.max(az, bz) + radius + 0.5;
    let n = this.forest.gather(x0, z0, x1, z1, found);
    const t = this.trees;
    for (let k = 0; k < n; k++) {
      const o = found[k] * TREE;
      if (t[o + 4] < SAPLING || t[o + 4] < from) continue;
      if (cross(ax, az, dx, dz, t[o], t[o + 1], t[o], t[o + 1], radius + t[o + 2])) this.keep('tree', t[o + 2], radius, false, ax + dx * met[0], az + dz * met[0]);
    }
    this.sweepOf(this.fixed, this.fixedGrid, x0, z0, x1, z1, ax, az, dx, dz, radius, from, to);
    if (this.extraGrid) this.sweepOf(this.extra, this.extraGrid, x0, z0, x1, z1, ax, az, dx, dz, radius, from, to);
    n = this.wallGrid.gather(x0, z0, x1, z1, found);
    const w = this.walls;
    for (let k = 0; k < n; k++) {
      const o = found[k] * WALL;
      if (from > w[o + 6] + 2) continue;
      const out = dx * w[o + 4] + dz * w[o + 5];
      if (out > 0 || (out === 0 && (dx !== 0 || dz !== 0))) continue;
      if (cross(ax, az, dx, dz, w[o], w[o + 1], w[o + 2], w[o + 3], radius) && met[1] * w[o + 4] + met[2] * w[o + 5] > 0)
        this.keep('building', 0, radius, false, ax + dx * met[0], az + dz * met[0]);
    }
    return hit.t <= 1 ? hit : null;
  }

  private sweepOf(b: ArrayLike<number>, g: Grid, x0: number, z0: number, x1: number, z1: number, ax: number, az: number, dx: number, dz: number, radius: number, from: number, to: number): void {
    const n = g.gather(x0, z0, x1, z1, this.found);
    for (let k = 0; k < n; k++) {
      const o = this.found[k] * BODY;
      if (from > b[o + 6] || to < b[o + 5]) continue;
      if (cross(ax, az, dx, dz, b[o], b[o + 1], b[o + 2], b[o + 3], radius + b[o + 4]))
        this.keep(b[o + 7] === 2 ? 'person' : 'pylon', b[o + 4], radius, b[o + 7] === 1, ax + dx * met[0], az + dz * met[0]);
    }
  }

  /** Takes over the contact in `met` if it is the earliest, or the deepest among those at the start of the way. */
  private keep(kind: Solid, r: number, radius: number, padded: boolean, x: number, z: number): void {
    const h = this.hit;
    const depth = radius + r - Math.hypot(x - met[3], z - met[4]);
    if (met[0] > h.t || (met[0] === h.t && depth <= h.depth)) return;
    h.kind = kind;
    h.t = met[0];
    h.nx = met[1];
    h.nz = met[2];
    h.x = met[3];
    h.z = met[4];
    h.r = r;
    h.depth = depth;
    h.padded = padded;
    h.flat = met[5] === 1;
  }

  /** Deepest overlap of a circle with something hard, or null. The returned object is reused. */
  query(x: number, z: number, radius: number): Hit | null {
    const inside = this.housed(x, z);
    if (!inside) return this.sweep(x, z, x, z, radius);
    inside.depth += radius;
    return inside;
  }

  /** The way out for somebody who is inside a building, or null. */
  housed(x: number, z: number): Hit | null {
    const n = this.houseGrid.gather(x, z, x, z, this.found);
    for (let k = 0; k < n; k++) {
      const p = this.houses[this.found[k]].poly;
      let inside = false;
      let near = Infinity;
      const h = this.hit;
      for (let a = 0, q = p.length - 2; a < p.length; q = a, a += 2) {
        if (p[a + 1] > z !== p[q + 1] > z && x < ((p[q] - p[a]) * (z - p[a + 1])) / (p[q + 1] - p[a + 1]) + p[a]) inside = !inside;
        const ex = p[q] - p[a];
        const ez = p[q + 1] - p[a + 1];
        const t = Math.max(0, Math.min(1, ((x - p[a]) * ex + (z - p[a + 1]) * ez) / (ex * ex + ez * ez || 1)));
        const dx = p[a] + t * ex - x;
        const dz = p[a + 1] + t * ez - z;
        const d = Math.hypot(dx, dz);
        if (d >= near) continue;
        near = d;
        h.nx = dx / (d || 1);
        h.nz = dz / (d || 1);
        h.x = x + dx;
        h.z = z + dz;
      }
      if (!inside) continue;
      h.kind = 'building';
      h.t = 0;
      h.r = 0;
      h.depth = near;
      h.padded = false;
      h.flat = true;
      return h;
    }
    return null;
  }

  /** Boughs at a point `y` over the snow, or null. Overlapping trees count with the thickest one. */
  foliage(x: number, z: number, y = 0): Boughs | null {
    const { leaves: b, found, trees: t } = this;
    b.density = 0;
    const n = this.forest.gather(x - 3.6, z - 3.6, x + 3.6, z + 3.6, found);
    for (let k = 0; k < n; k++) {
      const o = found[k] * TREE;
      const dx = x - t[o];
      const dz = z - t[o + 1];
      const h = t[o + 4];
      const r = t[o + 3] * Math.max(0, 1 - Math.max(0, y) / h);
      if (r <= 0 || dx * dx + dz * dz >= (r + 0.15) * (r + 0.15)) continue;
      const d = Math.hypot(dx, dz);
      // Twigs at the rim, thick boughs from half way in.
      const q = Math.min(1, ((r + 0.15 - d) / r) * 1.5);
      const density = q * (0.45 + 0.55 * q) * Math.min(1, r / 0.6);
      if (density <= b.density) continue;
      b.density = density;
      b.nx = dx / (d || 1);
      b.nz = dz / (d || 1);
      b.x = t[o];
      b.z = t[o + 1];
      b.h = h;
      b.r = r;
    }
    return b.density > 0 ? b : null;
  }

  /** Marker that still stands within `reach` of the way from a to b, or null. */
  marker(ax: number, az: number, bx: number, bz: number, reach: number): MarkerHit | null {
    const { found, pole } = this;
    const { at, up } = this.markers;
    const n = this.markerGrid.gather(Math.min(ax, bx) - reach, Math.min(az, bz) - reach, Math.max(ax, bx) + reach, Math.max(az, bz) + reach, found);
    const dx = bx - ax;
    const dz = bz - az;
    const l = Math.hypot(dx, dz) || 1;
    for (let k = 0; k < n; k++) {
      const i = found[k];
      if (!up[i] || apart(at[i * 3], at[i * 3 + 2], ax, az, bx, bz) > reach) continue;
      pole.index = i;
      pole.side = Math.max(-1, Math.min(1, ((at[i * 3 + 2] - az) * dx - (at[i * 3] - ax) * dz) / l / reach));
      return pole;
    }
    return null;
  }

  /** Net along which a point lies within `reach`, or null; beyond its ends there is none. */
  net(x: number, z: number, reach: number): NetHit | null {
    if (!this.netGrid) return null;
    const { found, caught, hung } = this;
    const n = this.netGrid.gather(x - reach, z - reach, x + reach, z + reach, found);
    let near = reach;
    caught.run = null;
    for (let k = 0; k < n; k++) {
      const o = found[k] * 2;
      const run = this.runs[hung[o]];
      const c = hung[o + 1];
      const ax = run.x[c];
      const az = run.z[c];
      const ex = run.x[c + 1] - ax;
      const ez = run.z[c + 1] - az;
      const w = ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1);
      if ((w < 0 && c === 0) || (w > 1 && c === run.n - 2)) continue;
      const t = Math.max(0, Math.min(1, w));
      const dx = x - ax - t * ex;
      const dz = z - az - t * ez;
      const d = Math.hypot(dx, dz);
      if (d >= near) continue;
      near = d;
      const nx = run.nx[c] + (run.nx[c + 1] - run.nx[c]) * t;
      const nz = run.nz[c] + (run.nz[c + 1] - run.nz[c]) * t;
      const l = 1 / (Math.hypot(nx, nz) || 1);
      caught.run = run;
      caught.u = c + t;
      caught.nx = nx * l;
      caught.nz = nz * l;
      caught.d = dx * nx + dz * nz < 0 ? -d : d;
    }
    return caught.run ? caught : null;
  }

  /** Metres of branches between a and b, for the camera. */
  branches(ax: number, az: number, bx: number, bz: number): number {
    const l = Math.hypot(bx - ax, bz - az) || 1;
    const ux = (bx - ax) / l;
    const uz = (bz - az) / l;
    const t = this.trees;
    let sum = 0;
    const n = this.forest.gather(Math.min(ax, bx) - 4, Math.min(az, bz) - 4, Math.max(ax, bx) + 4, Math.max(az, bz) + 4, this.found);
    for (let k = 0; k < n; k++) {
      const o = this.found[k] * TREE;
      const x = t[o] - ax;
      const z = t[o + 1] - az;
      // Boughs at the height of the camera reach about a seventh of the height to the side.
      const r = Math.min(3, t[o + 4] * 0.144);
      const across = x * uz - z * ux;
      if (Math.abs(across) >= r) continue;
      const along = x * ux + z * uz;
      const half = Math.sqrt(r * r - across * across);
      sum += Math.max(0, Math.min(l, along + half) - Math.max(0, along - half));
    }
    return sum;
  }

  /** Everything fixed within `r` of a point, for the camera: trunks, walls, posts and boards at their heights in the world. */
  shapes(x: number, z: number, r: number, ground: (x: number, z: number) => number, out: Shapes): void {
    const { found, trees: t, walls: w } = this;
    let n = this.forest.gather(x - r, z - r, x + r, z + r, found);
    for (let k = 0; k < n; k++) {
      const o = found[k] * TREE;
      if (Math.abs(t[o] - x) > r || Math.abs(t[o + 1] - z) > r) continue;
      const y = ground(t[o], t[o + 1]);
      out.bar(t[o], t[o + 1], t[o], t[o + 1], t[o + 2], y - 1, y + t[o + 4] * 0.9, flagsOf(0, t[o + 2]));
    }
    this.shapesOf(this.fixed, this.fixedGrid, x, z, r, ground, out);
    if (this.extraGrid) this.shapesOf(this.extra, this.extraGrid, x, z, r, ground, out);
    n = this.wallGrid.gather(x - r, z - r, x + r, z + r, found);
    for (let k = 0; k < n; k++) {
      const o = found[k] * WALL;
      const y = ground((w[o] + w[o + 2]) / 2, (w[o + 1] + w[o + 3]) / 2);
      /* The eaves and the roof belong to it. */
      out.bar(w[o], w[o + 1], w[o + 2], w[o + 3], 0.05, y - 6, y + w[o + 6] + 4, HIDES);
    }
  }

  private shapesOf(b: ArrayLike<number>, g: Grid, x: number, z: number, r: number, ground: (x: number, z: number) => number, out: Shapes): void {
    const n = g.gather(x - r, z - r, x + r, z + r, this.found);
    for (let k = 0; k < n; k++) {
      const o = this.found[k] * BODY;
      if (Math.min(b[o], b[o + 2]) > x + r || Math.max(b[o], b[o + 2]) < x - r || Math.min(b[o + 1], b[o + 3]) > z + r || Math.max(b[o + 1], b[o + 3]) < z - r) continue;
      const length = Math.hypot(b[o + 2] - b[o], b[o + 3] - b[o + 1]);
      const y = ground((b[o] + b[o + 2]) / 2, (b[o + 1] + b[o + 3]) / 2);
      const rail = length === 0 && b[o + 6] === 50 && b[o + 4] < RAIL;
      out.bar(b[o], b[o + 1], b[o + 2], b[o + 3], b[o + 4], y + (b[o + 5] || -1), y + (rail ? RAIL_TOP : b[o + 6]), flagsOf(length, b[o + 4]));
    }
  }

  /** The nets within `r` of a point as they hang now. */
  meshes(x: number, z: number, r: number, out: Shapes): void {
    if (!this.netGrid) return;
    const { found, hung } = this;
    const e = r + DEEP;
    const n = this.netGrid.gather(x - e, z - e, x + e, z + e, found);
    this.search++;
    for (let k = 0; k < n; k++) {
      if (this.met[found[k]] === this.search) continue;
      this.met[found[k]] = this.search;
      const o = found[k] * 2;
      const run = this.runs[hung[o]];
      const i = hung[o + 1];
      const j = i + 1;
      for (let row = 0; row < run.rows && row < run.sheets.length; row++) {
        const a = run.row(row, i);
        const b = run.row(row, j);
        const ax = run.x[i] + run.nx[i] * a;
        const az = run.z[i] + run.nz[i] * a;
        const bx = run.x[j] + run.nx[j] * b;
        const bz = run.z[j] + run.nz[j] * b;
        if (Math.min(ax, bx) > x + r || Math.max(ax, bx) < x - r || Math.min(az, bz) > z + r || Math.max(az, bz) < z - r) continue;
        const y = (run.y[i] + run.y[j]) / 2;
        out.bar(ax, az, bx, bz, 0.03, y - 0.3, y + run.top, HIDES | NET);
      }
    }
  }

  /** Share of the way from a to b that is free of buildings, 1 when nothing is in between. */
  sight(ax: number, az: number, bx: number, bz: number, y: number, ground: (x: number, z: number) => number): number {
    let free = 1;
    const dx = bx - ax;
    const dz = bz - az;
    const w = this.walls;
    const n = this.wallGrid.gather(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz), this.found);
    for (let k = 0; k < n; k++) {
      const o = this.found[k] * WALL;
      const ex = w[o + 2] - w[o];
      const ez = w[o + 3] - w[o + 1];
      const den = dx * ez - dz * ex;
      if (Math.abs(den) < 1e-6) continue;
      const t = ((w[o] - ax) * ez - (w[o + 1] - az) * ex) / den;
      const u = ((w[o] - ax) * dz - (w[o + 1] - az) * dx) / den;
      if (t < 0 || t >= free || u < 0 || u > 1) continue;
      // Eaves plus roof: a camera above that looks over the house.
      if (y < ground(ax + dx * t, az + dz * t) + w[o + 6] + 4) free = t;
    }
    return free;
  }
}

function grid(b: ArrayLike<number>): Grid {
  return new Grid(16, b.length / BODY, (i) => {
    const o = i * BODY;
    const r = b[o + 4];
    box[0] = Math.min(b[o], b[o + 2]) - r;
    box[1] = Math.min(b[o + 1], b[o + 3]) - r;
    box[2] = Math.max(b[o], b[o + 2]) + r;
    box[3] = Math.max(b[o + 1], b[o + 3]) + r;
  });
}
