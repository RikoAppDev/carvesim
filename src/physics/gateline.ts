/*
 * Way of the feet through a slalom or giant slalom. Among all ways that pass every turning pole at the wanted distance it
 * is the one with the least change of curvature: a skier cannot go from one edge to the other at once. The way is a
 * sideways offset u(s) from a calm reference line; the integral of (u'' + k)^2 + (soft u''')^2 under the conditions at the
 * poles is a banded system of linear equations, so the curvature is continuous everywhere and the solution exact. An
 * offset is only that simple close to the reference, so the way found first is the reference of the next one.
 */

export interface TurningPole {
  inner: { x: number; z: number };
  /** +1: the turn goes to the right around the pole, -1: to the left. */
  turn: number;
}

/** How one racer wants to pass each gate. */
export interface GateWish {
  /** Distance of the middle of the boots from the turning pole, m. */
  clear: ArrayLike<number>;
  /** Slope against the course with which the way already leads to the next gate at the pole; negative for a late turn. */
  early: ArrayLike<number>;
}

/** Half bandwidth of the equations. */
const W = 3;

/** Solves H x = b in place for a symmetric positive band matrix, stored as rows of the lower band. */
export function solveBand(h: Float64Array, b: Float64Array, n: number, band = W): void {
  const w = band + 1;
  for (let i = 0; i < n; i++) {
    const from = Math.max(0, i - band);
    for (let j = from; j <= i; j++) {
      let s = h[i * w + j - i + band];
      for (let k = Math.max(from, j - band); k < j; k++) s -= h[i * w + k - i + band] * h[j * w + k - j + band];
      h[i * w + j - i + band] = j === i ? Math.sqrt(Math.max(s, 1e-14)) : s / h[j * w + band];
    }
    let s = b[i];
    for (let k = from; k < i; k++) s -= h[i * w + k - i + band] * b[k];
    b[i] = s / h[i * w + band];
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let k = i + 1; k <= Math.min(n - 1, i + band); k++) s -= h[k * w + i - k + band] * b[k];
    b[i] = s / h[i * w + band];
  }
}

/** Turns samples into the coefficients of the cubic B-spline through them; `w` is workspace. */
export function spline(a: Float64Array, w: Float64Array, n: number): void {
  let up = (w[0] = 0);
  for (let i = 1; i < n - 1; i++) {
    const m = 1 / (4 - up);
    up = w[i] = m;
    a[i] = (6 * a[i] - a[i - 1]) * m;
  }
  for (let i = n - 2; i > 0; i--) a[i] -= w[i] * a[i + 1];
}

/** Value of that spline between the samples i and i + 1; not even its second derivative has steps. */
export function curve(a: ArrayLike<number>, i: number, f: number, last: number): number {
  const p1 = a[i], p2 = a[i < last ? i + 1 : last], p0 = i > 0 ? a[i - 1] : 2 * p1 - p2, p3 = i + 1 < last ? a[i + 2] : 2 * p2 - p1;
  const g = 1 - f;
  return (g * g * g * p0 + (4 + 3 * f * f * (f - 2)) * p1 + (4 + 3 * g * g * (g - 2)) * p2 + f * f * f * p3) / 6;
}

/** Its first derivative per sample. */
export function rate(a: ArrayLike<number>, i: number, f: number, last: number): number {
  const p1 = a[i], p2 = a[i < last ? i + 1 : last], p0 = i > 0 ? a[i - 1] : 2 * p1 - p2, p3 = i + 1 < last ? a[i + 2] : 2 * p2 - p1;
  const g = 1 - f;
  return 0.5 * (g * g * (p1 - p0) + (1 + 2 * f * g) * (p2 - p1) + f * f * (p3 - p2));
}

/** The part that all racers of a course share: reference line and the place of every pole on it. */
export class GateMap {
  n = 0;
  ds = 1;
  x: Float64Array = new Float64Array(0);
  z: Float64Array = new Float64Array(0);
  /** Unit normal to the right. */
  private nx = new Float64Array(0);
  private nz = new Float64Array(0);
  /** Curvature of the reference, 1/m, positive to the right. */
  private k = new Float64Array(0);
  /** Per gate: place on the reference (index, not whole), offset of the pole, side of the turn, distance to its neighbours, m. */
  readonly at: Float64Array;
  readonly pole: Float64Array;
  readonly turn: Float64Array;
  readonly room: Float64Array;
  /** Index of the finish line. */
  end = 0;

