import type { TerrainSampler } from '../core/types';
import { boardAt, unloadAt, type Profile } from './profile';

/** Position of a carrier: grip point, horizontal unit heading, rope slope, speed along the rope. */
export interface CarrierPose {
  x: number;
  y: number;
  z: number;
  hx: number;
  hz: number;
  slope: number;
  speed: number;
  /** 0 on the line, 1 in a station. */
  dock: number;
}

export const newPose = (): CarrierPose => ({ x: 0, y: 0, z: 0, hx: 0, hz: -1, slope: 0, speed: 0, dock: 0 });

const STRIDE = 8;

/**
 * Closed way of a circulating lift, sampled at equal time steps. All carriers run through the same table with a
 * constant delay between them, which gives the bunching in the stations and the spreading on the line for free.
 */
export class Loop {
  readonly total: number;
  readonly count: number;
  readonly headway: number;
  /** Times at which a carrier passes the front of the terminals and the turning wheels. */
  readonly tBoard: number;
  readonly tUnload: number;
  readonly tTop: number;
  /** Time at which a carrier has gone `s` metres from the bottom wheel on the way up. */
  readonly timeAt: (s: number) => number;
  private readonly dt: number;
  private readonly n: number;
  private readonly data: Float32Array;

  constructor(readonly p: Profile) {
    const { spec, length: L } = p;
    const T = spec.terminal;
    const g = spec.gauge / 2;
    const v = spec.speed;
    // Way points in order of travel: up the right side, around the top wheel, down, around the bottom wheel.
    const way: number[] = [];
    const time: number[] = [];
    let t = 0;
    let lx = 0;
    let ly = 0;
    let lz = 0;
    let lv = 0;
    const speedAt = (e: number) => {
      // e: distance from the wheel along the terminal. Tyre conveyors accelerate over the last part of the terminal.
      if (!spec.detachable) return v;
      const a = T * 0.42;
      const b = T + 1;
      if (e <= a) return spec.slow;
      if (e >= b) return v;
      return Math.sqrt(spec.slow * spec.slow + ((v * v - spec.slow * spec.slow) * (e - a)) / (b - a));
    };
    const add = (x: number, y: number, z: number, hx: number, hz: number, sl: number, sp: number, dock: number) => {
      if (time.length) t += Math.hypot(x - lx, y - ly, z - lz) / Math.max(0.05, (sp + lv) / 2);
      way.push(x, y, z, hx, hz, sl, sp, dock);
      time.push(t);
      lx = x;
      ly = y;
      lz = z;
      lv = sp;
    };
    const n = p.y.length;
    const line = (dir: 1 | -1) => {
      for (let q = 0; q < n; q++) {
        const i = dir > 0 ? q : n - 1 - q;
        const s = Math.min(L, i * p.step);
        const e = Math.min(s, L - s);
        const x = p.px[i] - p.dz[i] * g * dir;
        const z = p.pz[i] + p.dx[i] * g * dir;
        add(x, p.y[i], z, p.dx[i] * dir, p.dz[i] * dir, p.slope[i] * dir, speedAt(e), e < T ? 1 : 0);
      }
    };
    const turn = (i: number, dir: 1 | -1) => {
      const dx = p.dx[i] * dir;
      const dz = p.dz[i] * dir;
      const m = 14;
      for (let k = 1; k < m; k++) {
        const a = (k / m) * Math.PI;
        const c = Math.cos(a);
        const s = Math.sin(a);
        // Right of travel is (-dz, dx); the turn goes to the left.
        add(p.px[i] + (-dz * c + dx * s) * g, p.y[i], p.pz[i] + (dx * c + dz * s) * g, dx * c + dz * s, dz * c - dx * s, 0, spec.slow, 1);
      }
    };
    line(1);
    turn(n - 1, 1);
    line(-1);
    turn(0, -1);
    t += Math.hypot(way[0] - lx, way[2] - lz) / Math.max(0.05, spec.slow);

    this.total = t;
    this.count = Math.max(2, Math.round(t / spec.headway));
    this.headway = t / this.count;
    this.dt = t < 900 ? 0.25 : 0.5;
    this.n = Math.ceil(t / this.dt);
    this.dt = t / this.n;
    this.data = new Float32Array((this.n + 1) * STRIDE);
    const m = time.length;
    for (let i = 0, k = 0; i <= this.n; i++) {
      const q = i * this.dt;
      while (k + 1 < m && time[k + 1] < q) k++;
      const last = k + 1 >= m;
      const a = k * STRIDE;
      const b = last ? 0 : a + STRIDE;
      const t0 = time[k];
      const t1 = last ? t : time[k + 1];
      const f = t1 > t0 ? Math.min(1, (q - t0) / (t1 - t0)) : 0;
      for (let j = 0; j < STRIDE; j++) this.data[i * STRIDE + j] = way[a + j] + (way[b + j] - way[a + j]) * f;
    }
    const up = time.slice(0, n);
    this.timeAt = (s) => {
      const f = Math.max(0, Math.min(n - 1.001, s / p.step));
      const i = Math.floor(f);
      return up[i] + (up[i + 1] - up[i]) * (f - i);
    };
    this.tBoard = this.timeAt(boardAt(spec));
    this.tUnload = this.timeAt(L - unloadAt(spec));
    this.tTop = this.timeAt(L);
  }

