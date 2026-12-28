import type { ResortMeta, SnowSample, SurfaceSample } from '../core/types';
import { sinkDepth, walkSpeed } from '../physics';
import { inZone, type StationZone } from '../lifts/layout';
import { across, roomForSkis, stationsOf, type Site } from './spawns';

const DEG = 180 / Math.PI;
const CELL = 2;
/** Farthest run that is walked to, metres as the crow flies. */
export const WAY_REACH = 400;
const HALF = WAY_REACH / CELL;
const N = 2 * HALF + 1;
/** The way never crosses steeper ground, degrees. */
export const WAY_SLOPE = 38;
const STEEP = WAY_SLOPE - 1.5;
/** Free radius around every point of the way: a person and a hand's width. */
const ROOM = 0.6;
/** Distance from a trunk or a wall within which branches and the hollow around the trunk are in the way, and how much slower it seems there. */
const BRUSH = 2;
const DETOUR = 3;
/** How much longer a way through the station of a lift seems. */
const STATION = 6;
/** Metres between a station and the end of a way. */
const APART = 5;
/** Metres inside the edge of the run at which the way ends: out of the line of the others. */
const EDGE = 1.8;
/** Raster on which the distance to the next run is estimated. */
const COARSE = 5;
const M = Math.ceil(N / COARSE);

/* x, z steps and their length. */
const DX = [1, 0, -1, 0, 1, -1, -1, 1];
const DZ = [0, 1, 0, -1, 1, 1, -1, -1];

export interface Way {
  /** x, z pairs about 1 m apart, from the walker to his place on the run. */
  pts: number[];
  /** Metres along the snow, and seconds at a walking pace. */
  length: number;
  seconds: number;
  /** Direction of the skis at the end and of the run down from there. */
  heading: number;
  aim: number;
}

const NONE = new Float32Array(0);

/**
 * Finds the quickest safe way on foot to a groomed run: A* on a 2 m raster, with the time that a walker needs as the cost.
 * The work is spread over many frames.
 */
export class WayFinder {
  state: 'idle' | 'busy' | 'done' = 'idle';
  /** The way that was found, or null when there is no safe one. */
  way: Way | null = null;
  /** Milliseconds of work for the last search. */
  spent = 0;

