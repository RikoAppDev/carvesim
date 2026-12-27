/** Allocation-free vector helpers on Float64Array(3) and column-major Float64Array(9) bases (X right, Y up, Z back). */
export type Vec = Float64Array;
export type Mat = Float64Array;

export const vec = (x = 0, y = 0, z = 0): Vec => Float64Array.of(x, y, z);
export const mat = (): Mat => Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);

export const clamp = (x: number, a: number, b: number): number => (x < a ? a : x > b ? b : x);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smooth = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
/** Blend factor of a first-order lag with time constant tau; exact for any dt. */
export const lag = (dt: number, tau: number): number => 1 - Math.exp(-dt / tau);

export function set(o: Vec, x: number, y: number, z: number): Vec {
  o[0] = x; o[1] = y; o[2] = z;
  return o;
}
export function copy(o: Vec, a: ArrayLike<number>): Vec {
  o[0] = a[0]; o[1] = a[1]; o[2] = a[2];
  return o;
}
export const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const len = (a: Vec): number => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
export function sub(o: Vec, a: Vec, b: Vec): Vec {
  o[0] = a[0] - b[0]; o[1] = a[1] - b[1]; o[2] = a[2] - b[2];
  return o;
}
export function add(o: Vec, a: Vec, b: Vec): Vec {
  o[0] = a[0] + b[0]; o[1] = a[1] + b[1]; o[2] = a[2] + b[2];
  return o;
}
/** o = a + b * s */
export function mad(o: Vec, a: Vec, b: Vec, s: number): Vec {
  o[0] = a[0] + b[0] * s; o[1] = a[1] + b[1] * s; o[2] = a[2] + b[2] * s;
  return o;
}
export function scale(o: Vec, a: Vec, s: number): Vec {
  o[0] = a[0] * s; o[1] = a[1] * s; o[2] = a[2] * s;
  return o;
}
export function mix(o: Vec, a: Vec, b: Vec, t: number): Vec {
  o[0] = a[0] + (b[0] - a[0]) * t; o[1] = a[1] + (b[1] - a[1]) * t; o[2] = a[2] + (b[2] - a[2]) * t;
  return o;
}
export function cross(o: Vec, a: Vec, b: Vec): Vec {
  const x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0];
  o[0] = x; o[1] = y; o[2] = z;
  return o;
}
export function norm(o: Vec, a: Vec): Vec {
  const l = Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]) || 1;
  o[0] = a[0] / l; o[1] = a[1] / l; o[2] = a[2] / l;
  return o;
}
/** o = component of a perpendicular to unit n, normalised. */
export function perp(o: Vec, a: Vec, n: Vec): Vec {
  const d = dot(a, n);
  o[0] = a[0] - n[0] * d; o[1] = a[1] - n[1] * d; o[2] = a[2] - n[2] * d;
  return norm(o, o);
}
/** o = p + M * (x, y, z) */
export function at(o: Vec, p: Vec, m: Mat, x: number, y: number, z: number): Vec {
  const px = p[0], py = p[1], pz = p[2];
  o[0] = px + m[0] * x + m[3] * y + m[6] * z;
  o[1] = py + m[1] * x + m[4] * y + m[7] * z;
  o[2] = pz + m[2] * x + m[5] * y + m[8] * z;
  return o;
}
/** Basis from Y (kept exactly) and an approximate X. */
export function basisYX(o: Mat, y: Vec, x: Vec): Mat {
  const d = x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  let ax = x[0] - y[0] * d, ay = x[1] - y[1] * d, az = x[2] - y[2] * d;
  const l = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
  ax /= l; ay /= l; az /= l;
  const bx = y[0], by = y[1], bz = y[2];
  o[0] = ax; o[1] = ay; o[2] = az;
  o[3] = bx; o[4] = by; o[5] = bz;
  o[6] = ay * bz - az * by; o[7] = az * bx - ax * bz; o[8] = ax * by - ay * bx;
  return o;
}
/** Re-orthonormalises a blended basis, keeping X first. */
export function ortho(o: Mat): Mat {
  let l = Math.sqrt(o[0] * o[0] + o[1] * o[1] + o[2] * o[2]) || 1;
  o[0] /= l; o[1] /= l; o[2] /= l;
  const d = o[0] * o[3] + o[1] * o[4] + o[2] * o[5];
  o[3] -= o[0] * d; o[4] -= o[1] * d; o[5] -= o[2] * d;
  l = Math.sqrt(o[3] * o[3] + o[4] * o[4] + o[5] * o[5]) || 1;
  o[3] /= l; o[4] /= l; o[5] /= l;
  o[6] = o[1] * o[5] - o[2] * o[4];
  o[7] = o[2] * o[3] - o[0] * o[5];
  o[8] = o[0] * o[4] - o[1] * o[3];
  return o;
}
export function mixMat(o: Mat, a: Mat, b: Mat, t: number): Mat {
  for (let i = 0; i < 9; i++) o[i] = a[i] + (b[i] - a[i]) * t;
  return ortho(o);
}
export function copyMat(o: Mat, a: Mat): Mat {
  for (let i = 0; i < 9; i++) o[i] = a[i];
  return o;
}
/** o = basis m rotated by the smallest rotation that takes unit a onto unit b. */
export function swing(o: Mat, m: Mat, a: Vec, b: Vec): Mat {
  const vx = a[1] * b[2] - a[2] * b[1], vy = a[2] * b[0] - a[0] * b[2], vz = a[0] * b[1] - a[1] * b[0];
  const c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const k = 1 / Math.max(1e-4, 1 + c);
  for (let i = 0; i < 9; i += 3) {
    const x = m[i], y = m[i + 1], z = m[i + 2];
    const cx = vy * z - vz * y, cy = vz * x - vx * z, cz = vx * y - vy * x;
    o[i] = x + cx + k * (vy * cz - vz * cy);
    o[i + 1] = y + cy + k * (vz * cx - vx * cz);
    o[i + 2] = z + cz + k * (vx * cy - vy * cx);
  }
  return o;
}
/** Rotates v about unit axis k. */
export function rotate(o: Vec, v: Vec, k: Vec, a: number): Vec {
  const c = Math.cos(a), s = Math.sin(a), d = dot(v, k) * (1 - c);
  const x = v[0] * c + (k[1] * v[2] - k[2] * v[1]) * s + k[0] * d;
  const y = v[1] * c + (k[2] * v[0] - k[0] * v[2]) * s + k[1] * d;
  const z = v[2] * c + (k[0] * v[1] - k[1] * v[0]) * s + k[2] * d;
  o[0] = x; o[1] = y; o[2] = z;
  return o;
}