  /** Pose of carrier k at lift time t. */
  at(t: number, out: CarrierPose): CarrierPose {
    let q = t % this.total;
    if (q < 0) q += this.total;
    const f = q / this.dt;
    const i = Math.min(this.n - 1, Math.floor(f));
    const w = f - i;
    const d = this.data;
    const a = i * STRIDE;
    const b = a + STRIDE;
    // Cubic through the neighbours: a carrier has mass, its speed never changes from one moment to the next.
    const p = (i > 0 ? i - 1 : this.n - 1) * STRIDE;
    const r = (i + 2 <= this.n ? i + 2 : 1) * STRIDE;
    const w2 = w * w;
    const w3 = w2 * w;
    const kp = (2 * w2 - w3 - w) / 2;
    const ka = (3 * w3 - 5 * w2 + 2) / 2;
    const kb = (4 * w2 - 3 * w3 + w) / 2;
    const kr = (w3 - w2) / 2;
    out.x = d[p] * kp + d[a] * ka + d[b] * kb + d[r] * kr;
    out.y = d[p + 1] * kp + d[a + 1] * ka + d[b + 1] * kb + d[r + 1] * kr;
    out.z = d[p + 2] * kp + d[a + 2] * ka + d[b + 2] * kb + d[r + 2] * kr;
    const hx = d[a + 3] + (d[b + 3] - d[a + 3]) * w;
    const hz = d[a + 4] + (d[b + 4] - d[a + 4]) * w;
    const l = 1 / (Math.sqrt(hx * hx + hz * hz) || 1);
    out.hx = hx * l;
    out.hz = hz * l;
    out.slope = d[a + 5] + (d[b + 5] - d[a + 5]) * w;
    out.speed = d[a + 6] + (d[b + 6] - d[a + 6]) * w;
    out.dock = d[a + 7] + (d[b + 7] - d[a + 7]) * w;
    return out;
  }
}

/** Two carriers in shuttle service: one goes up while the other comes down. */
export class Shuttle {
  readonly length: number;
  readonly run: number;
  readonly dwell = 45;
  readonly cycle: number;
  private readonly acc = 0.35;
  private readonly v: number;

  constructor(
    readonly s0: number,
    readonly s1: number,
    speed: number,
    /** Fills x, y, z, heading and slope of the way at a distance s. */
    private readonly way: (s: number, side: 1 | -1, out: CarrierPose) => void,
  ) {
    this.length = s1 - s0;
    this.v = Math.min(speed, Math.sqrt(this.acc * this.length));
    this.run = this.length / this.v + this.v / this.acc;
    this.cycle = 2 * (this.run + this.dwell);
  }