  private work: Generator<void, Way | null> | null = null;
  /** The rasters are there only during a search. */
  private g = NONE;
  private h = NONE;
  private slope = NONE;
  private sink = NONE;
  /** Share by which a raster point lies among branches. */
  private brush = NONE;
  private from = new Int8Array(0);
  /** 0 not looked at, 1 open, 2 closed ground, 3 finished. */
  private mark = new Uint8Array(0);
  private readonly far = new Float32Array(M * M);
  private readonly heapKey: number[] = [];
  private readonly heapCell: number[] = [];
  private readonly surf: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };
  private readonly snow: SnowSample = { groomed: 0, loose: 0, density: 100, hardness: 4e6, shear: 6e3, mu: 0.04 };
  private readonly drags: number[] = [];
  /** Stations within reach. */
  private stations: StationZone[] = [];
  private pace = 0;
  private cx = 0;
  private cz = 0;

  constructor(
    private readonly site: Site,
    private readonly meta: ResortMeta,
  ) {
    for (const l of meta.lifts)
      if (l.type === 'drag_lift' || l.type === 'magic_carpet') for (let i = 0; i + 3 < l.line.length; i += 2) this.drags.push(l.line[i], l.line[i + 1], l.line[i + 2], l.line[i + 3]);
  }

  start(x: number, z: number): void {
    this.cx = x;
    this.cz = z;
    this.stations = stationsOf(this.meta).filter((s) => Math.hypot(s.x - x, s.z - z) < WAY_REACH * 1.5 + 60);
    this.way = null;
    this.spent = 0;
    this.state = 'busy';
    this.rasters(N * N);
    this.work = this.search();
  }

  cancel(): void {
    this.state = 'idle';
    this.end();
  }

  private end(): void {
    this.work = null;
    if (this.g.length) this.rasters(0);
  }

  private rasters(n: number): void {
    this.g = new Float32Array(n);
    this.h = new Float32Array(n);
    this.slope = new Float32Array(n);
    this.sink = new Float32Array(n);
    this.brush = new Float32Array(n);
    this.from = new Int8Array(n);
    this.mark = new Uint8Array(n);
  }

  /** Works for about `budget` milliseconds. Returns true when the search is finished. */
  step(budget: number): boolean {
    if (this.state !== 'busy') return this.state === 'done';
    const t = performance.now();
    let now = t;
    do {
      const r = this.work!.next();
      if (r.done) {
        this.way = r.value;
        this.state = 'done';
        this.end();
      }
      now = performance.now();
    } while (this.state === 'busy' && now - t < budget);
    this.spent += now - t;
    return this.state !== 'busy';
  }

  /** What the ground is like at a raster point. */
  private look(o: number): boolean {
    if (this.mark[o]) return this.mark[o] !== 2;
    const x = this.cx + ((o % N) - HALF) * CELL;
    const z = this.cz + (Math.floor(o / N) - HALF) * CELL;
    this.mark[o] = 2;
    const { ground, terrain } = this.site;
    if (terrain.borderDistance(x, z) < 20) return false;
    ground.surface(x, z, this.surf);
    const slope = Math.acos(Math.min(1, this.surf.ny)) * DEG;
    this.h[o] = this.surf.h;
    this.slope[o] = slope;
    if (slope > STEEP || terrain.rock(x, z) > 0.4) return false;
    const near = this.site.solid(x, z, BRUSH)?.depth ?? 0;
    if (near > BRUSH - ROOM) return false;
    this.brush[o] = near / (BRUSH - ROOM) + (this.inside(x, z, 0.5) ? STATION / DETOUR : 0);
    ground.snow(x, z, this.snow);
    this.sink[o] = sinkDepth(this.snow);
    this.g[o] = Infinity;
    this.mark[o] = 1;
    return true;
  }

  private inside(x: number, z: number, margin: number): boolean {
    for (const s of this.stations) if (inZone(s, x, z, margin)) return true;
    return false;
  }

  private nearDrag(x: number, z: number): boolean {
    const d = this.drags;
    for (let i = 0; i < d.length; i += 4) {
      const ex = d[i + 2] - d[i];
      const ez = d[i + 3] - d[i + 1];
      const t = Math.max(0, Math.min(1, ((x - d[i]) * ex + (z - d[i + 1]) * ez) / (ex * ex + ez * ez || 1)));
      if ((x - d[i] - t * ex) ** 2 + (z - d[i + 1] - t * ez) ** 2 < 9) return true;
    }
    return false;
  }

  /** Metres to the next run for every coarse cell; false when there is none within reach. */
  private estimate(): boolean {
    const { far } = this;
    const step = CELL * COARSE;
    const x0 = this.cx - HALF * CELL;
    const z0 = this.cz - HALF * CELL;
    let any = false;
    for (let j = 0; j < M; j++)
      for (let i = 0; i < M; i++) {
        const d = this.site.terrain.pisteDistance(x0 + i * step, z0 + j * step);
        far[j * M + i] = d > -30 ? Math.max(0, -d) : 1e6;
        if (d > EDGE - 4) any = true;
      }
    const lap = (o: number, k: number, d: number) => {
      if (far[k] + d < far[o]) far[o] = far[k] + d;
    };
    const diag = step * Math.SQRT2;
    for (let j = 0; j < M; j++)
      for (let i = 0; i < M; i++) {
        const o = j * M + i;
        if (i) lap(o, o - 1, step);
        if (j) lap(o, o - M, step);
        if (i && j) lap(o, o - M - 1, diag);
        if (j && i < M - 1) lap(o, o - M + 1, diag);
      }
    for (let j = M - 1; j >= 0; j--)
      for (let i = M - 1; i >= 0; i--) {
        const o = j * M + i;
        if (i < M - 1) lap(o, o + 1, step);
        if (j < M - 1) lap(o, o + M, step);
        if (i < M - 1 && j < M - 1) lap(o, o + M + 1, diag);
        if (j < M - 1 && i) lap(o, o + M - 1, diag);
      }
    return any;
  }

  private push(key: number, cell: number): void {
    const K = this.heapKey;
    const C = this.heapCell;
    let i = K.length;
    K.push(key);
    C.push(cell);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (K[p] <= key) break;
      K[i] = K[p];
      C[i] = C[p];
      i = p;
    }
    K[i] = key;
    C[i] = cell;
  }

  private pop(): number {
    const K = this.heapKey;
    const C = this.heapCell;
    const top = C[0];
    const key = K.pop()!;
    const cell = C.pop()!;
    const n = K.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && K[c + 1] < K[c]) c++;
        if (K[c] >= key) break;
        K[i] = K[c];
        C[i] = C[c];
        i = c;
      }
      K[i] = key;
      C[i] = cell;
    }
    return top;
  }

  private *search(): Generator<void, Way | null> {
    this.mark.fill(0);
    this.heapKey.length = this.heapCell.length = 0;
    const { terrain, solid } = this.site;
    const start = HALF * N + HALF;
    if (!this.estimate()) return null;
    yield;
    const guess = (o: number) => this.far[Math.min(M - 1, Math.round(Math.floor(o / N) / COARSE)) * M + Math.min(M - 1, Math.round((o % N) / COARSE))] / 1.15;
    /* The walker himself may stand closer to a trunk than the way would lead him. */
    if (!this.look(start)) {
      if (this.slope[start] > WAY_SLOPE) return null;
      this.site.ground.snow(this.cx, this.cz, this.snow);
      this.sink[start] = sinkDepth(this.snow);
      this.brush[start] = 1;
      this.mark[start] = 1;
    }
    this.g[start] = 0;
    this.from[start] = -1;
    this.push(guess(start), start);
    let goal = -1;
    let n = 0;
    while (this.heapKey.length) {
      if (++n % 24 === 0) yield;
      const o = this.pop();
      if (this.mark[o] === 3) continue;
      this.mark[o] = 3;
      const i = o % N;
      const j = (o - i) / N;
      const x = this.cx + (i - HALF) * CELL;
      const z = this.cz + (j - HALF) * CELL;
      if (this.slope[o] < 32 && terrain.pisteDistance(x, z) >= EDGE && !solid(x, z, 1.3) && !this.nearDrag(x, z) && !this.inside(x, z, APART) && roomForSkis(this.site, x, z, this.aim(x, z).heading)) {
        goal = o;
        break;
      }
      for (let d = 0; d < 8; d++) {
        const a = i + DX[d];
        const b = j + DZ[d];
        if (a < 0 || b < 0 || a >= N || b >= N) continue;
        const k = b * N + a;
        if (this.mark[k] === 3 || !this.look(k)) continue;
        const flat = d < 4 ? CELL : CELL * Math.SQRT2;
        const up = (this.h[k] - this.h[o]) / flat;
        const v = walkSpeed(up, Math.max(this.slope[o], this.slope[k]), Math.max(this.sink[o], this.sink[k]));
        if (v < 0.02) continue;
        let t = (flat * Math.sqrt(1 + up * up)) / v;
        const mx = x + (DX[d] * CELL) / 2;
        const mz = z + (DZ[d] * CELL) / 2;
        if (this.nearDrag(mx, mz)) t *= 3;
        t *= 1 + (DETOUR * (this.brush[o] + this.brush[k])) / 2;
        const g = this.g[o] + t;
        if (g >= this.g[k] || solid(mx, mz, ROOM + 0.05)) continue;
        this.g[k] = g;
        this.from[k] = d;
        this.push(g + guess(k), k);
      }
    }
    if (goal < 0) return null;
    const cells: number[] = [];
    for (let o = goal; o !== start; o -= DZ[this.from[o]] * N + DX[this.from[o]]) cells.push(o);
    cells.push(start);
    cells.reverse();
    const raw: number[] = [];
    for (const o of cells) raw.push(this.cx + ((o % N) - HALF) * CELL, this.cz + (Math.floor(o / N) - HALF) * CELL);
    yield;
    /* The raster allows eight directions; a person walks straight where that is as quick. */
    const kept = [raw[0], raw[1]];
    for (let i = 0; i < raw.length - 2; ) {
      let to = i + 2;
      for (let k = Math.min(raw.length - 2, i + 24); k > i + 2; k -= 2) {
        yield;
        if (this.straight(raw[i], raw[i + 1], raw[k], raw[k + 1]) <= (this.g[cells[k / 2]] - this.g[cells[i / 2]]) * 1.03) {
          to = k;
          break;
        }
      }
      kept.push(raw[to], raw[to + 1]);
      i = to;
    }
    let pts = spread(kept, 1);
    const round = pts.slice();
    for (let r = 0; r < 4; r++) for (let i = 2; i < round.length - 2; i++) round[i] = 0.5 * round[i] + 0.25 * (round[i - 2] + round[i + 2]);
    let safe = true;
    let seconds = 0;
    for (let i = 2; safe && i < round.length; i += 2) {
      if (i % 24 === 0) yield;
      safe = Number.isFinite(this.straight(round[i - 2], round[i - 1], round[i], round[i + 1]));
      seconds += this.pace;
    }
    if (safe) pts = round;
    else seconds = this.g[goal];
    let length = 0;
    for (let i = 2; i < pts.length; i += 2)
      length += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1], this.site.ground.height(pts[i], pts[i + 1]) - this.site.ground.height(pts[i - 2], pts[i - 1]));
    return { pts, length, seconds, ...this.aim(pts[pts.length - 2], pts[pts.length - 1]) };
  }

  /** Cost of a straight way between two points, infinite when it is not safe; `pace` holds the seconds that it takes. */
  private straight(ax: number, az: number, bx: number, bz: number): number {
    const l = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.ceil(l / 0.8));
    let t = 0;
    this.pace = 0;
    let before = this.site.ground.height(ax, az);
    for (let i = 1; i <= n; i++) {
      const x = ax + ((bx - ax) * i) / n;
      const z = az + ((bz - az) * i) / n;
      this.site.ground.surface(x, z, this.surf);
      const slope = Math.acos(Math.min(1, this.surf.ny)) * DEG;
      const near = this.site.solid(x, z, BRUSH)?.depth ?? 0;
      if (slope > WAY_SLOPE - 0.5 || near > BRUSH - ROOM + 0.1 || this.site.terrain.rock(x, z) > 0.5) return Infinity;
      const up = ((this.surf.h - before) * n) / l;
      before = this.surf.h;
      this.site.ground.snow(x, z, this.snow);
      const v = walkSpeed(up, slope, sinkDepth(this.snow));
      if (v < 0.02) return Infinity;
      const own = ((l / n) * Math.sqrt(1 + up * up)) / v;
      this.pace += own;
      t += own * (1 + (DETOUR * near) / (BRUSH - ROOM) + (this.inside(x, z, 0.5) ? STATION : 0));
    }
    return t;
  }

  /** How to stand on a run: skis across the hill, tips towards its middle, the view down the run. */
  private aim(x: number, z: number): { heading: number; aim: number } {
    let bd = Infinity;
    let dx = 0;
    let dz = -1;
    let ox = 0;
    let oz = 0;
    for (const p of this.meta.pistes) {
      const l = p.line;
      for (let i = 0; i + 3 < l.length; i += 2) {
        const d = (l[i] - x) ** 2 + (l[i + 1] - z) ** 2;
        if (d < bd) {
          bd = d;
          dx = l[i + 2] - l[i];
          dz = l[i + 3] - l[i + 1];
          ox = l[i] - x;
          oz = l[i + 1] - z;
        }
      }
    }
    const down = Math.atan2(dx, -dz);
    const middle = Math.atan2(ox, -oz);
    const toward = Math.hypot(ox, oz) > 3 ? middle : down;
    return { heading: across(this.site.ground, x, z, toward), aim: down };
  }
}

