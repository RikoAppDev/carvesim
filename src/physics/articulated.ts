/*
 * Tree of rigid bodies on ball joints, solved in one pass from the leaves to the root and back (Featherstone 2008,
 * "Rigid Body Dynamics Algorithms", articulated-body algorithm). An impact on one body reaches the others only through the
 * joints and with the true mass ratios; the joints cannot drift apart.
 *
 * Joint torques and contact forces are linear in the velocity at the end of the step (implicit Euler), so that stiff end
 * stops, snow and trees stay stable without small steps. Bodies without a parent are free.
 *
 * Spatial quantities of a tree are taken about the centre of mass of its root in an inertial frame that moves with it at
 * the beginning of the step, along the world axes, angular part first. Symmetric 6 x 6 matrices are stored as 21 numbers:
 * the angular block (xx, xy, xz, yy, yz, zz), the mixed block by rows, the linear block like the first one.
 */

export class Articulated {
  /** Parent of each body, smaller than its own index, or -1. */
  readonly parent: Int32Array;
  /** Bodies with 0 do not take part. */
  readonly live: Uint8Array;
  readonly mass: Float64Array;
  /** Principal moments about the body axes. */
  readonly inertia: Float64Array;
  /** Centre of mass, orientation, velocity of the centre of mass, angular velocity; world frame. */
  readonly x: Float64Array;
  readonly q: Float64Array;
  readonly v: Float64Array;
  readonly w: Float64Array;
  /** Joint to the parent, from the centre of mass of the parent and of the body, in their frames. */
  readonly la: Float64Array;
  readonly lb: Float64Array;
  /** Body axes in the world frame, by columns. */
  readonly rot: Float64Array;
  /** Joint point relative to the root, m. */
  readonly pivot: Float64Array;

  /** Torque on each joint at the present velocity, N m, and its slope: minus the derivative by the relative angular velocity. */
  readonly torque: Float64Array;
  readonly slope: Float64Array;

  /** Input of `press`: point relative to the root, damping matrix N s/m, force at the present velocity. */
  readonly at = new Float64Array(3);
  readonly damp = new Float64Array(6);
  readonly force = new Float64Array(3);
  /** Number of contacts in this step; body, point, damping matrix, force of each. */
  contacts = 0;
  readonly contactBody: Int32Array;
  readonly contact: Float64Array;

  /** Root of each body and the position of the root at the beginning of the step. */
  readonly root: Int32Array;
  readonly origin: Float64Array;
  readonly drift: Float64Array;

  private readonly I: Float64Array;
  private readonly p: Float64Array;
  private readonly a: Float64Array;
  private readonly U: Float64Array;
  private readonly D: Float64Array;
  private readonly u: Float64Array;
  private readonly c: Float64Array;
  /** Momentum of each tree at the end of the step, see `momentum`. */
  private readonly sum: Float64Array;

  constructor(readonly n: number, parent: readonly number[], readonly maxContacts: number) {
    const f = (k: number) => new Float64Array(n * k);
    this.parent = Int32Array.from(parent);
    this.live = new Uint8Array(n).fill(1);
    this.mass = f(1).fill(1);
    this.inertia = f(3).fill(1);
    this.x = f(3);
    this.q = f(4);
    this.v = f(3);
    this.w = f(3);
    this.la = f(3);
    this.lb = f(3);
    this.rot = f(9);
    this.pivot = f(3);
    this.torque = f(3);
    this.slope = f(6);
    this.root = new Int32Array(n);
    this.origin = f(3);
    this.drift = f(3);
    this.I = f(21);
    this.p = f(6);
    this.a = f(6);
    this.U = f(18);
    this.D = f(6);
    this.u = f(3);
    this.c = f(3);
    this.sum = f(9);
    this.contactBody = new Int32Array(maxContacts);
    this.contact = new Float64Array(maxContacts * 12);
  }

  /** Body axes from the orientations. */
  axes(): void {
    const { q, rot } = this;
    for (let i = 0; i < this.n; i++) {
      const k = i * 4, o = i * 9, x = q[k], y = q[k + 1], z = q[k + 2], w = q[k + 3];
      rot[o] = 1 - 2 * (y * y + z * z);
      rot[o + 1] = 2 * (x * y + z * w);
      rot[o + 2] = 2 * (x * z - y * w);
      rot[o + 3] = 2 * (x * y - z * w);
      rot[o + 4] = 1 - 2 * (x * x + z * z);
      rot[o + 5] = 2 * (y * z + x * w);
      rot[o + 6] = 2 * (x * z + y * w);
      rot[o + 7] = 2 * (y * z - x * w);
      rot[o + 8] = 1 - 2 * (x * x + y * y);
    }
  }