  /** Distance covered `t` seconds after departure. */
  private covered(t: number): number {
    const ta = this.v / this.acc;
    if (t <= 0) return 0;
    if (t >= this.run) return this.length;
    if (t < ta) return 0.5 * this.acc * t * t;
    if (t > this.run - ta) return this.length - 0.5 * this.acc * (this.run - t) * (this.run - t);
    return this.v * (t - ta / 2);
  }

  private speedAt(t: number): number {
    if (t <= 0 || t >= this.run) return 0;
    return Math.min(this.v, this.acc * t, this.acc * (this.run - t));
  }

  /** Carrier 0 leaves the bottom at t = 0, carrier 1 the top. */
  at(t: number, which: 0 | 1, out: CarrierPose): CarrierPose {
    let q = t % this.cycle;
    if (q < 0) q += this.cycle;
    const half = this.run + this.dwell;
    let up = true;
    if (q >= half) {
      q -= half;
      up = false;
    }
    const c = this.covered(q);
    const rising = up === (which === 0);
    const s = rising ? this.s0 + c : this.s1 - c;
    this.way(s, which === 0 ? 1 : -1, out);
    out.speed = this.speedAt(q) * (rising ? 1 : -1);
    out.dock = c < 25 || c > this.length - 25 ? 1 : 0;
    return out;
  }
}

/** Track of a funicular or rack railway: smooth grade, separate samples for the train and the track bed. */
export interface Rail {
  length: number;
  step: number;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
}

export function buildRail(line: number[], terrain: TerrainSampler, step = 4): Rail {
  const cum = [0];
  for (let i = 2; i < line.length; i += 2) cum.push(cum[cum.length - 1] + Math.hypot(line[i] - line[i - 2], line[i + 1] - line[i - 1]));
  const length = cum[cum.length - 1];
  const n = Math.max(3, Math.round(length / step) + 1);
  const ds = length / (n - 1);
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  const z = new Float32Array(n);
  for (let i = 0, k = 0; i < n; i++) {
    const s = i * ds;
    while (k + 2 < cum.length && s > cum[k + 1]) k++;
    const f = Math.min(1, (s - cum[k]) / (cum[k + 1] - cum[k] || 1));
    x[i] = line[k * 2] + (line[k * 2 + 2] - line[k * 2]) * f;
    z[i] = line[k * 2 + 1] + (line[k * 2 + 3] - line[k * 2 + 1]) * f;
  }
  const smooth = (a: Float32Array, times: number) => {
    for (let q = 0; q < times; q++) {
      let prev = a[0];
      for (let i = 1; i < n - 1; i++) {
        const c = a[i];
        a[i] = (prev + 2 * c + a[i + 1]) / 4;
        prev = c;
      }
    }
  };
  smooth(x, 10);
  smooth(z, 10);
  for (let i = 0; i < n; i++) y[i] = terrain.height(x[i], z[i]);
  const g = y.slice();
  smooth(y, 60);
  // The bed lies on an embankment where the ground dips and never below the snow by more than a shallow cut.
  for (let i = 0; i < n; i++) y[i] = Math.max(y[i], g[i] - 0.4) + 0.35;
  smooth(y, 12);
  return { length, step: ds, x, y, z };
}

export function railAt(r: Rail, s: number, out: { x: number; y: number; z: number }) {
  const f = Math.max(0, Math.min(r.length, s)) / r.step;
  const i = Math.min(r.x.length - 2, Math.floor(f));
  const w = f - i;
  out.x = r.x[i] + (r.x[i + 1] - r.x[i]) * w;
  out.y = r.y[i] + (r.y[i + 1] - r.y[i]) * w;
  out.z = r.z[i] + (r.z[i + 1] - r.z[i]) * w;
  return out;
}
