import { RAGDOLL_POINTS, type BodyShape, type SkierState } from '../core/types';
import { basis, clamp } from './rotation';

/*
 * Poses of the whole skier as joint points and frames: what the drawing shows at the start of a fall, a stance over the
 * skis, and the parts from which both are built. Points: 0 head, 1 neck, 2 pelvis, 3-5 left shoulder, elbow, hand, 6-8 right,
 * 9-11 left hip, knee, ankle, 12-14 right. Frames: pelvis, chest, head, left boot, right boot; right, up, back.
 */

/* Proportions of the drawn body, 1.80 m. */
export const L_THIGH = 0.457, L_SHANK = 0.445, L_UPPER = 0.264, L_FORE = 0.265;
export const HIP = [0.1096, -0.0068, 0.01], SHOULDER = [0.1992, 0.2445, -0.0732], NECK = [0, 0.3479, -0.0342];
export const SPINE_LOW = [0, 0.086, 0.0334], SPINE_HIGH = [0, 0.1339, -0.0046];
/** Head joint above the neck and the head point above that. */
const SKULL = [0, 0.0959, -0.0297];
export const CROWN = 0.1;
/** Ankle over the running surface and behind the boot centre. */
export const ANKLE_UP = 0.152, ANKLE_BACK = 0.074;
export const LEG = (L_THIGH + L_SHANK) * 0.995, FOLD = 0.34;

/**
 * Segment masses, kg: pelvis, abdomen, chest, head, upper arms, forearms with hands, thighs, shanks with boots, skis, poles.
 * De Leva 1996 for a man of 80 kg, with helmet and goggles 0.5, a glove 0.1, a boot 2.1. Skis come from their preset.
 */
export const MASS = [8.94, 13.06, 12.77, 6.05, 2.17, 2.17, 1.89, 1.89, 11.33, 11.33, 6.66, 6.66, 3.4, 3.4, 0.27, 0.27];

/** Pose of the whole skier, world frame. */
export class Shape {
  readonly p = new Float64Array(RAGDOLL_POINTS * 3);
  readonly f = new Float64Array(45);
  /** Running surface under the boot centre and the ski frame. */
  readonly k = new Float64Array(6);
  readonly kf = new Float64Array(18);
  /** Poles: unit vectors from the grip to the tip. */
  readonly d = new Float64Array(6);
}

/** World component of the offset `a` in the frame that starts at index o - k of f; `side` mirrors it. */
const part = (f: Float64Array, o: number, a: readonly number[], side: number) => f[o] * a[0] * side + f[o + 3] * a[1] + f[o + 6] * a[2];

/** Neck, head, shoulders and hips from the pelvis point and the three trunk frames. */
export function trunk(g: Shape): void {
  const { p, f } = g;
  for (let k = 0; k < 3; k++) {
    const chest = p[6 + k] + part(f, k, SPINE_LOW, 1) + (part(f, k, SPINE_HIGH, 1) + part(f, 9 + k, SPINE_HIGH, 1)) / 2;
    p[3 + k] = chest + part(f, 9 + k, NECK, 1);
    p[k] = p[3 + k] + (part(f, 9 + k, SKULL, 1) + part(f, 18 + k, SKULL, 1)) / 2 + f[21 + k] * CROWN;
    p[9 + k] = chest + part(f, 9 + k, SHOULDER, -1);
    p[18 + k] = chest + part(f, 9 + k, SHOULDER, 1);
    p[27 + k] = p[6 + k] + part(f, k, HIP, -1);
    p[36 + k] = p[6 + k] + part(f, k, HIP, 1);
  }
}

/** Ankle point of leg i from its ski; returns the offset of the point. */
export function ankle(g: Shape, i: number): number {
  const a = (11 + i * 3) * 3, f = 27 + i * 9;
  for (let k = 0; k < 3; k++) g.p[a + k] = g.k[i * 3 + k] + g.f[f + 3 + k] * ANKLE_UP + g.f[f + 6 + k] * ANKLE_BACK;
  return a;
}

/** Moves the pelvis until both legs can reach their skis. */
export function limitLegs(g: Shape): void {
  const { p } = g;
  for (let n = 0; n < 2; n++)
    for (let i = 0; i < 2; i++) {
      const h = (9 + i * 3) * 3, a = ankle(g, i);
      trunk(g);
      const dx = p[h] - p[a], dy = p[h + 1] - p[a + 1], dz = p[h + 2] - p[a + 2], d = Math.hypot(dx, dy, dz) || 1;
      const c = clamp(d, FOLD, LEG) / d - 1;
      p[6] += dx * c;
      p[7] += dy * c;
      p[8] += dz * c;
    }
}