  /** Places of all bodies from their roots; `moving` also carries the velocities. */
  chain(moving: boolean): void {
    const { parent, live, x, v, w, la, lb, rot: r } = this;
    for (let i = 1; i < this.n; i++) {
      const p = parent[i];
      if (p < 0 || !live[i]) continue;
      const a = p * 3, b = i * 3, s = p * 9, t = i * 9;
      const ax = r[s] * la[b] + r[s + 3] * la[b + 1] + r[s + 6] * la[b + 2];
      const ay = r[s + 1] * la[b] + r[s + 4] * la[b + 1] + r[s + 7] * la[b + 2];
      const az = r[s + 2] * la[b] + r[s + 5] * la[b + 1] + r[s + 8] * la[b + 2];
      const bx = r[t] * lb[b] + r[t + 3] * lb[b + 1] + r[t + 6] * lb[b + 2];
      const by = r[t + 1] * lb[b] + r[t + 4] * lb[b + 1] + r[t + 7] * lb[b + 2];
      const bz = r[t + 2] * lb[b] + r[t + 5] * lb[b + 1] + r[t + 8] * lb[b + 2];
      x[b] = x[a] + ax - bx;
      x[b + 1] = x[a + 1] + ay - by;
      x[b + 2] = x[a + 2] + az - bz;
      if (!moving) continue;
      v[b] = v[a] + w[a + 1] * az - w[a + 2] * ay - (w[b + 1] * bz - w[b + 2] * by);
      v[b + 1] = v[a + 1] + w[a + 2] * ax - w[a] * az - (w[b + 2] * bx - w[b] * bz);
      v[b + 2] = v[a + 2] + w[a] * ay - w[a + 1] * ax - (w[b] * by - w[b + 1] * bx);
    }
  }

  /** Starts a step: inertia, gyroscopic forces and gravity of every body; no torques, no contacts. */
  begin(g: number): void {
    const { parent, live, mass, inertia, x, v, w, la, rot: r, pivot, root, origin, drift, I, p } = this;
    this.contacts = 0;
    this.torque.fill(0);
    this.slope.fill(0);
    for (let i = 0; i < this.n; i++) {
      if (!live[i]) continue;
      const k = i * 3, up = parent[i], z = (root[i] = up < 0 ? i : root[up]) * 3;
      if (up < 0) {
        origin[k] = x[k];
        origin[k + 1] = x[k + 1];
        origin[k + 2] = x[k + 2];
        drift[k] = v[k];
        drift[k + 1] = v[k + 1];
        drift[k + 2] = v[k + 2];
      } else {
        const a = up * 3, s = up * 9;
        pivot[k] = x[a] - origin[z] + r[s] * la[k] + r[s + 3] * la[k + 1] + r[s + 6] * la[k + 2];
        pivot[k + 1] = x[a + 1] - origin[z + 1] + r[s + 1] * la[k] + r[s + 4] * la[k + 1] + r[s + 7] * la[k + 2];
        pivot[k + 2] = x[a + 2] - origin[z + 2] + r[s + 2] * la[k] + r[s + 5] * la[k + 1] + r[s + 8] * la[k + 2];
      }
      const m = mass[i], o = i * 9, j = i * 21, f = i * 6;
      const rx = x[k] - origin[z], ry = x[k + 1] - origin[z + 1], rz = x[k + 2] - origin[z + 2];
      const vx = v[k] - drift[z], vy = v[k + 1] - drift[z + 1], vz = v[k + 2] - drift[z + 2];
      const ix = inertia[k], iy = inertia[k + 1], iz = inertia[k + 2];
      const a0 = r[o], a1 = r[o + 1], a2 = r[o + 2], b0 = r[o + 3], b1 = r[o + 4], b2 = r[o + 5], c0 = r[o + 6], c1 = r[o + 7], c2 = r[o + 8];
      const xx = ix * a0 * a0 + iy * b0 * b0 + iz * c0 * c0, xy = ix * a0 * a1 + iy * b0 * b1 + iz * c0 * c1;
      const xz = ix * a0 * a2 + iy * b0 * b2 + iz * c0 * c2, yy = ix * a1 * a1 + iy * b1 * b1 + iz * c1 * c1;
      const yz = ix * a1 * a2 + iy * b1 * b2 + iz * c1 * c2, zz = ix * a2 * a2 + iy * b2 * b2 + iz * c2 * c2;
      I[j] = xx + m * (ry * ry + rz * rz);
      I[j + 1] = xy - m * rx * ry;
      I[j + 2] = xz - m * rx * rz;
      I[j + 3] = yy + m * (rx * rx + rz * rz);
      I[j + 4] = yz - m * ry * rz;
      I[j + 5] = zz + m * (rx * rx + ry * ry);
      I[j + 6] = 0;
      I[j + 7] = -m * rz;
      I[j + 8] = m * ry;
      I[j + 9] = m * rz;
      I[j + 10] = 0;
      I[j + 11] = -m * rx;
      I[j + 12] = -m * ry;
      I[j + 13] = m * rx;
      I[j + 14] = 0;
      I[j + 15] = m;
      I[j + 16] = 0;
      I[j + 17] = 0;
      I[j + 18] = m;
      I[j + 19] = 0;
      I[j + 20] = m;
      /* Rate of the momentum that the motion carries along: w x L about the centre of mass, m w x v, both taken to the root. */
      const wx = w[k], wy = w[k + 1], wz = w[k + 2];
      const hx = xx * wx + xy * wy + xz * wz, hy = xy * wx + yy * wy + yz * wz, hz = xz * wx + yz * wy + zz * wz;
      const fx = m * (wy * vz - wz * vy), fy = m * (wz * vx - wx * vz) + m * g, fz = m * (wx * vy - wy * vx);
      p[f] = wy * hz - wz * hy + ry * fz - rz * fy;
      p[f + 1] = wz * hx - wx * hz + rz * fx - rx * fz;
      p[f + 2] = wx * hy - wy * hx + rx * fy - ry * fx;
      p[f + 3] = fx;
      p[f + 4] = fy;
      p[f + 5] = fz;
    }
  }

