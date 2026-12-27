import { BufferAttribute, BufferGeometry, Matrix4, Vector3, type Mesh } from 'three';
import { NETS, type NetKind } from '../physics/net';
import type { Slope } from '../game/ground';
import type { Pool } from './kit/pool';

export interface Ribbon {
  pos: number[];
  nor: number[];
  uv: number[];
  col: number[];
  idx: number[];
}
export const ribbon = (): Ribbon => ({ pos: [], nor: [], uv: [], col: [], idx: [] });

export function fill(mesh: Mesh, r: Ribbon) {
  const g = new BufferGeometry();
  if (!r.idx.length) {
    r.pos.push(0, -9999, 0);
    r.nor.push(0, 1, 0);
    r.uv.push(0, 0);
    r.col.push(1, 1, 1);
    r.idx.push(0, 0, 0);
  }
  g.setAttribute('position', new BufferAttribute(new Float32Array(r.pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(r.nor), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(r.uv), 2));
  g.setAttribute('color', new BufferAttribute(new Float32Array(r.col), 3));
  g.setIndex(new BufferAttribute(new Uint32Array(r.idx), 1));
  mesh.geometry.dispose();
  mesh.geometry = g;
}

/** Columns between two poles: 0.62 m each, fine enough for the bulge around a body. */
export const FINE = 4;
/** Height at which a body meets a net, m. */
const HIP = 0.95;
/** Rows of quads from the snow to the upper edge. */
const RISE = 5;

type Color = readonly [number, number, number];

/** One sheet of mesh as it was hung up. */
interface Sheet {
  first: number;
  /** Foot of each column. */
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  y0: number;
  y1: number;
  lean: number;
  /** Lowering of the upper edge between two poles. */
  dip: Float32Array;
  /** Present bulge of each column along the normal, and the largest so far, m. */
  bulge: Float32Array;
  peak: Float32Array;
  from: number;
  to: number;
}

interface Cloth {
  first: number;
  from: number;
  to: number;
  y0: number;
  h: number;
  side: number;
}

interface Stake {
  o: number;
  row: number;
  column: number;
  x: number;
  y: number;
  z: number;
  base: Float32Array;
}

/** A net of one kind from its first to its last pole, with all rows that stand behind each other. */
export class NetRun {
  readonly n: number;
  readonly x: Float32Array;
  readonly z: Float32Array;
  readonly y: Float32Array;
  /** Horizontal normal, away from the course. */
  readonly nx: Float32Array;
  readonly nz: Float32Array;
  /** How far the mesh hangs behind the line of the poles at the height of the hips, m. */
  readonly rest: Float32Array;
  readonly sheets: Sheet[] = [];
  readonly cloths: Cloth[] = [];
  readonly stakes: Stake[] = [];
  dirty = false;
  /** Largest bulge that is left anywhere, m. */
  bulged = 0;
  /** Time since a body last pressed on it, s. */
  idle = 9;

  constructor(readonly kind: NetKind, readonly rows: number, readonly gap: number, readonly top: number, pts: { x: number; z: number }[], side: number, terrain: Slope) {
    const p = refine(pts);
    const n = (this.n = p.length);
    this.x = new Float32Array(n);
    this.z = new Float32Array(n);
    this.y = new Float32Array(n);
    this.nx = new Float32Array(n);
    this.nz = new Float32Array(n);
    this.rest = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = p[Math.max(0, i - 1)];
      const b = p[Math.min(n - 1, i + 1)];
      const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      this.x[i] = p[i].x;
      this.z[i] = p[i].z;
      this.y[i] = terrain.height(p[i].x, p[i].z);
      this.nx[i] = (-(b.z - a.z) / l) * side;
      this.nz[i] = ((b.x - a.x) / l) * side;
    }
  }

  /**
   * A body presses the row `row` outwards by `depth` metres at the column `u`; `to` is +1 away from the course.
   * The mesh lies against the body and runs from there to poles that still stand.
   */
  press(row: number, u: number, depth: number, to: number): void {
    const s = this.sheets[row];
    if (!s || depth <= 0.02) return;
    const wide = (this.kind === 'A' ? 2.6 : 1.9) + depth * 1.1;
    const step = 2.5 / FINE;
    const from = Math.max(0, Math.floor(u - wide / step));
    const end = Math.min(this.n - 1, Math.ceil(u + wide / step));
    for (let i = from; i <= end; i++) {
      const d = Math.abs(i - u) * step;
      const t = Math.max(0, Math.min(1, (d - 0.55) / (wide - 0.55)));
      // Straight from the body to the poles, rounded where it lies against the body.
      const b = depth * (1 - t) * (1 - 0.35 * t);
      if (b > Math.abs(s.bulge[i])) s.bulge[i] = b * to;
      if (b > s.peak[i]) s.peak[i] = b;
    }
    s.from = Math.min(s.from, from);
    s.to = Math.max(s.to, end);
    this.bulged = Math.max(this.bulged, depth);
    this.dirty = true;
    this.idle = 0;
  }

  /** Without a load the elastic part of the bulge goes back. True while something moves. */
  relax(dt: number): boolean {
    this.idle += dt;
    if (this.idle < 0.05) return true;
    const keep = NETS[this.kind].set;
    const k = 1 - Math.exp(-dt / 0.22);
    let live = false;
    for (const s of this.sheets)
      for (let i = s.from; i <= s.to; i++) {
        const rest = s.peak[i] * keep;
        const b = Math.abs(s.bulge[i]);
        if (b <= rest + 0.004) continue;
        s.bulge[i] = Math.sign(s.bulge[i]) * (b + (rest - b) * k);
        live = true;
      }
    if (live) this.dirty = true;
    return live;
  }

  reset(): void {
    for (const s of this.sheets) {
      if (s.to < s.from) continue;
      s.bulge.fill(0);
      s.peak.fill(0);
      this.dirty = true;
    }
    this.idle = 9;
    this.bulged = 0;
  }

  /** Place of a row at the column `u` without a load, as a distance beyond the front poles, m. */
  hung(r: number, u: number): number {
    const i = Math.min(this.n - 2, Math.max(0, Math.floor(u)));
    return r * this.gap + this.rest[i] + (this.rest[i + 1] - this.rest[i]) * (u - i);
  }

  /** Present place of a row at the column `u`, as a distance beyond the front poles, m. */
  row(r: number, u: number): number {
    const b = this.sheets[r].bulge;
    const i = Math.min(this.n - 2, Math.max(0, Math.floor(u)));
    return this.hung(r, u) + b[i] + (b[i + 1] - b[i]) * (u - i);
  }

  /** Largest bulge so far at the column `u`, m. */
  peak(r: number, u: number): number {
    return this.sheets[r].peak[Math.min(this.n - 1, Math.max(0, Math.round(u)))];
  }
}