  /**
   * `wish` is the way of a typical racer, `beyond` how far the run goes on behind the finish, m; `soft` weighs the change
   * of the curvature against the curvature, as a share of the distance of the gates.
   */
  constructor(line: ArrayLike<number>, private readonly gates: readonly TurningPole[], beyond: number, wish: GateWish, private readonly soft: number) {
    const m = gates.length;
    this.at = new Float64Array(m);
    this.pole = new Float64Array(m);
    this.turn = Float64Array.from(gates, (g) => g.turn);
    this.room = new Float64Array(m);
    let way = 0;
    for (let i = 1; i < m; i++) way += Math.hypot(gates[i].inner.x - gates[i - 1].inner.x, gates[i].inner.z - gates[i - 1].inner.z);
    const spacing = m > 1 ? way / (m - 1) : 25;
    const calm = smooth(line, Math.min(1.3, Math.max(0.55, spacing / 20)), spacing, beyond);
    this.follow(calm.x, calm.z, Math.min(calm.x.length - 5, Math.round(calm.length / calm.ds)), spacing);
    for (let round = 0; round < 3; round++) {
      const w = this.way(wish, 0, 0), n = this.n, end = this.end;
      /* Equal steps again; the finish line stays on a sample. */
      const len = new Float64Array(n);
      for (let i = 1; i < n; i++) len[i] = len[i - 1] + Math.hypot(w.x[i] - w.x[i - 1], w.z[i] - w.z[i - 1]);
      const steps = Math.round(len[end] / this.ds), ds = len[end] / steps, all = Math.floor((len[n - 1] - 0.01) / ds) + 1;
      const x = new Float64Array(all), z = new Float64Array(all);
      spline(w.x, x, n);
      spline(w.z, x, n);
      for (let i = 0, j = 0; i < all; i++) {
        while (j < n - 2 && len[j + 1] < i * ds) j++;
        const f = Math.min(1, (i * ds - len[j]) / (len[j + 1] - len[j]));
        x[i] = curve(w.x, j, f, n - 1);
        z[i] = curve(w.z, j, f, n - 1);
      }
      this.follow(x, z, steps, spacing);
    }
  }

  /** Makes a line of equal steps the reference and finds the poles on it. */
  private follow(x: Float64Array, z: Float64Array, end: number, spacing: number): void {
    const { gates, at, pole, room } = this, m = gates.length;
    const n = (this.n = x.length), ds = (this.ds = Math.hypot(x[1] - x[0], z[1] - z[0]));
    this.x = x;
    this.z = z;
    this.end = end;
    const nx = (this.nx = new Float64Array(n)), nz = (this.nz = new Float64Array(n));
    this.k = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      const dx = x[b] - x[a], dz = z[b] - z[a], l = Math.hypot(dx, dz) || 1;
      nx[i] = -dz / l;
      nz[i] = dx / l;
      if (i > 0 && i < n - 1) this.k[i] = ((x[b] - 2 * x[i] + x[a]) * nx[i] + (z[b] - 2 * z[i] + z[a]) * nz[i]) / (ds * ds);
    }
    let from = 0;
    for (let g = 0; g < m; g++) {
      const p = gates[g].inner;
      let best = Infinity, i = from;
      for (let j = from, to = Math.min(n, from + Math.ceil((6 * spacing) / ds)); j < to; j++) {
        const d = (x[j] - p.x) ** 2 + (z[j] - p.z) ** 2;
        if (d < best) {
          best = d;
          i = j;
        }
      }
      from = i;
      const along = (p.x - x[i]) * nz[i] - (p.z - z[i]) * nx[i];
      at[g] = Math.min(n - 2.001, Math.max(1, i + along / ds));
      pole[g] = (p.x - x[i]) * nx[i] + (p.z - z[i]) * nz[i];
    }
    for (let g = 0; g < m; g++) room[g] = Math.min(g > 0 ? at[g] - at[g - 1] : 1e9, g < m - 1 ? at[g + 1] - at[g] : 1e9) * ds;
  }

  /** Way of one racer from a place beside the start to one behind the finish, both to the right of the course line, m. */
  way(wish: GateWish, start: number, finish: number): { x: Float64Array; z: Float64Array } {
    const { n } = this;
    const u = new Float64Array(n);
    this.solve(wish, start, finish, u);
    const x = new Float64Array(n), z = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      x[i] = this.x[i] + this.nx[i] * u[i];
      z[i] = this.z[i] + this.nz[i] * u[i];
    }
    return { x, z };
  }

  /** Offsets u of the way from the reference. */
  private solve(wish: GateWish, start: number, finish: number, u: Float64Array): void {
    const { n, ds, k, at, pole, turn, room, end, soft } = this;
    const w = W + 1;
    const h = new Float64Array(n * w);
    u.fill(0);
    const row = (i0: number, c: readonly number[], weight: number, target: number) => {
      for (let a = 0; a < c.length; a++) {
        for (let b = 0; b <= a; b++) h[(i0 + a) * w + b - a + W] += weight * c[a] * c[b];
        u[i0 + a] += weight * c[a] * target;
      }
    };
    /* All rows in units of ds, so that the weights do not depend on the raster. */
    const d2 = [1, -2, 1], d3 = [-1, 3, -3, 1];
    let g = 0;
    for (let i = 0; i < n - 3; i++) {
      while (g < at.length - 1 && i > (at[g] + at[g + 1]) / 2) g++;
      const s = (soft * Math.min(30, room[g])) / ds;
      /* Behind the finish everybody runs straight out. */
      const calm = i >= end - 2 ? 40 : 1;
      row(i, d2, calm, -k[i + 1] * ds * ds);
      row(i, d3, calm * s * s, -(k[i + 2] - k[i + 1]) * ds * ds);
    }
    row(n - 3, d2, 1, 0);
    const firm = 1e6;
    row(0, [1], firm, start);
    /* Out of the start straight at the first gate. */
    row(0, d2, 40, 0);
    row(end, [1], firm, finish);
    row(end, [-1, 1], 1e3, 0);
    for (let j = 0; j < at.length; j++) {
      const i = Math.floor(at[j]), f = at[j] - i;
      row(i, [1 - f, f], firm, pole[j] - turn[j] * wish.clear[j]);
      row(i - 1, [-(1 - f), -f, 1 - f, f], 20, 2 * ds * turn[j] * wish.early[j]);
    }
    solveBand(h, u, n);
  }
}