  /** Force without damping on body i at `at`; not listed as a contact. */
  push(i: number): void {
    const { p, at, force } = this, f = i * 6;
    p[f] -= at[1] * force[2] - at[2] * force[1];
    p[f + 1] -= at[2] * force[0] - at[0] * force[2];
    p[f + 2] -= at[0] * force[1] - at[1] * force[0];
    p[f + 3] -= force[0];
    p[f + 4] -= force[1];
    p[f + 5] -= force[2];
  }

  /** Contact force `force` - `damp` * (change of the velocity) on body i at `at`. Returns its number. */
  press(i: number, h: number): number {
    const { I, at, damp: s, force, contact } = this, j = i * 21;
    const x = at[0], y = at[1], z = at[2], xx = s[0], xy = s[1], xz = s[2], yy = s[3], yz = s[4], zz = s[5];
    this.push(i);
    /* G = [r]x S */
    const g0 = h * (y * xz - z * xy), g1 = h * (y * yz - z * yy), g2 = h * (y * zz - z * yz);
    const g3 = h * (z * xx - x * xz), g4 = h * (z * xy - x * yz), g5 = h * (z * xz - x * zz);
    const g6 = h * (x * xy - y * xx), g7 = h * (x * yy - y * xy), g8 = h * (x * yz - y * xz);
    I[j] += g2 * y - g1 * z;
    I[j + 1] += g0 * z - g2 * x;
    I[j + 2] += g1 * x - g0 * y;
    I[j + 3] += g3 * z - g5 * x;
    I[j + 4] += g4 * x - g3 * y;
    I[j + 5] += g7 * x - g6 * y;
    I[j + 6] += g0;
    I[j + 7] += g1;
    I[j + 8] += g2;
    I[j + 9] += g3;
    I[j + 10] += g4;
    I[j + 11] += g5;
    I[j + 12] += g6;
    I[j + 13] += g7;
    I[j + 14] += g8;
    I[j + 15] += h * xx;
    I[j + 16] += h * xy;
    I[j + 17] += h * xz;
    I[j + 18] += h * yy;
    I[j + 19] += h * yz;
    I[j + 20] += h * zz;
    const c = this.contacts++, o = c * 12;
    this.contactBody[c] = i;
    contact[o] = x;
    contact[o + 1] = y;
    contact[o + 2] = z;
    contact[o + 3] = xx;
    contact[o + 4] = xy;
    contact[o + 5] = xz;
    contact[o + 6] = yy;
    contact[o + 7] = yz;
    contact[o + 8] = zz;
    contact[o + 9] = force[0];
    contact[o + 10] = force[1];
    contact[o + 11] = force[2];
    return c;
  }

  /** Solves for the accelerations and moves everything on by h. Contact forces and joint torques then hold their final values. */
  finish(h: number): void {
    this.inward(h);
    this.outward(h);
    this.settle(h);
    this.move(h);
  }

