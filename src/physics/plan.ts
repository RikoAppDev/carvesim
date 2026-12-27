import type { SurfaceSample, SnowSample, TerrainSampler } from '../core/types';
import { G } from './params';

/*
 * Admissible speed along a line, as in minimum-time trajectory planning for vehicles:
 * a pointwise limit from curvature, slope, terrain shape and lean, then a backward pass with the
 * braking that the slope leaves and a forward pass with gravity, friction and drag.
 */

export interface PlanOptions {
  /** Platform force over normal force that the skier uses in a turn (tangent of the lean). */
  platform: number;
  /** Largest rate of change of the lateral acceleration, m/s3. */
  jerk: number;
  /** Half width in which the line may be straightened, m. */
  slack: number;
  /** Largest cut towards the inside where the line itself turns around a pole, m. */
  cut: number;
  /** Braking on a straight without a full skid, multiples of g: glide friction and small direction changes. */
  scrub: number;
  /** Braking of a skid on a straight over the load on the skis, on top of `scrub`; 0 for a racer who does not do it. */
  check: number;
  /** Braking force of drifting skis over the lateral force of the turn. */
  braking: number;
  /** Speed never planned above this, m/s. */
  top: number;
  /** Air density times drag area over twice the mass, 1/m: tucked, and standing up to brake. */
  drag: number;
  wind: number;
  mu: number;
  /** Speed at the first point, m/s. */
  start: number;
}

/** Change of the load by the shape of the slope at which nobody skids any more, multiples of g. */
const WAVE = 0.6;
/** Speed above which nobody puts the skis across, m/s. */
const FAST = 30;
/** Time a racer takes to let the skis run again before a dip or a crest, s. */
const RELEASE = 0.7;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

/** Points of `line` (x, z pairs) at equal arc length; returns the number of points. */
function resample(line: ArrayLike<number>, ds: number): { x: Float64Array; z: Float64Array; n: number; ds: number } {
  const m = line.length / 2;
  let len = 0;
  for (let i = 1; i < m; i++) len += Math.hypot(line[2 * i] - line[2 * i - 2], line[2 * i + 1] - line[2 * i - 1]);
  const n = Math.max(3, Math.round(len / ds) + 1);
  const d = len / (n - 1);
  const x = new Float64Array(n), z = new Float64Array(n);
  let k = 1, acc = 0;
  let seg = Math.hypot(line[2] - line[0], line[3] - line[1]);
  for (let i = 0; i < n; i++) {
    const s = i * d;
    while (k < m - 1 && acc + seg < s) {
      acc += seg;
      k++;
      seg = Math.hypot(line[2 * k] - line[2 * k - 2], line[2 * k + 1] - line[2 * k - 1]);
    }
    const f = seg > 0 ? clamp((s - acc) / seg, 0, 1) : 0;
    x[i] = line[2 * k - 2] + (line[2 * k] - line[2 * k - 2]) * f;
    z[i] = line[2 * k - 1] + (line[2 * k + 1] - line[2 * k - 1]) * f;
  }
  return { x, z, n, ds: d };
}

export class LinePlan {
  readonly n: number;
  readonly ds: number;
  readonly x: Float64Array;
  readonly z: Float64Array;
  /** Unit tangent. */
  readonly tx: Float32Array;
  readonly tz: Float32Array;
  /** Curvature in plan view, positive to the right, 1/m. */
  readonly k: Float32Array;
  /** Rise over run along the line, negative downhill. */
  readonly grade: Float32Array;
  /** Curvature of the profile, positive in a compression, 1/m. */
  readonly bend: Float32Array;
  /** Cosine of the surface slope. */
  readonly ny: Float32Array;
  /** Downhill pull to the right of the line, m/s2. */
  readonly side: Float32Array;
  /** Pointwise limit and planned speed, m/s. */
  readonly limit: Float32Array;
  readonly v: Float32Array;
  /** Where a racer can check the speed with a skid on a straight, 0..1. */
  readonly even: Float32Array;

