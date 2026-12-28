import type { Difficulty, Piste, Resort } from '../core/types';
import type { Terrain } from '../world/terrain';
import { inZone, replaced, type StationZone } from './layout';
import type { Profile } from './profile';

/** Way of a skier from the place where the carrier lets go to a piste. */
export interface ExitPath {
  /** x, z points on the snow, about 1 m apart. */
  pts: Float32Array;
  heading: number;
  /** The piste on which the way ends. */
  piste: Piste | null;
  /** Why the way ends on ungroomed snow, with the distance to the nearest piste; empty when it ends on a groomed one. */
  reason: string;
  /** Total climb on the way, metres. */
  climb: number;
  /** What the way costs, in metres of easy gliding. */
  price: number;
}

/** Where a rider gets off: position, first direction of travel, half the free width of a cabin door or 0. */
export interface Unloading {
  x: number;
  z: number;
  hx: number;
  hz: number;
  door: number;
}

export interface ExitSite {
  resort: Resort;
  terrain: Terrain;
  /** Snow surface including the levelled station areas. */
  ground: (x: number, z: number) => number;
  zones: StationZone[];
  profiles: (Profile | null)[];
  /** x, z, radius of towers, machinery and snow guns. */
  solids: ArrayLike<number>[];
}

/** Half size of the searched area and its raster, metres. */
const R = 120;
const N = R * 2;
/** Search states: cells with 24 directions; steps of 2 m along arcs. The diagonal of a cell is shorter than a step. */
const CELL = 1.4;
const M = Math.ceil(N / CELL);
const DIRS = 24;
const STEP = 2;
const SUB = 4;
const BENDS = [0, 0.07, -0.07, 0.17, -0.17, 0.35, -0.35, 0.75, -0.75];
/** Only people on foot turn as sharply as the last two. */
const FOOT_BEND = 0.5;
/** Marks a quarter turn on the spot, which people make in front of the cabin door. */
const PIVOT = 9;
/** Sharper bends than this are stepped round, only at walking pace in front of the station. */
const GLIDE_BEND = 0.2;
const STEP_ROUND = 16;
/** The skier keeps this distance from everything solid: a way is 3 m wide, and narrower only where there is no other. */
const KEEP = 1.55;
const SQUEEZE = 1.15;
const COMFORT = 3;
/** Free width on either side of somebody who walks through a station, needed and wanted, and what a metre on foot costs. */
const FEET = 0.6;
const ELBOWS = 1.1;
const WALKED = 2.2;
/** Half length and half width of what a cabin takes in a station, with the gap to the edge of the platform. */
const CABIN_HALF = 1.15;
const TRAM_FROM = 5.9;
const TRAM_HALF = 6.6;
/** Snow around a station on which people put on their skis, metres. */
const APRON = 6;
/** Width of the doorstep around it, metres. */
const EDGE = 1.2;
/** Below this distance the price grows quickly: a turn at walking pace drifts more than a metre wide. */
const NARROW = 2.2;
/** Distance to trees: people like the first, the second is needed. */
const LANE = 3.2;
const TRUNK = 1.7;
/** Way that is ridden in about 12 s; every further metre counts double. */
const SOON = 38;
/** On the first metres a beginner finds his balance: slope across the way that is no trouble there. */
const EVEN = 18;
/** A way leads at least this far from the place of getting off, metres. */
const AWAY = 5;
const LEVEL = 0.11;
const FAR = 260;

/** Detour in metres that is worth taking to get to an easier piste. */
const HARD: Record<Difficulty, number> = { novice: 0, easy: 0, intermediate: 10, advanced: 35, expert: 50, freeride: 120 };

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

interface Line {
  index: number;
  piste: Piste;
  /** x, z, unit direction, metres left to the end. */
  seg: Float32Array;
}

/**
 * Finds the way off a lift like a planner of a ski area would: a corridor that a gliding skier can follow, clear of
 * machinery and houses, ending on a piste in its downhill direction. Shortest path over position and direction with
 * a bounded turn radius, so the way never has a corner.
 */
export class ExitPlanner {
  private readonly lines: Line[] = [];