  private inward(h: number): void {
    const { parent, live, w, v, rot: r, la, pivot, drift, root, torque: T, slope: K, I, p, U, D, u, c } = this;
    for (let i = this.n - 1; i > 0; i--) {
      const up = parent[i];
      if (up < 0 || !live[i]) continue;
      const k = i * 3, a = up * 3, z = root[i] * 3, j = i * 21, f = i * 6, o = i * 18, d = i * 6;
      const jx = pivot[k], jy = pivot[k + 1], jz = pivot[k + 2];
      const A0 = I[j], A1 = I[j + 1], A2 = I[j + 2], A3 = I[j + 3], A4 = I[j + 4], A5 = I[j + 5];
      const B0 = I[j + 6], B1 = I[j + 7], B2 = I[j + 8], B3 = I[j + 9], B4 = I[j + 10], B5 = I[j + 11], B6 = I[j + 12], B7 = I[j + 13], B8 = I[j + 14];
      const C0 = I[j + 15], C1 = I[j + 16], C2 = I[j + 17], C3 = I[j + 18], C4 = I[j + 19], C5 = I[j + 20];
      /* U = I S with S = [1, [j]x] */
      const u00 = A0 + B1 * jz - B2 * jy, u01 = A1 + B2 * jx - B0 * jz, u02 = A2 + B0 * jy - B1 * jx;
      const u10 = A1 + B4 * jz - B5 * jy, u11 = A3 + B5 * jx - B3 * jz, u12 = A4 + B3 * jy - B4 * jx;
      const u20 = A2 + B7 * jz - B8 * jy, u21 = A4 + B8 * jx - B6 * jz, u22 = A5 + B6 * jy - B7 * jx;
      const u30 = B0 + C1 * jz - C2 * jy, u31 = B3 + C2 * jx - C0 * jz, u32 = B6 + C0 * jy - C1 * jx;
      const u40 = B1 + C3 * jz - C4 * jy, u41 = B4 + C4 * jx - C1 * jz, u42 = B7 + C1 * jy - C3 * jx;
      const u50 = B2 + C4 * jz - C5 * jy, u51 = B5 + C5 * jx - C2 * jz, u52 = B8 + C2 * jy - C4 * jx;
      U[o] = u00; U[o + 1] = u01; U[o + 2] = u02; U[o + 3] = u10; U[o + 4] = u11; U[o + 5] = u12;
      U[o + 6] = u20; U[o + 7] = u21; U[o + 8] = u22; U[o + 9] = u30; U[o + 10] = u31; U[o + 11] = u32;
      U[o + 12] = u40; U[o + 13] = u41; U[o + 14] = u42; U[o + 15] = u50; U[o + 16] = u51; U[o + 17] = u52;
      /* Inertia about the joint plus what the implicit torques add */
      const m0 = u00 - (jy * u50 - jz * u40) + h * K[d], m1 = u01 - (jy * u51 - jz * u41) + h * K[d + 1], m2 = u02 - (jy * u52 - jz * u42) + h * K[d + 2];
      const m3 = u11 - (jz * u31 - jx * u51) + h * K[d + 3], m4 = u12 - (jz * u32 - jx * u52) + h * K[d + 4];
      const m5 = u22 - (jx * u42 - jy * u32) + h * K[d + 5];
      const q0 = m3 * m5 - m4 * m4, q1 = m2 * m4 - m1 * m5, q2 = m1 * m4 - m2 * m3, det = 1 / (m0 * q0 + m1 * q1 + m2 * q2);
      const d0 = q0 * det, d1 = q1 * det, d2 = q2 * det, d3 = (m0 * m5 - m2 * m2) * det, d4 = (m1 * m2 - m0 * m4) * det, d5 = (m0 * m3 - m1 * m1) * det;
      D[d] = d0; D[d + 1] = d1; D[d + 2] = d2; D[d + 3] = d3; D[d + 4] = d4; D[d + 5] = d5;
      const e00 = u00 * d0 + u01 * d1 + u02 * d2, e01 = u00 * d1 + u01 * d3 + u02 * d4, e02 = u00 * d2 + u01 * d4 + u02 * d5;
      const e10 = u10 * d0 + u11 * d1 + u12 * d2, e11 = u10 * d1 + u11 * d3 + u12 * d4, e12 = u10 * d2 + u11 * d4 + u12 * d5;
      const e20 = u20 * d0 + u21 * d1 + u22 * d2, e21 = u20 * d1 + u21 * d3 + u22 * d4, e22 = u20 * d2 + u21 * d4 + u22 * d5;
      const e30 = u30 * d0 + u31 * d1 + u32 * d2, e31 = u30 * d1 + u31 * d3 + u32 * d4, e32 = u30 * d2 + u31 * d4 + u32 * d5;
      const e40 = u40 * d0 + u41 * d1 + u42 * d2, e41 = u40 * d1 + u41 * d3 + u42 * d4, e42 = u40 * d2 + u41 * d4 + u42 * d5;
      const e50 = u50 * d0 + u51 * d1 + u52 * d2, e51 = u50 * d1 + u51 * d3 + u52 * d4, e52 = u50 * d2 + u51 * d4 + u52 * d5;
      /* What is left of the inertia when the joint gives way */
      const b0 = B0 - (e00 * u30 + e01 * u31 + e02 * u32), b1 = B1 - (e00 * u40 + e01 * u41 + e02 * u42), b2 = B2 - (e00 * u50 + e01 * u51 + e02 * u52);
      const b3 = B3 - (e10 * u30 + e11 * u31 + e12 * u32), b4 = B4 - (e10 * u40 + e11 * u41 + e12 * u42), b5 = B5 - (e10 * u50 + e11 * u51 + e12 * u52);
      const b6 = B6 - (e20 * u30 + e21 * u31 + e22 * u32), b7 = B7 - (e20 * u40 + e21 * u41 + e22 * u42), b8 = B8 - (e20 * u50 + e21 * u51 + e22 * u52);
      const c0 = C0 - (e30 * u30 + e31 * u31 + e32 * u32), c1 = C1 - (e30 * u40 + e31 * u41 + e32 * u42), c2 = C2 - (e30 * u50 + e31 * u51 + e32 * u52);
      const c3 = C3 - (e40 * u40 + e41 * u41 + e42 * u42), c4 = C4 - (e40 * u50 + e41 * u51 + e42 * u52), c5 = C5 - (e50 * u50 + e51 * u51 + e52 * u52);
      const s = up * 21;
      I[s] += A0 - (e00 * u00 + e01 * u01 + e02 * u02);
      I[s + 1] += A1 - (e00 * u10 + e01 * u11 + e02 * u12);
      I[s + 2] += A2 - (e00 * u20 + e01 * u21 + e02 * u22);
      I[s + 3] += A3 - (e10 * u10 + e11 * u11 + e12 * u12);
      I[s + 4] += A4 - (e10 * u20 + e11 * u21 + e12 * u22);
      I[s + 5] += A5 - (e20 * u20 + e21 * u21 + e22 * u22);
      I[s + 6] += b0; I[s + 7] += b1; I[s + 8] += b2; I[s + 9] += b3; I[s + 10] += b4; I[s + 11] += b5; I[s + 12] += b6; I[s + 13] += b7; I[s + 14] += b8;
      I[s + 15] += c0; I[s + 16] += c1; I[s + 17] += c2; I[s + 18] += c3; I[s + 19] += c4; I[s + 20] += c5;
      /* The joint point moves on: velocity of the pivot x relative angular velocity */
      const t = up * 9;
      const lx = r[t] * la[k] + r[t + 3] * la[k + 1] + r[t + 6] * la[k + 2], ly = r[t + 1] * la[k] + r[t + 4] * la[k + 1] + r[t + 7] * la[k + 2];
      const lz = r[t + 2] * la[k] + r[t + 5] * la[k + 1] + r[t + 8] * la[k + 2];
      const vx = v[a] - drift[z] + w[a + 1] * lz - w[a + 2] * ly, vy = v[a + 1] - drift[z + 1] + w[a + 2] * lx - w[a] * lz, vz = v[a + 2] - drift[z + 2] + w[a] * ly - w[a + 1] * lx;
      const wx = w[k] - w[a], wy = w[k + 1] - w[a + 1], wz = w[k + 2] - w[a + 2];
      const cx = vy * wz - vz * wy, cy = vz * wx - vx * wz, cz = vx * wy - vy * wx;
      c[k] = cx;
      c[k + 1] = cy;
      c[k + 2] = cz;
      const px = p[f + 3], py = p[f + 4], pz = p[f + 5];
      const g0 = T[k] - p[f] + jy * pz - jz * py, g1 = T[k + 1] - p[f + 1] + jz * px - jx * pz, g2 = T[k + 2] - p[f + 2] + jx * py - jy * px;
      u[k] = g0;
      u[k + 1] = g1;
      u[k + 2] = g2;
      const y = up * 6;
      p[y] += p[f] + b0 * cx + b1 * cy + b2 * cz + e00 * g0 + e01 * g1 + e02 * g2;
      p[y + 1] += p[f + 1] + b3 * cx + b4 * cy + b5 * cz + e10 * g0 + e11 * g1 + e12 * g2;
      p[y + 2] += p[f + 2] + b6 * cx + b7 * cy + b8 * cz + e20 * g0 + e21 * g1 + e22 * g2;
      p[y + 3] += px + c0 * cx + c1 * cy + c2 * cz + e30 * g0 + e31 * g1 + e32 * g2;
      p[y + 4] += py + c1 * cx + c3 * cy + c4 * cz + e40 * g0 + e41 * g1 + e42 * g2;
      p[y + 5] += pz + c2 * cx + c4 * cy + c5 * cz + e50 * g0 + e51 * g1 + e52 * g2;
    }
  }