function refine(pts: { x: number; z: number }[]): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  const n = pts.length;
  const spline = (a: number, b: number, c: number, d: number, t: number) => b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  for (let i = 0; i < n - 1; i++) {
    const [a, b, c, d] = [pts[Math.max(0, i - 1)], pts[i], pts[i + 1], pts[Math.min(n - 1, i + 2)]];
    for (let k = 0; k < FINE; k++) out.push({ x: spline(a.x, b.x, c.x, d.x, k / FINE), z: spline(a.z, b.z, c.z, d.z, k / FINE) });
  }
  out.push(pts[n - 1]);
  return out;
}

/** All nets of a course: draws them and lets them give way. */
export class Nets {
  readonly runs: NetRun[] = [];
  private live = false;
  private readonly m = new Matrix4();
  private readonly q = new Matrix4();

  constructor(private readonly mesh: Mesh, private readonly cloth: Mesh, private readonly pole: Pool, private readonly terrain: Slope) {}

  clear(): void {
    this.runs.length = 0;
    this.live = false;
  }

  /** Hangs one sheet `out` metres behind the front of the run; it sags between poles that are `post` metres apart. */
  sheet(out: Ribbon, run: NetRun, back: number, y0: number, y1: number, sag: number, color: Color, post: number, lean = 0): void {
    const n = run.n;
    const s: Sheet = {
      first: out.pos.length / 3, x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), y0, y1, lean,
      dip: new Float32Array(n), bulge: new Float32Array(n), peak: new Float32Array(n), from: n, to: -1,
    };
    let len = 0;
    for (let i = 0; i < n; i++) {
      s.x[i] = run.x[i] + run.nx[i] * back;
      s.z[i] = run.z[i] + run.nz[i] * back;
      s.y[i] = this.terrain.height(s.x[i], s.z[i]);
      if (i) len += Math.hypot(s.x[i] - s.x[i - 1], s.z[i] - s.z[i - 1]);
      s.dip[i] = sag * Math.sin(((((i / FINE) * 2.5) % post) / post) * Math.PI);
      run.rest[i] = slack(s, i, (HIP - y0) / (y1 - y0));
      for (let r = 0; r <= RISE; r++) {
        out.pos.push(0, 0, 0);
        out.nor.push(-run.nx[i], 0.3, -run.nz[i]);
        out.uv.push(len / 0.5, (y0 + (y1 - y0) * (r / RISE)) / 0.5);
        out.col.push(...color);
      }
      if (i) {
        const w = RISE + 1;
        const o = s.first + i * w;
        for (let r = 0; r < RISE; r++) out.idx.push(o - w + r, o + r, o + r + 1, o - w + r, o + r + 1, o - w + r + 1);
      }
    }
    run.sheets.push(s);
    this.lay(run, s, out.pos, out.nor, 0, n - 1);
  }

  /** Pole at a column of a row, taken from the pool of slender poles. */
  stake(run: NetRun, row: number, column: number, base: Matrix4, color: Color): void {
    const e = base.elements;
    run.stakes.push({ o: this.pole.add(base, color[0], color[1], color[2]), row, column, x: e[12], y: e[13], z: e[14], base: new Float32Array(e) });
  }

  /** Sponsor cloth over the columns from..to of the front row; the caller writes two vertices per column. */
  hang(run: NetRun, first: number, from: number, to: number, y0: number, h: number, side: number): void {
    run.cloths.push({ first, from, to, y0, h, side });
  }

  /** Shape of the bulge over the height: a cable holds the top of type A, the poles of type B go with the body. */
  private give(run: NetRun, h: number): number {
    if (run.kind !== 'A') return 0.88 + 0.12 * Math.sin(Math.min(1, h / run.top) * Math.PI);
    return h < 0.9 ? 0.78 + (0.22 * h) / 0.9 : Math.max(0, 1 - ((h - 0.9) / (run.top - 0.9)) ** 1.4);
  }

  /** Writes the vertices of the columns from..to. */
  private lay(run: NetRun, s: Sheet, pos: { [i: number]: number }, nor: { [i: number]: number }, from: number, to: number): void {
    const step = 2.5 / FINE;
    for (let i = from; i <= to; i++) {
      const nx = run.nx[i];
      const nz = run.nz[i];
      const b = s.bulge[i];
      const along = (s.bulge[Math.min(run.n - 1, i + 1)] - s.bulge[Math.max(0, i - 1)]) / (2 * step);
      // The mesh does not stretch much: where it runs out of the plane it comes down.
      const drop = run.kind === 'A' ? 0.05 * Math.abs(b) : Math.min(0.75, 0.3 * Math.abs(b));
      for (let r = 0; r <= RISE; r++) {
        const v = r / RISE;
        const h = s.y0 + (s.y1 - s.dip[i] - drop * v - s.y0) * v;
        const g = this.give(run, h);
        const d = slack(s, i, v) + b * g;
        const o = (s.first + i * (RISE + 1) + r) * 3;
        pos[o] = s.x[i] + nx * d;
        pos[o + 1] = s.y[i] + h;
        pos[o + 2] = s.z[i] + nz * d;
        // Tangent along the net is (-nz, nx) or its opposite: the sign follows from the direction of the columns.
        const j = i < run.n - 1 ? i : i - 1;
        const tx = run.x[j + 1] - run.x[j];
        const tz = run.z[j + 1] - run.z[j];
        const l = 1 / (Math.hypot(tx, tz) || 1);
        nor[o] = -nx + tx * l * along * g;
        nor[o + 1] = 0.3;
        nor[o + 2] = -nz + tz * l * along * g;
      }
    }
  }

  update(dt: number): void {
    if (!this.live && !this.runs.some(dirty)) return;
    this.live = false;
    for (const run of this.runs) {
      if (run.idle < 8 && run.relax(dt)) this.live = true;
      if (run.dirty) this.redraw(run);
    }
  }

  private redraw(run: NetRun): void {
    run.dirty = false;
    const p = this.mesh.geometry.getAttribute('position') as BufferAttribute;
    const q = this.mesh.geometry.getAttribute('normal') as BufferAttribute;
    for (const s of run.sheets) {
      if (s.to < s.from) continue;
      this.lay(run, s, p.array, q.array, s.from, s.to);
      const w = (RISE + 1) * 3;
      for (const a of [p, q]) {
        a.addUpdateRange(s.first * 3 + s.from * w, (s.to - s.from + 1) * w);
        a.needsUpdate = true;
      }
    }
    const front = run.sheets[0];
    const c = this.cloth.geometry.getAttribute('position') as BufferAttribute;
    for (const k of run.cloths) {
      if (k.to < front.from || k.from > front.to) continue;
      this.drape(run, k, c.array);
      c.addUpdateRange(k.first * 3, (k.to - k.from + 1) * 6);
      c.needsUpdate = true;
    }
    for (const k of run.stakes) this.tilt(run, k);
  }

  /** Vertices of a cloth on the front row. */
  drape(run: NetRun, k: Cloth, pos: { [i: number]: number }): void {
    const s = run.sheets[0];
    for (let i = k.from; i <= k.to; i++)
      for (const v of [0, 1]) {
        const h = k.y0 + k.h * v;
        const d = s.bulge[i] * this.give(run, h) - 0.05 - 0.02 * v + slack(s, i, h / s.y1);
        const o = (k.first + (i - k.from) * 2 + v) * 3;
        pos[o] = s.x[i] + run.nx[i] * d;
        pos[o + 1] = s.y[i] + h - Math.min(0.3, 0.1 * Math.abs(s.bulge[i])) * v;
        pos[o + 2] = s.z[i] + run.nz[i] * d;
      }
  }

  /** A pole that was pulled out goes with the mesh and leans over. */
  private tilt(run: NetRun, k: Stake): void {
    const s = run.sheets[k.row];
    const b = s.bulge[k.column];
    const i = k.column;
    const nx = run.nx[i] * Math.sign(b || 1);
    const nz = run.nz[i] * Math.sign(b || 1);
    const d = Math.abs(b);
    const a = Math.min(0.95, d * 0.55);
    const e = this.m.makeRotationAxis(AXIS.set(nz, 0, -nx), a).multiply(this.q.fromArray(k.base).setPosition(0, 0, 0)).elements;
    const o = this.pole.matrixOffset(k.o);
    const t = this.pole.matrices;
    for (let j = 0; j < 12; j++) t[o + j] = e[j];
    // The foot stays behind the middle of the pole, which lies against the mesh.
    const shift = Math.max(0, d * 0.94 - Math.sin(a) * 0.8);
    const x = k.x + nx * shift;
    const z = k.z + nz * shift;
    t[o + 12] = x;
    t[o + 13] = d > 0.02 ? this.terrain.height(x, z) - 0.02 : k.y;
    t[o + 14] = z;
  }

  reset(): void {
    for (const r of this.runs) r.reset();
    for (const r of this.runs) if (r.dirty) this.redraw(r);
    for (const r of this.runs)
      for (const s of r.sheets) {
        s.from = r.n;
        s.to = -1;
      }
  }
}

/** Distance of a sheet from its foot line at the share `v` of its height: the mesh hangs slack below the cable. */
const slack = (s: Sheet, i: number, v: number) => s.lean * v * v + s.dip[i] * 0.6 * Math.sin(v * Math.PI);
const dirty = (r: NetRun) => r.dirty;
const AXIS = new Vector3();