  /* fields around the station, 1 m raster */
  private readonly high = new Float32Array(N * N);
  private readonly wall = new Float32Array(N * N);
  private readonly wood = new Float32Array(N * N);
  private readonly toll = new Float32Array(N * N);
  /** At most the distance to the next piste: guides the search. */
  private readonly far = new Float32Array(N * N);
  /** Share of bare rock, worked out where a way comes past; below zero: not yet. */
  private readonly bare = new Float32Array(N * N);
  /** 1 on the floor of the own station, where people walk, 2 on the snow around it. */
  private readonly floor = new Uint8Array(N * N);
  private x0 = 0;
  private z0 = 0;
  private local: Line[] = [];
  /** Marked but ungroomed routes start here. */
  private routes = false;

  /* search */
  private readonly cost = new Float64Array(M * M * DIRS);
  /** `cost` and the least that is still to come. */
  private readonly sum = new Float64Array(M * M * DIRS);
  private readonly from = new Int32Array(M * M * DIRS);
  private readonly px = new Float32Array(M * M * DIRS);
  private readonly pz = new Float32Array(M * M * DIRS);
  private readonly ph = new Float32Array(M * M * DIRS);
  private readonly run = new Float32Array(M * M * DIRS);
  private readonly bend = new Float32Array(M * M * DIRS);

  constructor(private readonly s: ExitSite) {
    for (const piste of s.resort.meta.pistes) {
      const l = piste.line;
      const n = l.length / 2;
      const seg = new Float32Array(n * 5);
      let left = 0;
      for (let i = n - 1; i >= 0; i--) {
        if (i < n - 1) left += Math.hypot(l[i * 2 + 2] - l[i * 2], l[i * 2 + 3] - l[i * 2 + 1]);
        const a = Math.max(0, i - 1);
        const b = Math.min(n - 1, i + 1);
        const d = Math.hypot(l[b * 2] - l[a * 2], l[b * 2 + 1] - l[a * 2 + 1]) || 1;
        seg.set([l[i * 2], l[i * 2 + 1], (l[b * 2] - l[a * 2]) / d, (l[b * 2 + 1] - l[a * 2 + 1]) / d, left], i * 5);
      }
      this.lines.push({ index: this.lines.length, piste, seg });
    }
  }

  /**
   * `ways`: directions in which the place of unloading can be left, best first. Yields about every tenth of a
   * millisecond, so that the work can be spread over frames. Only one plan can be in progress at a time.
   */
  *plan(z: StationZone, ways: Unloading[]): Generator<void, ExitPath> {
    let u = ways[0];
    let toPiste = -1;
    let o = -1;
    for (const [goal, keep] of [[this.arrival, KEEP], [this.arrival, SQUEEZE], [this.openSlope, SQUEEZE]] as const)
      for (const w of ways) {
        if (o >= 0) continue;
        u = w;
        this.keep = keep;
        yield* this.survey(z, u);
        if (goal === this.arrival) this.reach();
        else this.far.fill(0);
        yield;
        o = yield* this.search(z, u, (q, limit) => goal.call(this, q, limit));
        if (goal === this.arrival) toPiste = o;
      }
    const pts = o >= 0 ? this.trace(o, u) : this.straight(u);
    const n = pts.length;
    const heading = o >= 0 ? this.ph[o] : Math.atan2(u.hx, -u.hz);
    let climb = 0;
    for (let i = 2; i < n; i += 2) climb += Math.max(0, this.height(pts[i], pts[i + 1]) - this.height(pts[i - 2], pts[i - 1]));
    const piste = toPiste >= 0 ? this.lines[this.aim(pts[n - 2], pts[n - 1], heading).line].piste : null;
    return { pts, heading, piste, price: o >= 0 ? this.price : Infinity, reason: !piste ? this.why(u) : this.s.terrain.pisteDistance(pts[n - 2], pts[n - 1]) < 1 ? 'marked route without grooming' : '', climb };
  }

  /* ---------------------------------------------------------------- fields */

  private at(x: number, z: number): number {
    const i = Math.floor(x - this.x0);
    const j = Math.floor(z - this.z0);
    return i < 0 || j < 0 || i >= N || j >= N ? -1 : j * N + i;
  }

  private stone(a: number): number {
    if (this.bare[a] >= 0) return this.bare[a];
    const x = this.x0 + (a % N) + 0.5;
    const z = this.z0 + Math.floor(a / N) + 0.5;
    const { terrain } = this.s;
    return (this.bare[a] = this.height(x, z) - terrain.height(x, z) > 0.1 ? 0 : terrain.rock(x, z));
  }