/** Points at equal distances near `step` on the line, averaged over about `sigma` metres to both sides; then straight on for `beyond` metres. */
function smooth(line: ArrayLike<number>, step: number, sigma: number, beyond: number): { x: Float64Array; z: Float64Array; ds: number; length: number } {
  const even = (px: ArrayLike<number>, pz: ArrayLike<number>) => {
    const m = px.length;
    let len = 0;
    for (let i = 1; i < m; i++) len += Math.hypot(px[i] - px[i - 1], pz[i] - pz[i - 1]);
    const n = Math.max(8, Math.round(len / step) + 1), ds = len / (n - 1);
    const x = new Float64Array(n), z = new Float64Array(n);
    let k = 1, done = 0, seg = Math.hypot(px[1] - px[0], pz[1] - pz[0]);
    for (let i = 0; i < n; i++) {
      while (k < m - 1 && done + seg < i * ds) {
        done += seg;
        k++;
        seg = Math.hypot(px[k] - px[k - 1], pz[k] - pz[k - 1]);
      }
      const f = seg > 0 ? Math.min(1, Math.max(0, (i * ds - done) / seg)) : 0;
      x[i] = px[k - 1] + (px[k] - px[k - 1]) * f;
      z[i] = pz[k - 1] + (pz[k] - pz[k - 1]) * f;
    }
    return { x, z, ds };
  };
  const m = line.length / 2;
  const a = new Float64Array(m), b = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    a[i] = line[2 * i];
    b[i] = line[2 * i + 1];
  }
  const p = even(a, b);
  /* Three running means are close to a Gaussian. The ends are mirrored through the end points, which stay. */
  const r = Math.max(1, Math.round(sigma / p.ds));
  const mean = (q: Float64Array) => {
    const n = q.length, out = new Float64Array(n);
    const get = (i: number) => (i < 0 ? 2 * q[0] - q[Math.min(n - 1, -i)] : i >= n ? 2 * q[n - 1] - q[Math.max(0, 2 * n - 2 - i)] : q[i]);
    let s = 0;
    for (let i = -r; i <= r; i++) s += get(i);
    for (let i = 0; i < n; i++) {
      out[i] = s / (2 * r + 1);
      s += get(i + r + 1) - get(i - r);
    }
    return out;
  };
  let { x, z } = p;
  for (let pass = 0; pass < 3; pass++) {
    x = mean(x);
    z = mean(z);
  }
  const q = even(x, z);
  const n = q.x.length, more = Math.ceil(beyond / q.ds);
  const ex = new Float64Array(n + more), ez = new Float64Array(n + more);
  ex.set(q.x);
  ez.set(q.z);
  const l = Math.hypot(ex[n - 1] - ex[n - 4], ez[n - 1] - ez[n - 4]) || 1;
  const dx = (ex[n - 1] - ex[n - 4]) / l, dz = (ez[n - 1] - ez[n - 4]) / l;
  for (let i = 0; i < more; i++) {
    ex[n + i] = ex[n - 1] + dx * q.ds * (i + 1);
    ez[n + i] = ez[n - 1] + dz * q.ds * (i + 1);
  }
  return { x: ex, z: ez, ds: q.ds, length: (n - 1) * q.ds };
}