/**
 * First-order lag, exact for a target that moves linearly within the step, so that 30 Hz and 144 Hz agree.
 */
export class Lag {
  x: number;
  private t = 0;
  private ready = false;
  constructor(x0 = 0) {
    this.x = x0;
  }
  reset(): void {
    this.ready = false;
  }
  step(target: number, dt: number, tau: number): number {
    if (!this.ready || dt > 0.5) {
      this.x = this.t = target;
      this.ready = true;
    } else if (dt > 0) {
      const s = ((target - this.t) / dt) * tau;
      this.x = target - s + (this.x - this.t + s) * Math.exp(-dt / tau);
      this.t = target;
    }
    return this.x;
  }
}

/**
 * Damped spring x'' = -w^2 (x - target) - 2 z w (x' - 0), integrated with its closed-form solution for a target
 * that moves linearly within the step.
 */
export class Spring {
  x: Float64Array;
  v: Float64Array;
  private t: Float64Array;
  private ready = false;
  constructor(private n: number, private w: number, private z: number) {
    this.x = new Float64Array(n);
    this.v = new Float64Array(n);
    this.t = new Float64Array(n);
  }
  reset(): void {
    this.ready = false;
  }
  step(target: ArrayLike<number>, dt: number): Float64Array {
    const { x, v, t, w, z, n } = this;
    if (!this.ready || dt > 0.5) {
      for (let i = 0; i < n; i++) { x[i] = t[i] = target[i]; v[i] = 0; }
      this.ready = true;
      return x;
    }
    if (dt <= 0) return x;
    const e = Math.exp(-z * w * dt);
    const wd = w * Math.sqrt(Math.max(1e-6, 1 - z * z)), c = Math.cos(wd * dt), q = Math.sin(wd * dt);
    for (let i = 0; i < n; i++) {
      const r = (target[i] - t[i]) / dt, off = ((2 * z) / w) * r;
      const d = x[i] - t[i] + off, u = v[i] - r;
      const b = (u + z * w * d) / wd;
      x[i] = target[i] - off + e * (d * c + b * q);
      v[i] = r + e * (u * c - ((w * w * d + z * w * u) / wd) * q);
      t[i] = target[i];
    }
    return x;
  }
}

/** Smooth curve through (xs, ys) with x rising; `loop` = the last key is the first one of the next round. */
export function curve(xs: readonly number[], ys: readonly number[], x: number, loop = false): number {
  const n = xs.length;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  let i = 0;
  while (x > xs[i + 1]) i++;
  const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, d = (ys[i + 1] - ys[i]) / h;
  const m0 = i > 0 ? slope(xs, ys, i - 1, h, d) : loop ? join(xs[n - 1] - xs[n - 2], (ys[n - 1] - ys[n - 2]) / (xs[n - 1] - xs[n - 2]), h, d) : d;
  const m1 = i + 2 < n ? join(h, d, xs[i + 2] - xs[i + 1], (ys[i + 2] - ys[i + 1]) / (xs[i + 2] - xs[i + 1])) : loop ? join(h, d, xs[1] - xs[0], (ys[1] - ys[0]) / (xs[1] - xs[0])) : d;
  const t2 = t * t, t3 = t2 * t;
  return ys[i] * (2 * t3 - 3 * t2 + 1) + ys[i + 1] * (3 * t2 - 2 * t3) + h * (m0 * (t3 - 2 * t2 + t) + m1 * (t3 - t2));
}
/** Slope at a key between spans of length h0 and h1 with the mean slopes d0 and d1. */
const join = (h0: number, d0: number, h1: number, d1: number): number => (d0 * h1 + d1 * h0) / (h0 + h1);
const slope = (xs: readonly number[], ys: readonly number[], i: number, h: number, d: number): number => {
  const h0 = xs[i + 1] - xs[i];
  return join(h0, (ys[i + 1] - ys[i]) / h0, h, d);
};

/** What is left of a jump in position and speed when one movement takes over from another; dies out critically damped. */
export class Fade {
  x = 0;
  private v = 0;
  constructor(private readonly w: number) {}
  start(x: number, v: number): void {
    this.x = x;
    this.v = v;
  }
  clear(): void {
    this.x = this.v = 0;
  }
  step(dt: number): number {
    const { w } = this, b = this.v + w * this.x, e = Math.exp(-w * dt);
    this.x = (this.x + b * dt) * e;
    this.v = b * e - w * this.x;
    return this.x;
  }
}