  private height(x: number, z: number): number {
    const o = this.at(x, z);
    if (o < 0) return this.s.ground(x, z);
    // Bilinear between raster points that are filled on demand.
    const fx = x - this.x0 - 0.5;
    const fz = z - this.z0 - 0.5;
    const i = Math.max(0, Math.min(N - 2, Math.floor(fx)));
    const j = Math.max(0, Math.min(N - 2, Math.floor(fz)));
    const a = fx - i;
    const b = fz - j;
    return (this.level(i, j) * (1 - a) + this.level(i + 1, j) * a) * (1 - b) + (this.level(i, j + 1) * (1 - a) + this.level(i + 1, j + 1) * a) * b;
  }

  private level(i: number, j: number): number {
    const k = j * N + i;
    const v = this.high[k];
    return v === v ? v : (this.high[k] = this.s.ground(this.x0 + i + 0.5, this.z0 + j + 0.5));
  }

  /** Field value between the raster points. */
  private read(f: Float32Array, x: number, z: number): number {
    const fx = x - this.x0 - 0.5;
    const fz = z - this.z0 - 0.5;
    const i = Math.max(0, Math.min(N - 2, Math.floor(fx)));
    const j = Math.max(0, Math.min(N - 2, Math.floor(fz)));
    const a = fx - i;
    const b = fz - j;
    const o = j * N + i;
    return (f[o] * (1 - a) + f[o + 1] * a) * (1 - b) + (f[o + N] * (1 - a) + f[o + N + 1] * a) * b;
  }