/** Middle joint of a two-bone limb from point a to point b, bent towards h; b is pulled in when it is out of reach. */
export function bendAt(p: Float64Array, a: number, b: number, l1: number, l2: number, hx: number, hy: number, hz: number): void {
  let dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
  const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1, d = clamp(l, Math.abs(l1 - l2) + 0.08, (l1 + l2) * 0.998);
  dx /= l;
  dy /= l;
  dz /= l;
  p[b] = p[a] + dx * d;
  p[b + 1] = p[a + 1] + dy * d;
  p[b + 2] = p[a + 2] + dz * d;
  const c = (l1 * l1 + d * d - l2 * l2) / (2 * d), h = Math.sqrt(Math.max(0, l1 * l1 - c * c));
  const k = hx * dx + hy * dy + hz * dz;
  hx -= k * dx;
  hy -= k * dy;
  hz -= k * dz;
  const n = h / (Math.sqrt(hx * hx + hy * hy + hz * hz) || 1);
  p[a + 3] = p[a] + dx * c + hx * n;
  p[a + 4] = p[a + 1] + dy * c + hy * n;
  p[a + 5] = p[a + 2] + dz * c + hz * n;
}

/** Knee between hip and ankle, bent towards the tip of the boot. */
export function leg(g: Shape, i: number): void {
  const f = 27 + i * 9, a = ankle(g, i);
  bendAt(g.p, (9 + i * 3) * 3, a, L_THIGH, L_SHANK, -g.f[f + 6], -g.f[f + 7], -g.f[f + 8]);
}

/** Elbow out, down and slightly back. */
export function arm(g: Shape, i: number): void {
  const s = i ? 1 : -1, f = g.f, h = (3 + i * 3) * 3;
  bendAt(g.p, h, h + 6, L_UPPER, L_FORE, f[9] * s * 0.7 - f[12] * 0.7 + f[15] * 0.25, f[10] * s * 0.7 - f[13] * 0.7 + f[16] * 0.25,
    f[11] * s * 0.7 - f[14] * 0.7 + f[17] * 0.25);
}

/** Frame m pitched forward by a, written to offset o of f. */
export function pitched(m: Float64Array, f: Float64Array, o: number, a: number): void {
  const c = Math.cos(a), n = Math.sin(a);
  basis(f, o, m[3] * c - m[6] * n, m[4] * c - m[7] * n, m[5] * c - m[8] * n, m[0], m[1], m[2]);
}

/** Centres of mass of the 16 segments for pose g, without the poles. */
export function centres(g: Shape, x: Float64Array): void {
  const { p, f, k, kf } = g;
  let ux = f[3] + f[12], uy = f[4] + f[13], uz = f[5] + f[14], bx = f[6] + f[15], by = f[7] + f[16], bz = f[8] + f[17];
  const a = 1 / (Math.hypot(ux, uy, uz) || 1), b = 1 / (Math.hypot(bx, by, bz) || 1);
  ux *= a;
  uy *= a;
  uz *= a;
  bx *= b;
  by *= b;
  bz *= b;
  for (let c = 0; c < 3; c++) {
    const low = p[6 + c] + part(f, c, SPINE_LOW, 1), u = c === 0 ? ux : c === 1 ? uy : uz, v = c === 0 ? bx : c === 1 ? by : bz;
    x[c] = p[6 + c] + f[3 + c] * 0.015;
    x[3 + c] = low + u * (SPINE_HIGH[1] / 2) + v * (SPINE_HIGH[2] / 2 - 0.04);
    x[6 + c] = p[3 + c] - part(f, 9 + c, NECK, 1) + f[12 + c] * 0.15 - f[15 + c] * 0.055;
    x[9 + c] = p[c] - f[21 + c] * (CROWN - 0.075) - f[24 + c] * 0.01;
    for (let i = 0; i < 2; i++) {
      const s = (3 + i * 3) * 3, h = (9 + i * 3) * 3, o = 27 + i * 9, foot = p[h + 6 + c];
      x[(4 + i) * 3 + c] = p[s + c] * 0.423 + p[s + 3 + c] * 0.577;
      x[(6 + i) * 3 + c] = p[s + 3 + c] * 0.29 + p[s + 6 + c] * 0.71;
      x[(8 + i) * 3 + c] = p[h + c] * 0.59 + p[h + 3 + c] * 0.41;
      /* The bare shank and the foot in its boot weigh about the same. */
      x[(10 + i) * 3 + c] = (p[h + 3 + c] * 0.554 + foot * 0.446) * 0.52 + (foot - f[o + 3 + c] * 0.02 - f[o + 6 + c] * 0.04) * 0.48;
      x[(12 + i) * 3 + c] = k[i * 3 + c] + kf[i * 9 + 3 + c] * 0.015;
      x[(14 + i) * 3 + c] = p[s + 6 + c] + g.d[i * 3 + c] * 0.5;
    }
  }
}