  private outward(h: number): void {
    const { parent, live, I, p, a, U, D, u, c, pivot, torque: T, slope: K } = this;
    for (let i = 0; i < this.n; i++) {
      if (!live[i]) continue;
      const f = i * 6, up = parent[i];
      if (up < 0) {
        /* Free body: two 3 x 3 systems */
        const j = i * 21;
        const m0 = I[j + 15], m1 = I[j + 16], m2 = I[j + 17], m3 = I[j + 18], m4 = I[j + 19], m5 = I[j + 20];
        const q0 = m3 * m5 - m4 * m4, q1 = m2 * m4 - m1 * m5, q2 = m1 * m4 - m2 * m3, det = 1 / (m0 * q0 + m1 * q1 + m2 * q2);
        const d0 = q0 * det, d1 = q1 * det, d2 = q2 * det, d3 = (m0 * m5 - m2 * m2) * det, d4 = (m1 * m2 - m0 * m4) * det, d5 = (m0 * m3 - m1 * m1) * det;
        const B0 = I[j + 6], B1 = I[j + 7], B2 = I[j + 8], B3 = I[j + 9], B4 = I[j + 10], B5 = I[j + 11], B6 = I[j + 12], B7 = I[j + 13], B8 = I[j + 14];
        const e0 = B0 * d0 + B1 * d1 + B2 * d2, e1 = B0 * d1 + B1 * d3 + B2 * d4, e2 = B0 * d2 + B1 * d4 + B2 * d5;
        const e3 = B3 * d0 + B4 * d1 + B5 * d2, e4 = B3 * d1 + B4 * d3 + B5 * d4, e5 = B3 * d2 + B4 * d4 + B5 * d5;
        const e6 = B6 * d0 + B7 * d1 + B8 * d2, e7 = B6 * d1 + B7 * d3 + B8 * d4, e8 = B6 * d2 + B7 * d4 + B8 * d5;
        const n0 = I[j] - (e0 * B0 + e1 * B1 + e2 * B2), n1 = I[j + 1] - (e0 * B3 + e1 * B4 + e2 * B5), n2 = I[j + 2] - (e0 * B6 + e1 * B7 + e2 * B8);
        const n3 = I[j + 3] - (e3 * B3 + e4 * B4 + e5 * B5), n4 = I[j + 4] - (e3 * B6 + e4 * B7 + e5 * B8), n5 = I[j + 5] - (e6 * B6 + e7 * B7 + e8 * B8);
        const px = p[f + 3], py = p[f + 4], pz = p[f + 5];
        const r0 = e0 * px + e1 * py + e2 * pz - p[f], r1 = e3 * px + e4 * py + e5 * pz - p[f + 1], r2 = e6 * px + e7 * py + e8 * pz - p[f + 2];
        const s0 = n3 * n5 - n4 * n4, s1 = n2 * n4 - n1 * n5, s2 = n1 * n4 - n2 * n3, t = 1 / (n0 * s0 + n1 * s1 + n2 * s2);
        const ax = (s0 * r0 + s1 * r1 + s2 * r2) * t, ay = (s1 * r0 + (n0 * n5 - n2 * n2) * r1 + (n1 * n2 - n0 * n4) * r2) * t;
        const az = (s2 * r0 + (n1 * n2 - n0 * n4) * r1 + (n0 * n3 - n1 * n1) * r2) * t;
        const l0 = -px - (B0 * ax + B3 * ay + B6 * az), l1 = -py - (B1 * ax + B4 * ay + B7 * az), l2 = -pz - (B2 * ax + B5 * ay + B8 * az);
        a[f] = ax;
        a[f + 1] = ay;
        a[f + 2] = az;
        a[f + 3] = d0 * l0 + d1 * l1 + d2 * l2;
        a[f + 4] = d1 * l0 + d3 * l1 + d4 * l2;
        a[f + 5] = d2 * l0 + d4 * l1 + d5 * l2;
        continue;
      }
      const g = up * 6, k = i * 3, o = i * 18, d = i * 6;
      const a0 = a[g], a1 = a[g + 1], a2 = a[g + 2], a3 = a[g + 3] + c[k], a4 = a[g + 4] + c[k + 1], a5 = a[g + 5] + c[k + 2];
      const b0 = u[k] - (U[o] * a0 + U[o + 3] * a1 + U[o + 6] * a2 + U[o + 9] * a3 + U[o + 12] * a4 + U[o + 15] * a5);
      const b1 = u[k + 1] - (U[o + 1] * a0 + U[o + 4] * a1 + U[o + 7] * a2 + U[o + 10] * a3 + U[o + 13] * a4 + U[o + 16] * a5);
      const b2 = u[k + 2] - (U[o + 2] * a0 + U[o + 5] * a1 + U[o + 8] * a2 + U[o + 11] * a3 + U[o + 14] * a4 + U[o + 17] * a5);
      const x = D[d] * b0 + D[d + 1] * b1 + D[d + 2] * b2, y = D[d + 1] * b0 + D[d + 3] * b1 + D[d + 4] * b2, z = D[d + 2] * b0 + D[d + 4] * b1 + D[d + 5] * b2;
      const jx = pivot[k], jy = pivot[k + 1], jz = pivot[k + 2];
      a[f] = a0 + x;
      a[f + 1] = a1 + y;
      a[f + 2] = a2 + z;
      a[f + 3] = a3 + jy * z - jz * y;
      a[f + 4] = a4 + jz * x - jx * z;
      a[f + 5] = a5 + jx * y - jy * x;
      /* Torque that really acted */
      T[k] -= h * (K[d] * x + K[d + 1] * y + K[d + 2] * z);
      T[k + 1] -= h * (K[d + 1] * x + K[d + 3] * y + K[d + 4] * z);
      T[k + 2] -= h * (K[d + 2] * x + K[d + 4] * y + K[d + 5] * z);
    }
  }