  /** Writes the distance to a shape into a field wherever it is smaller than `reach`. */
  private stamp(field: Float32Array, x: number, z: number, r: number, reach: number, dist: (x: number, z: number) => number) {
    const q = r + reach;
    const i0 = Math.max(0, Math.floor(x - q - this.x0));
    const i1 = Math.min(N - 1, Math.floor(x + q - this.x0));
    const j0 = Math.max(0, Math.floor(z - q - this.z0));
    const j1 = Math.min(N - 1, Math.floor(z + q - this.z0));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const d = dist(this.x0 + i + 0.5, this.z0 + j + 0.5);
        if (d < field[j * N + i]) field[j * N + i] = d;
      }
  }

  private *survey(own: StationZone, u: Unloading): Generator<void, void> {
    const { resort, zones, profiles, solids } = this.s;
    this.x0 = Math.floor(u.x - R);
    this.z0 = Math.floor(u.z - R);
    this.high.fill(NaN);
    this.wall.fill(9);
    this.wood.fill(9);
    this.toll.fill(0);
    this.bare.fill(-1);
    this.floor.fill(0);
    const close = (x: number, z: number, r: number) => Math.abs(x - u.x) < R + r && Math.abs(z - u.z) < R + r;
    for (const s of solids)
      for (let i = 0; i < s.length; i += 3)
        if (close(s[i], s[i + 1], 5)) this.stamp(this.wall, s[i], s[i + 1], s[i + 2], COMFORT + 1, (x, z) => Math.hypot(x - s[i], z - s[i + 1]) - s[i + 2]);
    for (const { poly } of resort.meta.buildings) {
      if (!close(poly[0], poly[1], 60) || replaced(poly, zones)) continue;
      let r = 0;
      for (let i = 0; i < poly.length; i += 2) r = Math.max(r, Math.hypot(poly[i] - poly[0], poly[i + 1] - poly[1]));
      this.stamp(this.wall, poly[0], poly[1], r, COMFORT + 1, (x, z) => polygonDistance(poly, x, z));
    }
    for (const q of zones) {
      if (q === own || !close(q.x, q.z, 50)) continue;
      // At the bottom of another lift people queue on the loading side.
      const queue = !q.top && q.spec.type !== 'magic_carpet' ? 15 : 0;
      this.stamp(this.wall, q.x, q.z, q.front - q.back + queue, 3, (x, z) => {
        if (inZone(q, x, z)) return 0;
        const a = (x - q.x) * q.dx + (z - q.z) * q.dz;
        const b = (x - q.x) * -q.dz + (z - q.z) * q.dx;
        return queue && a > -2 && a < 10 && b > 0 && b < q.halfW + queue ? 0 : inZone(q, x, z, 1) ? 0.9 : inZone(q, x, z, 2) ? 1.9 : 9;
      });
    }
    // Carriers hang low in front of a station, and the track of a drag lift belongs to its riders.
    for (const p of profiles) {
      if (!p) continue;
      const drag = p.spec.type === 'drag_lift';
      for (let i = 0; i < p.y.length; i += 2) {
        const x = p.px[i];
        const z = p.pz[i];
        if (!close(x, z, 0) || inZone(own, x, z)) continue;
        const wide = p.spec.gauge / 2 + 1.2;
        if (drag) this.lay(x, z, wide, 3);
        else if (p.y[i] - p.spec.drop - this.height(x, z) < 2.6) this.stamp(this.wall, x, z, wide, 1, (a, b) => Math.hypot(a - x, b - z) - wide);
      }
    }
    // Inside the own station only the lane of the rider is free.
    const a0 = (u.x - own.x) * own.dx + (u.z - own.z) * own.dz;
    const b0 = (u.x - own.x) * -own.dz + (u.z - own.z) * own.dx;
    // Trains can be left on either side, everything else on the side of the rider.
    const side = Math.sign(u.door ? u.hx * -own.dz + u.hz * own.dx : b0) || 1;
    const wheel = own.spec.gauge / 2 + 1.6;
    const hall = u.door > 0 && own.spec.type !== 'funicular';
    this.stamp(this.wall, own.x, own.z, own.front - own.back + own.halfW, 0, (x, z) => {
      const a = (x - own.x) * own.dx + (z - own.z) * own.dz;
      const b = ((x - own.x) * -own.dz + (z - own.z) * own.dx) * side;
      const beyond = Math.max(Math.abs(b) - own.halfW, a - own.front, own.back - a);
      if (hall && beyond < APRON) this.floor[this.at(x, z)] = beyond > EDGE ? 2 : 1;
      if (beyond > 0) return 9;
      if (hall) {
        // Everything outside the way of the cabins is a platform; in front of the own door people step over its edge.
        if (Math.abs(a - a0) < 1 && b > Math.abs(b0) - 1.2) return 9;
        return Math.max(0, own.spec.type === 'cable_car' ? Math.max(TRAM_FROM - a, Math.abs(b) - TRAM_HALF) : (a > 0 ? Math.abs(b) : Math.hypot(a, b)) - own.spec.gauge / 2 - CABIN_HALF);
      }
      if (u.door) return b > b0 * side - 1 && Math.abs(a - a0) < u.door ? 9 : 0;
      if (a > a0 + 1.5) return 0;
      return own.spec.gauge && b < Math.abs(b0) - 0.9 && a > -wheel ? 0 : 9;
    });
    yield;
    this.local = [];
    for (const l of this.lines) {
      const seg: number[] = [];
      for (let i = 0; i < l.seg.length; i += 5) if (close(l.seg[i], l.seg[i + 1], 10)) seg.push(...l.seg.subarray(i, i + 5));
      if (seg.length) this.local.push({ index: l.index, piste: l.piste, seg: new Float32Array(seg) });
    }
    this.routes = this.local.some((l) => l.piste.difficulty === 'freeride');
    const t = resort.rasters.trees;
    for (let i = 0; i < t.length; i += 4) {
      if (Math.abs(t[i] - u.x) > R || Math.abs(t[i + 1] - u.z) > R) continue;
      this.stamp(this.wood, t[i], t[i + 1], 0, 5, (x, z) => Math.hypot(x - t[i], z - t[i + 1]));
    }
  }

  /** Fills `far` with a two-pass chamfer transform, scaled so that it never exceeds the straight distance. */
  private reach() {
    const { far } = this;
    const { terrain } = this.s;
    for (let k = 0; k < far.length; k++) far[k] = terrain.pisteDistance(this.x0 + (k % N) + 0.5, this.z0 + Math.floor(k / N) + 0.5) > 0 ? 0 : 1e6;
    for (const { piste, seg } of this.local)
      if (piste.difficulty === 'freeride')
        for (let i = 0; i < seg.length; i += 5) this.stamp(far, seg[i], seg[i + 1], piste.width / 2 + 8, 0, (x, z) => (Math.hypot(x - seg[i], z - seg[i + 1]) < piste.width / 2 + 8 ? 0 : 1e6));
    const pull = (k: number, q: number, d: number) => {
      if (far[q] + d < far[k]) far[k] = far[q] + d;
    };
    for (let j = 1; j < N - 1; j++)
      for (let i = 1, k = j * N + 1; i < N - 1; i++, k++) {
        pull(k, k - 1, 1);
        pull(k, k - N, 1);
        pull(k, k - N - 1, Math.SQRT2);
        pull(k, k - N + 1, Math.SQRT2);
      }
    for (let j = N - 2; j > 0; j--)
      for (let i = N - 2, k = j * N + i; i > 0; i--, k--) {
        pull(k, k + 1, 1);
        pull(k, k + N, 1);
        pull(k, k + N + 1, Math.SQRT2);
        pull(k, k + N - 1, Math.SQRT2);
      }
    for (let k = 0; k < far.length; k++) far[k] = Math.max(0, (far[k] - 1.5) * 0.92);
  }

  private lay(x: number, z: number, r: number, price: number) {
    for (let j = Math.floor(z - r - this.z0); j <= z + r - this.z0; j++)
      for (let i = Math.floor(x - r - this.x0); i <= x + r - this.x0; i++) if (i >= 0 && j >= 0 && i < N && j < N) this.toll[j * N + i] = price;
  }

  /* ---------------------------------------------------------------- search */

  /** Cheapest state for which `finish` returns a price; -1 when there is none. `finish` may stop early above `limit`. */
  private *search(own: StationZone, u: Unloading, finish: (o: number, limit: number) => number): Generator<void, number> {
    const { cost, sum, from, px, pz, ph, run, bend } = this;
    cost.fill(Infinity);
    const heap = new Heap();
    const state = (x: number, z: number, h: number) => {
      const i = Math.floor((x - this.x0) / CELL);
      const j = Math.floor((z - this.z0) / CELL);
      if (i < 1 || j < 1 || i >= M - 1 || j >= M - 1) return -1;
      return (j * M + i) * DIRS + ((Math.round((h / (2 * Math.PI)) * DIRS) + DIRS * 2) % DIRS);
    };
    const h0 = Math.atan2(u.hx, -u.hz);
    const first = state(u.x, u.z, h0);
    cost[first] = 0;
    from[first] = -1;
    px[first] = u.x;
    pz[first] = u.z;
    ph[first] = h0;
    run[first] = bend[first] = 0;
    // Every metre costs at least one, and two beyond the comfortable length.
    const rest = (a: number, r: number) => this.far[a] + Math.max(0, r + this.far[a] - Math.max(r, SOON));
    sum[first] = rest(this.at(u.x, u.z), 0);
    heap.push(first, sum[first]);
    // A narrow door may leave less room than wanted.
    const tight = Math.min(this.keep, this.read(this.wall, u.x, u.z) - 0.1);
    // Straight off the ramp before anything else; whoever lets go of a drag lift turns away from the wheel at once.
    const lead = u.door ? (own.spec.type === 'funicular' ? 3 : 2) : own.spec.type === 'drag_lift' ? 0 : 4;
    let best = Infinity;
    let end = -1;
    let count = 0;
    while (heap.size) {
      if (++count % 64 === 0) yield;
      const o = heap.pop();
      if (heap.last > sum[o]) continue;
      if (heap.last >= best || heap.last > FAR) break;
      const c = cost[o];
      if (run[o] > Math.max(lead + 2, AWAY) && this.floor[this.at(px[o], pz[o])] !== 1) {
        const f = finish(o, best - c);
        if (c + f < best) {
          best = c + f;
          end = o;
        }
      }
      const { floor } = this;
      const ground = floor[this.at(px[o], pz[o])];
      if (ground === 1 && run[o] === lead && Math.abs(bend[o]) < PIVOT)
        for (const k of [PIVOT, -PIVOT]) {
          const h = wrap(ph[o] + (Math.sign(k) * Math.PI) / 2);
          const n = state(px[o], pz[o], h);
          if (n < 0 || c + 1 >= cost[n]) continue;
          cost[n] = c + 1;
          from[n] = o;
          px[n] = px[o];
          pz[n] = pz[o];
          ph[n] = h;
          run[n] = run[o];
          bend[n] = k;
          sum[n] = c + 1 + rest(this.at(px[o], pz[o]), run[o]);
          heap.push(n, sum[n]);
        }
      for (const k of BENDS) {
        if (k && run[o] < lead) continue;
        if (Math.abs(k) > FOOT_BEND ? ground !== 1 : Math.abs(k) > GLIDE_BEND && run[o] > STEP_ROUND && !ground) continue;
        let x = px[o];
        let z = pz[o];
        let h = ph[o];
        let y = this.height(x, z);
        let price = 0;
        let side = 0;
        for (let q = 0; q < SUB && price < 1e3; q++) {
          const d = STEP / SUB;
          h += (k * d) / 2;
          x += Math.sin(h) * d;
          z -= Math.cos(h) * d;
          h += (k * d) / 2;
          const a = this.at(x, z);
          if (a < 0) {
            price = Infinity;
            break;
          }
          const room = this.read(this.wall, x, z);
          const feet = floor[a] === 1;
          if (room < (feet ? FEET : run[o] < 3 ? tight : this.keep) || this.wood[a] < TRUNK) {
            price = Infinity;
            break;
          }
          const y1 = this.height(x, z);
          const fall = (y - y1) / d;
          y = y1;
          // A few steps uphill are possible, a climb is not; steep banks are no place to get off a lift.
          if (fall < -0.3 || fall > 0.62) {
            price = Infinity;
            break;
          }
          // The slope across changes little within a step.
          if (q === 1) side = Math.abs(this.height(x + Math.cos(h), z + Math.sin(h)) - this.height(x - Math.cos(h), z - Math.sin(h))) / 2;
          if (feet) {
            price += d * (WALKED + (run[o] > SOON ? 1 : 0) + Math.max(0, Math.abs(fall) - 0.05) * 20 + Math.max(0, ELBOWS - room) * 2);
            continue;
          }
          price +=
            d *
            (1 + (run[o] > SOON ? 1 : 0) + this.toll[a] + this.stone(a) * 12 + Math.max(0, -fall) * (40 + Math.abs(k) * 200) + Math.max(0, fall - 0.25) * 12 + Math.max(0, side - 0.25) * 8 + (run[o] < EVEN ? Math.max(0, side - LEVEL) * 60 : 0) +
              Math.max(0, COMFORT - room) * 0.5 + Math.max(0, NARROW - room) ** 2 * 3 + Math.max(0, LANE - this.wood[a]) * 1.1);
        }
        if (!(price < 1e3)) continue;
        price += ground === 1 ? k * k * 6 : k * k * 70 + Math.abs(k - bend[o]) * 5;
        const n = state(x, z, h);
        if (n < 0 || c + price >= cost[n]) continue;
        cost[n] = c + price;
        from[n] = o;
        px[n] = x;
        pz[n] = z;
        ph[n] = wrap(h);
        run[n] = run[o] + STEP;
        bend[n] = k;
        sum[n] = c + price + rest(this.at(x, z), run[n]);
        heap.push(n, sum[n]);
      }
    }
    this.price = best;
    return end;
  }
  private price = Infinity;
  private keep = KEEP;

  /** The piste that suits a skier at a point with a heading best: its index and the price of the mismatch. */
  private aim(x: number, z: number, h: number): { line: number; price: number; across: number } {
    let line = -1;
    let price = Infinity;
    let offset = Infinity;
    const hx = Math.sin(h);
    const hz = -Math.cos(h);
    this.local.forEach(({ index, piste, seg }) => {
      const wide = piste.width / 2 + 3;
      let d = wide * wide;
      let o = -1;
      for (let i = 0; i < seg.length; i += 5) {
        // Points are about 10 m apart; measure across the line.
        const ex = x - seg[i];
        const ez = z - seg[i + 1];
        const along = ex * seg[i + 2] + ez * seg[i + 3];
        if (Math.abs(along) > 8) continue;
        const across = ex * -seg[i + 3] + ez * seg[i + 2];
        const q = across * across + along * along * 0.05;
        if (q < d) {
          d = q;
          o = i;
        }
      }
      if (o < 0) return;
      const off = Math.acos(Math.max(-1, Math.min(1, hx * seg[o + 2] + hz * seg[o + 3]))) * 57.3;
      if (off > 60) return;
      const left = seg[o + 4];
      const p = HARD[piste.difficulty] + Math.max(0, off - 15) * 0.5 + Math.max(0, 250 - left) * 0.12 + Math.max(0, 120 - left) * 0.6 + Math.max(0, 40 - left) * 2;
      if (p < price) {
        price = p;
        line = index;
        offset = Math.sqrt(d);
      }
    });
    return { line, price, across: offset };
  }

  /** Free way straight ahead, up to `max` metres: without steering the skis run on in their direction. */
  private ahead(x: number, z: number, h: number, max: number, test: (o: number) => boolean): number {
    const hx = Math.sin(h);
    const hz = -Math.cos(h);
    for (let d = 1; d < max; d++) {
      const o = this.at(x + hx * d, z + hz * d);
      if (o < 0) return max;
      if (!test(o)) return d;
    }
    return max;
  }

  /** Price of bare rock just behind the end of a way. */
  private scrape(x: number, z: number, h: number): number {
    return (12 - this.ahead(x, z, h, 12, (q) => this.stone(q) < 0.3)) * 5;
  }

  /** Price of getting off on a piste at a state, in metres of way. */
  private arrival(o: number, limit: number): number {
    const x = this.px[o];
    const z = this.pz[o];
    const h = this.ph[o];
    const { terrain } = this.s;
    let inside = terrain.pisteDistance(x, z);
    if (inside < 1.25 && !this.routes) return Infinity;
    const { line, price, across } = this.aim(x, z, h);
    if (line < 0 || price >= limit) return Infinity;
    // Marked routes are not groomed, so the terrain does not know their width.
    const { piste } = this.lines[line];
    if (piste.difficulty === 'freeride') inside = Math.max(inside, piste.width / 2 - across);
    if (inside < 1.25) return Infinity;
    let p = price + Math.max(0, 4 - inside) * 2;
    const y = this.height(x, z);
    const hx = Math.sin(h);
    const hz = -Math.cos(h);
    const f8 = (y - this.height(x + hx * 8, z + hz * 8)) / 8;
    const f25 = (y - this.height(x + hx * 25, z + hz * 25)) / 25;
    if (f8 < -0.03) return Infinity;
    // Room to stand and choose: not across a steep slope.
    const tilt = Math.abs(this.height(x - hz * 3, z + hx * 3) - this.height(x + hz * 3, z - hx * 3)) / 6;
    p += Math.max(0, tilt - 0.12) * 120;
    // From about 22 degrees on, whoever does not brake at once is too fast for a start.
    p += Math.max(0, Math.hypot(tilt, f8) - 0.4) * 700;
    p += Math.max(0, 0.05 - f8) * 150 + Math.max(0, 0.05 - f25) * 200 + Math.max(0, f8 - 0.25) * 60 + Math.max(0, f25 - 0.28) * 80;
    if (p >= limit) return Infinity;
    p += this.scrape(x, z, h);
    const free = this.ahead(x, z, h, 60, (q) => this.wall[q] > 1.6 && this.wood[q] > 2.2);
    p += (60 - free) * 0.5 + Math.max(0, 45 - free) * 2;
    const on = this.ahead(x, z, h, 45, (q) => terrain.pisteDistance(this.x0 + (q % N) + 0.5, this.z0 + Math.floor(q / N) + 0.5) > 0);
    return p + (45 - on) * 0.5;
  }

  /** Price of getting off on open snow: gentle, falling away and far from trees. */
  private openSlope(o: number, limit: number): number {
    const x = this.px[o];
    const z = this.pz[o];
    const h = this.ph[o];
    const a = this.at(x, z);
    if (this.wood[a] < 4.5 || this.run[o] < 12) return Infinity;
    const y = this.height(x, z);
    const hx = Math.sin(h);
    const hz = -Math.cos(h);
    const f8 = (y - this.height(x + hx * 8, z + hz * 8)) / 8;
    const f30 = (y - this.height(x + hx * 30, z + hz * 30)) / 30;
    if (f8 < -0.02) return Infinity;
    let p = Math.max(0, 0.08 - f8) * 150 + Math.max(0, 0.08 - f30) * 250 + Math.max(0, f8 - 0.22) * 150 + Math.max(0, f30 - 0.25) * 200;
    if (p >= limit) return Infinity;
    p += this.scrape(x, z, h);
    const free = this.ahead(x, z, h, 90, (q) => this.wall[q] > 1.6 && this.wood[q] > 2.5);
    p += (90 - free) * 0.7 + Math.max(0, 45 - free) * 3;
    return p;
  }

  /* ---------------------------------------------------------------- result */

  /** Points of the way to a state, half a metre apart, smoothed as far as the room allows, then 1 m apart. */
  private trace(o: number, u: Unloading): Float32Array {
    const chain: number[] = [];
    for (let q = o; q >= 0; q = this.from[q]) chain.push(q);
    chain.reverse();
    const x = [u.x];
    const z = [u.z];
    for (let i = 1; i < chain.length; i++) {
      const k = this.bend[chain[i]];
      if (Math.abs(k) === PIVOT) continue;
      let h = this.ph[chain[i - 1]];
      let a = this.px[chain[i - 1]];
      let b = this.pz[chain[i - 1]];
      const d = STEP / SUB;
      for (let q = 0; q < SUB; q++) {
        h += (k * d) / 2;
        a += Math.sin(h) * d;
        b -= Math.cos(h) * d;
        h += (k * d) / 2;
        x.push(a);
        z.push(b);
      }
    }
    const n = x.length;
    for (let it = 0; it < 8; it++)
      for (let i = 3; i < n - 3; i++) {
        const a = x[i] + (x[i - 1] + x[i + 1] - 2 * x[i]) * 0.4;
        const b = z[i] + (z[i - 1] + z[i + 1] - 2 * z[i]) * 0.4;
        if (this.read(this.wall, a, b) < Math.min(this.floor[this.at(a, b)] === 1 ? ELBOWS : this.keep + 0.3, this.read(this.wall, x[i], z[i]))) continue;
        x[i] = a;
        z[i] = b;
      }
    const pts: number[] = [];
    for (let i = 0; i < n; i += 2) pts.push(x[i], z[i]);
    if ((n - 1) % 2) pts.push(x[n - 1], z[n - 1]);
    return new Float32Array(pts);
  }

  private straight(u: Unloading): Float32Array {
    const pts = new Float32Array(26);
    for (let i = 0; i < 13; i++) pts.set([u.x + u.hx * i, u.z + u.hz * i], i * 2);
    return pts;
  }

  private why(u: Unloading): string {
    let d = Infinity;
    let y = 0;
    for (const { piste, seg } of this.lines)
      for (let i = 0; i < seg.length; i += 5) {
        const e = Math.hypot(seg[i] - u.x, seg[i + 1] - u.z) - piste.width / 2;
        if (e < d) {
          d = e;
          y = this.s.ground(seg[i], seg[i + 1]);
        }
      }
    const dy = y - this.s.ground(u.x, u.z);
    return `${d > R - 10 ? 'no piste near' : 'no way that glides to the piste'}: ${Math.max(0, d).toFixed(0)} m away, ${Math.abs(dy).toFixed(0)} m ${dy > 0 ? 'higher' : 'lower'}`;
  }
}