const places = new Float64Array(48);
/** Centre of mass of pose g into out. */
export function centreOf(g: Shape, ski: number, out: Float64Array): void {
  centres(g, places);
  let m = 0;
  out[0] = out[1] = out[2] = 0;
  for (let i = 0; i < 16; i++) {
    const w = i === 12 || i === 13 ? ski : MASS[i];
    m += w;
    for (let c = 0; c < 3; c++) out[c] += w * places[i * 3 + c];
  }
  for (let c = 0; c < 3; c++) out[c] /= m;
}

/** The pose that is drawn; false if there is none or if it does not belong to these skis. */
export function fromSeen(g: Shape, s: SkierState, seen: BodyShape): boolean {
  if (!seen.live) return false;
  const c = s.com, p = seen.points;
  for (let i = 0; i < RAGDOLL_POINTS * 3; i += 3) {
    g.p[i] = p[i] + c.x;
    g.p[i + 1] = p[i + 1] + c.y;
    g.p[i + 2] = p[i + 2] + c.z;
  }
  g.f.set(seen.frames);
  for (let i = 0; i < 2; i++) {
    const f = 27 + i * 9, a = (11 + i * 3) * 3;
    for (let k = 0; k < 3; k++) g.k[i * 3 + k] = g.p[a + k] - g.f[f + 3 + k] * ANKLE_UP - g.f[f + 6 + k] * ANKLE_BACK;
    for (let k = 0; k < 9; k++) g.kf[i * 9 + k] = g.f[f + k];
    const o = s.skis[i].pos;
    if (s.carry === 0 && Math.hypot(g.k[i * 3] - o.x, g.k[i * 3 + 1] - o.y, g.k[i * 3 + 2] - o.z) > 0.35) return false;
  }
  if (seen.poles) g.d.set(seen.poles);
  else trailPoles(g);
  return true;
}

/** Poles as they trail in skiing: down and back. */
export function trailPoles(g: Shape): void {
  const f = g.f;
  for (let i = 0; i < 2; i++) for (let k = 0; k < 3; k++) g.d[i * 3 + k] = -f[12 + k] * 0.6 + f[15 + k] * 0.8;
}

const m = new Float64Array(9), com = new Float64Array(3);
/** Stance over the given skis with the centre of mass where the state has it. */
export function stance(g: Shape, s: SkierState, pitch: number, reach: boolean, ski: number): void {
  const { k, kf, f, p } = g;
  let ax = 0, ay = 0, az = 0, fx = 0, fy = 0, fz = 0, nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < 2; i++) {
    const a = s.skis[i], ce = Math.cos(a.edge), se = Math.sin(a.edge);
    k[i * 3] = a.pos.x;
    k[i * 3 + 1] = a.pos.y;
    k[i * 3 + 2] = a.pos.z;
    basis(kf, i * 9, a.up.x, a.up.y, a.up.z, a.right.x, a.right.y, a.right.z);
    ax += a.pos.x / 2;
    ay += a.pos.y / 2;
    az += a.pos.z / 2;
    fx += a.fwd.x;
    fy += a.fwd.y;
    fz += a.fwd.z;
    nx += a.up.x * ce - a.right.x * se;
    ny += a.up.y * ce - a.right.y * se;
    nz += a.up.z * ce - a.right.z * se;
  }
  /* The trunk stays more upright than the legs. */
  const l = 0.62 / (Math.hypot(s.com.x - ax, s.com.y - ay, s.com.z - az) || 1);
  const ux = (s.com.x - ax) * l + nx * 0.19, uy = (s.com.y - ay) * l + ny * 0.19, uz = (s.com.z - az) * l + nz * 0.19;
  basis(m, 0, ux, uy, uz, fy * uz - fz * uy, fz * ux - fx * uz, fx * uy - fy * ux);
  pitched(m, f, 0, pitch * 0.7);
  pitched(m, f, 9, pitch * 1.1 + 0.05);
  pitched(m, f, 18, pitch * 0.3);
  for (let j = 0; j < 18; j++) f[27 + j] = kf[j];
  trailPoles(g);
  p[6] = s.com.x;
  p[7] = s.com.y;
  p[8] = s.com.z;
  const a = reach ? 0.35 : 0.3, b = reach ? 0.13 : 0.1, c = reach ? -0.25 : -0.3;
  for (let n = 0; n < 15; n++) {
    trunk(g);
    for (let i = 0; i < 2; i++) {
      const sd = i ? 1 : -1, h = (3 + i * 3) * 3;
      for (let q = 0; q < 3; q++) p[h + 6 + q] = p[h + q] - m[6 + q] * a + m[q] * sd * b + m[3 + q] * c;
      arm(g, i);
      leg(g, i);
    }
    if (n === 14) return;
    centreOf(g, ski, com);
    p[6] += (s.com.x - com[0]) * 1.35;
    p[7] += (s.com.y - com[1]) * 1.35;
    p[8] += (s.com.z - com[2]) * 1.35;
    limitLegs(g);
  }
}