  /** Contact forces at the end of the step. */
  private settle(h: number): void {
    const { contact: q, contactBody, a } = this;
    for (let c = 0; c < this.contacts; c++) {
      const f = contactBody[c] * 6, o = c * 12, x = q[o], y = q[o + 1], z = q[o + 2];
      const dx = h * (a[f + 3] + a[f + 1] * z - a[f + 2] * y), dy = h * (a[f + 4] + a[f + 2] * x - a[f] * z), dz = h * (a[f + 5] + a[f] * y - a[f + 1] * x);
      q[o + 9] -= q[o + 3] * dx + q[o + 4] * dy + q[o + 5] * dz;
      q[o + 10] -= q[o + 4] * dx + q[o + 6] * dy + q[o + 7] * dz;
      q[o + 11] -= q[o + 5] * dx + q[o + 7] * dy + q[o + 8] * dz;
    }
  }

  /** New velocities and places. The limbs turn on within the step, which would let the momentum of a tree creep; it is put back. */
  private move(h: number): void {
    const { parent, live, x, q, v, w, a, sum, drift, root } = this;
    for (let r = 0; r < this.n; r++) {
      if (parent[r] >= 0 || !live[r]) continue;
      const k = r * 3, f = r * 6;
      this.span[0] = h;
      sum.fill(0, r * 9, r * 9 + 9);
      for (let i = r; i < this.n; i++) if (live[i] && root[i] === r) this.momentum(i, r);
      v[k] = drift[k] + h * a[f + 3];
      v[k + 1] = drift[k + 1] + h * a[f + 4];
      v[k + 2] = drift[k + 2] + h * a[f + 5];
      x[k] += h * v[k];
      x[k + 1] += h * v[k + 1];
      x[k + 2] += h * v[k + 2];
    }
    for (let i = 0; i < this.n; i++) {
      if (!live[i]) continue;
      const k = i * 3, f = i * 6;
      w[k] += h * a[f];
      w[k + 1] += h * a[f + 1];
      w[k + 2] += h * a[f + 2];
      const o = i * 4, dx = 0.5 * h * w[k], dy = 0.5 * h * w[k + 1], dz = 0.5 * h * w[k + 2], X = q[o], Y = q[o + 1], Z = q[o + 2], W = q[o + 3];
      const A = X + dx * W + dy * Z - dz * Y, B = Y + dy * W + dz * X - dx * Z, C = Z + dz * W + dx * Y - dy * X, E = W - dx * X - dy * Y - dz * Z;
      const l = 1 / Math.sqrt(A * A + B * B + C * C + E * E);
      q[o] = A * l;
      q[o + 1] = B * l;
      q[o + 2] = C * l;
      q[o + 3] = E * l;
    }
    this.axes();
    this.chain(true);
    for (let r = 0; r < this.n; r++) {
      if (parent[r] < 0 && live[r]) this.restore(r, h);
    }
  }