/** Distance to the outline of a polygon, 0 inside. */
function polygonDistance(p: number[], x: number, z: number): number {
  let inside = false;
  let d = Infinity;
  for (let a = 0, q = p.length - 2; a < p.length; q = a, a += 2) {
    if (p[a + 1] > z !== p[q + 1] > z && x < ((p[q] - p[a]) * (z - p[a + 1])) / (p[q + 1] - p[a + 1]) + p[a]) inside = !inside;
    const ex = p[q] - p[a];
    const ez = p[q + 1] - p[a + 1];
    const t = Math.max(0, Math.min(1, ((x - p[a]) * ex + (z - p[a + 1]) * ez) / (ex * ex + ez * ez || 1)));
    d = Math.min(d, Math.hypot(x - p[a] - t * ex, z - p[a + 1] - t * ez));
  }
  return inside ? 0 : d;
}

/** Binary heap of states by price. */
class Heap {
  size = 0;
  /** Price of the state that was taken last. */
  last = 0;
  private readonly id: number[] = [];
  private readonly key: number[] = [];

  push(id: number, key: number): void {
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.key[p] <= key) break;
      this.id[i] = this.id[p];
      this.key[i] = this.key[p];
      i = p;
    }
    this.id[i] = id;
    this.key[i] = key;
  }

  pop(): number {
    const top = this.id[0];
    this.last = this.key[0];
    const n = --this.size;
    const id = this.id[n];
    const key = this.key[n];
    let i = 0;
    for (;;) {
      let c = i * 2 + 1;
      if (c >= n) break;
      if (c + 1 < n && this.key[c + 1] < this.key[c]) c++;
      if (this.key[c] >= key) break;
      this.id[i] = this.id[c];
      this.key[i] = this.key[c];
      i = c;
    }
    this.id[i] = id;
    this.key[i] = key;
    return top;
  }
}
