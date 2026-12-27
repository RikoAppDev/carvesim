/** Quaternions (x, y, z, w) and column-major 3 x 3 bases in flat arrays; index k counts quaternions, o numbers. */

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Basis at offset o of m from Y (kept) and an approximate X. */
export function basis(m: Float64Array, o: number, yx: number, yy: number, yz: number, xx: number, xy: number, xz: number): void {
  let l = 1 / (Math.sqrt(yx * yx + yy * yy + yz * yz) || 1);
  yx *= l;
  yy *= l;
  yz *= l;
  const d = xx * yx + xy * yy + xz * yz;
  xx -= d * yx;
  xy -= d * yy;
  xz -= d * yz;
  l = Math.sqrt(xx * xx + xy * xy + xz * xz);
  if (l < 1e-9) {
    /* Any direction across Y */
    const flat = Math.abs(yx) < 0.7 ? 1 : 0;
    xx = flat - yx * (flat ? yx : yz);
    xy = -yy * (flat ? yx : yz);
    xz = 1 - flat - yz * (flat ? yx : yz);
    l = Math.sqrt(xx * xx + xy * xy + xz * xz);
  }
  l = 1 / l;
  xx *= l;
  xy *= l;
  xz *= l;
  m[o] = xx;
  m[o + 1] = xy;
  m[o + 2] = xz;
  m[o + 3] = yx;
  m[o + 4] = yy;
  m[o + 5] = yz;
  m[o + 6] = xy * yz - xz * yy;
  m[o + 7] = xz * yx - xx * yz;
  m[o + 8] = xx * yy - xy * yx;
}

export function toQuat(m: ArrayLike<number>, o: number, q: Float64Array, k: number): void {
  const a = m[o], b = m[o + 4], c = m[o + 8];
  let x: number, y: number, z: number, w: number;
  if (a + b + c > 0) {
    const s = 2 * Math.sqrt(a + b + c + 1);
    w = s / 4;
    x = (m[o + 5] - m[o + 7]) / s;
    y = (m[o + 6] - m[o + 2]) / s;
    z = (m[o + 1] - m[o + 3]) / s;
  } else if (a > b && a > c) {
    const s = 2 * Math.sqrt(1 + a - b - c);
    w = (m[o + 5] - m[o + 7]) / s;
    x = s / 4;
    y = (m[o + 3] + m[o + 1]) / s;
    z = (m[o + 6] + m[o + 2]) / s;
  } else if (b > c) {
    const s = 2 * Math.sqrt(1 + b - a - c);
    w = (m[o + 6] - m[o + 2]) / s;
    x = (m[o + 3] + m[o + 1]) / s;
    y = s / 4;
    z = (m[o + 7] + m[o + 5]) / s;
  } else {
    const s = 2 * Math.sqrt(1 + c - a - b);
    w = (m[o + 1] - m[o + 3]) / s;
    x = (m[o + 6] + m[o + 2]) / s;
    y = (m[o + 7] + m[o + 5]) / s;
    z = s / 4;
  }
  k *= 4;
  const l = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
  q[k] = x * l;
  q[k + 1] = y * l;
  q[k + 2] = z * l;
  q[k + 3] = w * l;
}

export function toMatrix(q: Float64Array, k: number, m: { [i: number]: number }, o: number): void {
  k *= 4;
  const x = q[k], y = q[k + 1], z = q[k + 2], w = q[k + 3];
  m[o] = 1 - 2 * (y * y + z * z);
  m[o + 1] = 2 * (x * y + z * w);
  m[o + 2] = 2 * (x * z - y * w);
  m[o + 3] = 2 * (x * y - z * w);
  m[o + 4] = 1 - 2 * (x * x + z * z);
  m[o + 5] = 2 * (y * z + x * w);
  m[o + 6] = 2 * (x * z + y * w);
  m[o + 7] = 2 * (y * z - x * w);
  m[o + 8] = 1 - 2 * (x * x + y * y);
}