/** Points at equal distances along a polyline, ends included. */
function spread(p: number[], step: number): number[] {
  const out = [p[0], p[1]];
  for (let i = 2; i < p.length; i += 2) {
    const l = Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
    const n = Math.max(1, Math.round(l / step));
    for (let k = 1; k <= n; k++) out.push(p[i - 2] + ((p[i] - p[i - 2]) * k) / n, p[i - 1] + ((p[i + 1] - p[i - 1]) * k) / n);
  }
  return out;
}

/** Leads a walker along a way. */
export class Guide {
  private at = 0;
  private best = Infinity;
  private since = 0;
  /** The walker makes no headway. */
  stuck = false;

  constructor(readonly way: Way) {}

  /** Metres left in the ground plane. */
  remaining(x: number, z: number): number {
    const p = this.way.pts;
    let d = Math.hypot(p[this.at] - x, p[this.at + 1] - z);
    for (let i = this.at + 2; i < p.length; i += 2) d += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
    return d;
  }

  /** Heading to the point of the way a good step ahead, or null at the end of the way. */
  face(x: number, z: number, dt: number): number | null {
    const p = this.way.pts;
    while (this.at < p.length - 2 && Math.hypot(p[this.at] - x, p[this.at + 1] - z) < 1.1) this.at += 2;
    /* Past a point without having touched it. */
    if (this.at < p.length - 2 && Math.hypot(p[this.at + 2] - x, p[this.at + 3] - z) < Math.hypot(p[this.at] - x, p[this.at + 1] - z)) this.at += 2;
    const d = Math.hypot(p[this.at] - x, p[this.at + 1] - z);
    if (this.at === p.length - 2 && d < 0.18) return null;
    const left = (p.length - this.at) * 10 + d;
    if (left < this.best - 0.25) {
      this.best = left;
      this.since = 0;
    } else this.since += dt;
    this.stuck = this.since > 5;
    return Math.atan2(p[this.at] - x, -(p[this.at + 1] - z));
  }
}