  constructor(line: ArrayLike<number>, terrain: TerrainSampler, readonly opts: PlanOptions) {
    const fine = resample(line, 1.5);
    const n = (this.n = fine.n);
    this.ds = fine.ds;
    const x = (this.x = fine.x), z = (this.z = fine.z);
    this.straighten(line);

    const f = () => new Float32Array(n);
    this.tx = f();
    this.tz = f();
    this.k = f();
    this.grade = f();
    this.bend = f();
    this.ny = f();
    this.side = f();
    this.limit = f();
    this.v = f();
    this.even = f();
    const { tx, tz, k, grade, bend, ny, side } = this;
    const ds = this.ds;
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      const dx = x[b] - x[a], dz = z[b] - z[a];
      const l = Math.hypot(dx, dz) || 1;
      tx[i] = dx / l;
      tz[i] = dz / l;
    }
    for (let i = 1; i < n - 1; i++) {
      const cross = tx[i - 1] * tz[i + 1] - tz[i - 1] * tx[i + 1];
      k[i] = Math.asin(clamp(cross, -1, 1)) / (2 * ds);
    }
    const s: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };
    const h = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      terrain.surface(x[i], z[i], s);
      h[i] = s.h;
      ny[i] = s.ny;
      side[i] = G * s.ny * (-s.nx * tz[i] + s.nz * tx[i]);
    }
    /* Legs even out what is shorter than about 12 m. */
    const w = Math.max(1, Math.round(6 / ds));
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - w), b = Math.min(n - 1, i + w);
      grade[i] = (h[b] - h[a]) / ((b - a) * ds);
      if (i - w >= 0 && i + w < n) bend[i] = (h[b] - 2 * h[i] + h[a]) / (w * w * ds * ds * Math.pow(1 + grade[i] * grade[i], 1.5));
    }
    this.speeds(terrain);
  }

  /** Least curvature inside the corridor, from coarse to fine spacing. */
  private straighten(line: ArrayLike<number>): void {
    const { slack, cut } = this.opts;
    if (slack <= 0) return;
    const { x, z, n } = this;
    const ox = Float64Array.from(x), oz = Float64Array.from(z);
    const lo = new Float32Array(n), hi = new Float32Array(n);
    const px = new Float32Array(n), pz = new Float32Array(n);
    const reach = Math.max(1, Math.round(4.5 / this.ds));
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      const l = Math.hypot(ox[b] - ox[a], oz[b] - oz[a]) || 1;
      /* Right-hand normal of the original line. */
      px[i] = -(oz[b] - oz[a]) / l;
      pz[i] = (ox[b] - ox[a]) / l;
      const c = Math.max(0, i - reach), d = Math.min(n - 1, i + reach);
      const sag = (ox[c] - 2 * ox[i] + ox[d]) * px[i] + (oz[c] - 2 * oz[i] + oz[d]) * pz[i];
      const k = d - i === reach && i - c === reach ? sag / (reach * reach * this.ds * this.ds) : 0;
      const pole = clamp((Math.abs(k) - 0.012) / 0.015, 0, 1);
      const inner = slack + (Math.min(cut, slack) - slack) * pole;
      lo[i] = k < 0 ? -inner : -slack;
      hi[i] = k > 0 ? inner : slack;
    }
    void line;
    const off = new Float32Array(n);
    let stride = 1;
    while (stride * this.ds < 20) stride *= 2;
    for (; stride >= 1; stride >>= 1) {
      const q = stride;
      for (let it = 0; it < 60; it++) {
        for (let i = 2 * q; i < n - 2 * q; i += q) {
          /* Root of the fourth difference at this point with its neighbours held. */
          const ax = (4 * (x[i - q] + x[i + q]) - x[i - 2 * q] - x[i + 2 * q]) / 6;
          const az = (4 * (z[i - q] + z[i + q]) - z[i - 2 * q] - z[i + 2 * q]) / 6;
          const e = clamp((ax - ox[i]) * px[i] + (az - oz[i]) * pz[i], lo[i], hi[i]);
          off[i] += (e - off[i]) * 1.2;
          off[i] = clamp(off[i], lo[i], hi[i]);
          x[i] = ox[i] + px[i] * off[i];
          z[i] = oz[i] + pz[i] * off[i];
        }
      }
      if (q > 1) {
        const p = q >> 1;
        for (let i = p; i < n - p; i += q) {
          off[i] = clamp((off[i - p] + off[i + p]) / 2, lo[i], hi[i]);
          x[i] = ox[i] + px[i] * off[i];
          z[i] = oz[i] + pz[i] * off[i];
        }
      }
    }
  }

  private speeds(terrain: TerrainSampler): void {
    const { n, ds, k, ny, side, bend, grade, limit, v, even, opts } = this;
    const A = opts.platform;
    for (let i = 0; i < n; i++) {
      const kk = Math.abs(k[i]);
      const pull = k[i] >= 0 ? side[i] : -side[i];
      /* The slope helps a turn that goes downhill and works against one that goes uphill. */
      const num = Math.max(0.15 * G, A * G * ny[i] + pull);
      const crest = bend[i] < 0 ? bend[i] * clamp(kk * 200, 0, 1) : 0.6 * bend[i];
      const den = kk - A * crest;
      let vm = den > 1e-5 ? Math.sqrt(num / den) : opts.top;
      if (i > 1 && i < n - 2) {
        const dk = Math.abs(k[i + 2] - k[i - 2]) / (4 * ds);
        if (dk > 1e-7) vm = Math.min(vm, Math.cbrt(opts.jerk / dk));
      }
      limit[i] = Math.min(vm, opts.top);
    }
    const snow: SnowSample = { groomed: 1, loose: 0, density: 400, hardness: 4e7, shear: 9e4, mu: opts.mu };
    terrain.snow(this.x[0], this.z[0], snow);
    const mu = snow.mu;
    v[n - 1] = limit[n - 1];
    for (let i = n - 2; i >= 0; i--) {
      const u = v[i + 1];
      const sin = -grade[i] * ny[i];
      /* On a straight the racer stands up into the wind; in a turn the skis can also drift. */
      const used = Math.min(A * G, Math.abs(k[i]) * u * u);
      /* Skis across the path need an even slope: over a crest they carry nothing, in a dip they catch. */
      const wave = (Math.abs(bend[i]) * u * u) / G;
      const calm = clamp((WAVE - wave) / (0.5 * WAVE), 0, 1) * (1 - clamp(used / 6, 0, 1)) * (1 - clamp((u - FAST) / 6, 0, 1));
      even[i] = Math.min(calm, even[i + 1] + ds / (RELEASE * u));
      const dec = opts.scrub * G * ny[i] + opts.braking * used + opts.check * G * even[i] + opts.wind * u * u - G * sin;
      /* Where the slope is too steep to brake, the turns themselves have to hold the speed. */
      v[i] = Math.min(limit[i], Math.sqrt(Math.max(1, u * u + 2 * ds * Math.max(0.3, dec))));
    }
    let u = Math.max(1, opts.start);
    for (let i = 0; i < n; i++) {
      if (u < v[i]) v[i] = Math.max(1, u);
      u = v[i];
      const acc = -G * grade[i] * ny[i] - mu * (G * ny[i] + Math.abs(k[i]) * u * u) - opts.drag * u * u;
      u = Math.sqrt(Math.max(1, u * u + 2 * ds * acc));
    }
  }

  /** Time over the planned speeds, s. */
  time(): number {
    let t = 0;
    for (let i = 1; i < this.n; i++) {
      const g = this.grade[i];
      t += (this.ds * Math.sqrt(1 + g * g) * 2) / (this.v[i] + this.v[i - 1]);
    }
    return t;
  }
}