  /** Adds the momentum of body i after the accelerations at the old place to `sum`: angular 0-2 about the root, linear 3-5, mass times place 6-8. */
  private momentum(i: number, r: number): void {
    const { mass, inertia, x, v, w, a, sum, origin, drift, rot: R } = this, g = r * 9, h = this.span[0];
    const k = i * 3, f = i * 6, z = r * 3, o = i * 9, m = mass[i];
    const rx = x[k] - origin[z], ry = x[k + 1] - origin[z + 1], rz = x[k + 2] - origin[z + 2];
    const vx = v[k] - drift[z], vy = v[k + 1] - drift[z + 1], vz = v[k + 2] - drift[z + 2], wx = w[k], wy = w[k + 1], wz = w[k + 2];
    /* Derivative of the momentum: I a + v x* I v */
    const ax = a[f], ay = a[f + 1], az = a[f + 2];
    const lx = a[f + 3] + ay * rz - az * ry + wy * vz - wz * vy, ly = a[f + 4] + az * rx - ax * rz + wz * vx - wx * vz, lz = a[f + 5] + ax * ry - ay * rx + wx * vy - wy * vx;
    const px = m * (vx + h * lx), py = m * (vy + h * ly), pz = m * (vz + h * lz);
    /* R diag(I) R^T times w and times a; written out, because a function would leave a heap number for each result */
    const I = inertia[k], J = inertia[k + 1], K = inertia[k + 2];
    const xx = R[o], xy = R[o + 1], xz = R[o + 2], yx = R[o + 3], yy = R[o + 4], yz = R[o + 5], zx = R[o + 6], zy = R[o + 7], zz = R[o + 8];
    const w0 = xx * wx + xy * wy + xz * wz, w1 = yx * wx + yy * wy + yz * wz, w2 = zx * wx + zy * wy + zz * wz;
    const a0 = xx * ax + xy * ay + xz * az, a1 = yx * ax + yy * ay + yz * az, a2 = zx * ax + zy * ay + zz * az;
    const s0 = xx * I * w0 + yx * J * w1 + zx * K * w2, s1 = xy * I * w0 + yy * J * w1 + zy * K * w2, s2 = xz * I * w0 + yz * J * w1 + zz * K * w2;
    const t0 = xx * I * a0 + yx * J * a1 + zx * K * a2, t1 = xy * I * a0 + yy * J * a1 + zy * K * a2, t2 = xz * I * a0 + yz * J * a1 + zz * K * a2;
    sum[g] += s0 + h * (t0 + wy * s2 - wz * s1) + ry * pz - rz * py;
    sum[g + 1] += s1 + h * (t1 + wz * s0 - wx * s2) + rz * px - rx * pz;
    sum[g + 2] += s2 + h * (t2 + wx * s1 - wy * s0) + rx * py - ry * px;
    sum[g + 3] += px;
    sum[g + 4] += py;
    sum[g + 5] += pz;
    sum[g + 6] += m * rx;
    sum[g + 7] += m * ry;
    sum[g + 8] += m * rz;
  }

  /** Length of the step for `momentum`, s. */
  private readonly span = new Float64Array(1);