/** out = a * b, or conj(a) * b with s = -1. */
export function mul(out: Float64Array, n: number, a: Float64Array, i: number, b: Float64Array, j: number, s = 1): void {
  i *= 4;
  j *= 4;
  n *= 4;
  const ax = a[i] * s, ay = a[i + 1] * s, az = a[i + 2] * s, aw = a[i + 3];
  const bx = b[j], by = b[j + 1], bz = b[j + 2], bw = b[j + 3];
  out[n] = aw * bx + ax * bw + ay * bz - az * by;
  out[n + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[n + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[n + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

/** Bend forward `flex`, sideways `side` (to the left) and twist to the left `turn`, as a quaternion. */
export function posture(q: Float64Array, k: number, flex: number, side: number, turn: number): void {
  const cx = Math.cos(flex / 2), sx = -Math.sin(flex / 2), cz = Math.cos(side / 2), sz = Math.sin(side / 2), cy = Math.cos(turn / 2), sy = Math.sin(turn / 2);
  /* z * x */
  const ax = cz * sx, ay = sz * sx, az = sz * cx, aw = cz * cx;
  k *= 4;
  q[k] = ax * cy - az * sy;
  q[k + 1] = aw * sy + ay * cy;
  q[k + 2] = az * cy + ax * sy;
  q[k + 3] = aw * cy - ay * sy;
}

/** Turn by a about the X axis. */
export function hinge(q: Float64Array, k: number, a: number): void {
  k *= 4;
  q[k] = Math.sin(a / 2);
  q[k + 1] = q[k + 2] = 0;
  q[k + 3] = Math.cos(a / 2);
}

/** Smallest rotation that takes the Y axis onto (x, y, z). */
export function fromY(q: Float64Array, k: number, x: number, y: number, z: number): void {
  const l = 1 / Math.sqrt(x * x + y * y + z * z);
  const w = Math.max(1e-6, 1 + y * l), n = 1 / Math.sqrt(z * z * l * l + x * x * l * l + w * w);
  k *= 4;
  q[k] = z * l * n;
  q[k + 1] = 0;
  q[k + 2] = -x * l * n;
  q[k + 3] = w * n;
}

/** Moves quaternion i of a towards quaternion j of b by the share t and normalises it. */
export function approach(a: Float64Array, i: number, b: Float64Array, j: number, t: number): void {
  i *= 4;
  j *= 4;
  const s = a[i] * b[j] + a[i + 1] * b[j + 1] + a[i + 2] * b[j + 2] + a[i + 3] * b[j + 3] < 0 ? -1 : 1;
  const x = a[i] + (b[j] * s - a[i]) * t, y = a[i + 1] + (b[j + 1] * s - a[i + 1]) * t, z = a[i + 2] + (b[j + 2] * s - a[i + 2]) * t, w = a[i + 3] + (b[j + 3] * s - a[i + 3]) * t;
  const l = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
  a[i] = x * l;
  a[i + 1] = y * l;
  a[i + 2] = z * l;
  a[i + 3] = w * l;
}

const qa = new Float64Array(4), qb = new Float64Array(4);
/** Spherical blend of the bases at offset o. */
export function slerp(out: Float64Array, a: Float64Array, b: Float64Array, o: number, t: number): void {
  toQuat(a, o, qa, 0);
  toQuat(b, o, qb, 0);
  let c = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3];
  const s = c < 0 ? -1 : 1;
  c = Math.min(1, c * s);
  const w = Math.acos(c), n = Math.sin(w);
  const u = n > 1e-4 ? Math.sin((1 - t) * w) / n : 1 - t, v = (n > 1e-4 ? Math.sin(t * w) / n : t) * s;
  for (let i = 0; i < 4; i++) qa[i] = qa[i] * u + qb[i] * v;
  toMatrix(qa, 0, out, o);
}