  /** One rigid motion on top that brings the momentum of tree r to `sum`. */
  private restore(r: number, h: number): void {
    const { live, root, mass, inertia, x, v, w, rot: R, sum, origin, drift } = this, z = r * 3, g = r * 9;
    const ox = origin[z] + drift[z] * h, oy = origin[z + 1] + drift[z + 1] * h, oz = origin[z + 2] + drift[z + 2] * h;
    let M = 0, X = 0, Y = 0, Z = 0, px = 0, py = 0, pz = 0;
    for (let i = r; i < this.n; i++) {
      if (!live[i] || root[i] !== r) continue;
      const k = i * 3, m = mass[i];
      M += m;
      X += m * (x[k] - ox);
      Y += m * (x[k + 1] - oy);
      Z += m * (x[k + 2] - oz);
      px += m * (v[k] - drift[z]);
      py += m * (v[k + 1] - drift[z + 1]);
      pz += m * (v[k + 2] - drift[z + 2]);
    }
    X /= M;
    Y /= M;
    Z /= M;
    /* The centre of mass goes exactly where its velocity takes it. */
    const cx = sum[g + 6] / M, cy = sum[g + 7] / M, cz = sum[g + 8] / M;
    const mx = cx + (sum[g + 3] * h) / M - X, my = cy + (sum[g + 4] * h) / M - Y, mz = cz + (sum[g + 5] * h) / M - Z;
    const ux = (sum[g + 3] - px) / M, uy = (sum[g + 4] - py) / M, uz = (sum[g + 5] - pz) / M;
    let lx = sum[g] - (cy * sum[g + 5] - cz * sum[g + 4]), ly = sum[g + 1] - (cz * sum[g + 3] - cx * sum[g + 5]), lz = sum[g + 2] - (cx * sum[g + 4] - cy * sum[g + 3]);
    let a0 = 0, a1 = 0, a2 = 0, a3 = 0, a4 = 0, a5 = 0;
    for (let i = r; i < this.n; i++) {
      if (!live[i] || root[i] !== r) continue;
      const k = i * 3, o = i * 9, m = mass[i];
      const rx = x[k] - ox - X, ry = x[k + 1] - oy - Y, rz = x[k + 2] - oz - Z;
      const vx = v[k] - drift[z], vy = v[k + 1] - drift[z + 1], vz = v[k + 2] - drift[z + 2], wx = w[k], wy = w[k + 1], wz = w[k + 2];
      const i0 = inertia[k], i1 = inertia[k + 1], i2 = inertia[k + 2];
      const r0 = R[o], r1 = R[o + 1], r2 = R[o + 2], s0 = R[o + 3], s1 = R[o + 4], s2 = R[o + 5], t0 = R[o + 6], t1 = R[o + 7], t2 = R[o + 8];
      const xx = i0 * r0 * r0 + i1 * s0 * s0 + i2 * t0 * t0, xy = i0 * r0 * r1 + i1 * s0 * s1 + i2 * t0 * t1, xz = i0 * r0 * r2 + i1 * s0 * s2 + i2 * t0 * t2;
      const yy = i0 * r1 * r1 + i1 * s1 * s1 + i2 * t1 * t1, yz = i0 * r1 * r2 + i1 * s1 * s2 + i2 * t1 * t2, zz = i0 * r2 * r2 + i1 * s2 * s2 + i2 * t2 * t2;
      a0 += xx + m * (ry * ry + rz * rz);
      a1 += xy - m * rx * ry;
      a2 += xz - m * rx * rz;
      a3 += yy + m * (rx * rx + rz * rz);
      a4 += yz - m * ry * rz;
      a5 += zz + m * (rx * rx + ry * ry);
      lx -= xx * wx + xy * wy + xz * wz + m * (ry * vz - rz * vy);
      ly -= xy * wx + yy * wy + yz * wz + m * (rz * vx - rx * vz);
      lz -= xz * wx + yz * wy + zz * wz + m * (rx * vy - ry * vx);
    }
    const q0 = a3 * a5 - a4 * a4, q1 = a2 * a4 - a1 * a5, q2 = a1 * a4 - a2 * a3, det = 1 / (a0 * q0 + a1 * q1 + a2 * q2);
    const wx = (q0 * lx + q1 * ly + q2 * lz) * det, wy = (q1 * lx + (a0 * a5 - a2 * a2) * ly + (a1 * a2 - a0 * a4) * lz) * det;
    const wz = (q2 * lx + (a1 * a2 - a0 * a4) * ly + (a0 * a3 - a1 * a1) * lz) * det;
    for (let i = r; i < this.n; i++) {
      if (!live[i] || root[i] !== r) continue;
      const k = i * 3, rx = x[k] - ox - X, ry = x[k + 1] - oy - Y, rz = x[k + 2] - oz - Z;
      v[k] += ux + wy * rz - wz * ry;
      v[k + 1] += uy + wz * rx - wx * rz;
      v[k + 2] += uz + wx * ry - wy * rx;
      w[k] += wx;
      w[k + 1] += wy;
      w[k + 2] += wz;
      x[k] += mx;
      x[k + 1] += my;
      x[k + 2] += mz;
    }
  }

  /** Kinetic energy of body i, J. */
  kinetic(i: number): number {
    const { mass, inertia, v, w, rot: r } = this, k = i * 3, o = i * 9;
    const a = r[o] * w[k] + r[o + 1] * w[k + 1] + r[o + 2] * w[k + 2], b = r[o + 3] * w[k] + r[o + 4] * w[k + 1] + r[o + 5] * w[k + 2];
    const c = r[o + 6] * w[k] + r[o + 7] * w[k + 1] + r[o + 8] * w[k + 2];
    return 0.5 * (mass[i] * (v[k] * v[k] + v[k + 1] * v[k + 1] + v[k + 2] * v[k + 2]) + inertia[k] * a * a + inertia[k + 1] * b * b + inertia[k + 2] * c * c);
  }
}
