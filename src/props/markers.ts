import { BufferAttribute, type Matrix4, type Mesh } from 'three';
import type { Pool } from './kit/pool';
import { DISC_FLOATS, writeDisc } from './kit/signs';

/** Height of the pole over the snow and depth of its foot, m. */
export const MARKER_TOP = 2.2;
const FOOT = 0.6;
const LENGTH = MARKER_TOP + FOOT;
/** Disc with the number: height, distance from the axis, half of its side, m. */
export const DISC = { y: 1.55, d: 0.038, half: 0.19 } as const;
/** Poles that can move at the same time. */
const MOVING = 24;
/** From this speed the pole leaves its hole, m/s. */
const PULL_OUT = 6.5;
/** Resistance of the snow round the foot, as a deceleration of the top, m/s2. */
const PLASTIC = 42;
/** Speed at which the foot comes out of its hole, m/s, and how much the snow holds it back until then, 1/s. */
const DRAW = 2.4;
const HELD = 14;
const G = 9.81;
const H = 1 / 240;

interface Rod {
  /** Marker, or -1. */
  i: number;
  free: boolean;
  /** Foot and top, with their velocities. */
  p: Float64Array;
  v: Float64Array;
  /** How deep the foot is still in its hole, m. */
  sunk: number;
  still: number;
  age: number;
}

/**
 * Piste markers that give way: a light pole tilts, is knocked over or pulled out and flies off. It stays as it
 * lies until the next run. The poles stay instances of one pool, their numbers part of the sheet of signs.
 */
export class Markers {
  count = 0;
  /** Foot at the snow: x, y, z of every marker. */
  at: Float32Array = new Float32Array(0);
  /** 1 while a marker stands in its place. */
  up: Uint8Array = new Uint8Array(0);
  private readonly src: number[] = [];
  private readonly slot: number[] = [];
  private readonly disc: number[] = [];
  private readonly rods: Rod[] = Array.from({ length: MOVING }, () => ({ i: -1, free: false, p: new Float64Array(6), v: new Float64Array(6), sunk: 0, still: 0, age: 0 }));
  /** Matrix of every marker that was touched, as it was set up. */
  private readonly before = new Map<number, Float32Array>();
  private pool!: Pool;
  private signs: Mesh | null = null;
  /** x, z, radius of every pole, for whoever looks for a free way. */
  circles(): Float32Array {
    const out = new Float32Array(this.count * 3);
    for (let i = 0; i < out.length; i += 3) out.set([this.at[i], this.at[i + 2], 0.05], i);
    return out;
  }

  private readonly m = new Float32Array(16);
  private readonly px = new Float64Array(6);

  /** `disc` is the first vertex of the number in the sheet of signs, -1 without one. */
  add(m: Matrix4, slot: number, disc: number): void {
    this.src.push(m.elements[12], m.elements[13], m.elements[14]);
    this.slot.push(slot);
    this.disc.push(disc);
    this.count++;
  }

  finish(pool: Pool, signs: Mesh): void {
    this.pool = pool;
    this.signs = signs;
    this.at = new Float32Array(this.src);
    this.up = new Uint8Array(this.count).fill(1);
    this.src.length = 0;
  }

  /** A body with velocity (vx, vz) hits marker `i` at `height` over the snow; `side` is the offset to its right, -1..1. */
  hit(i: number, vx: number, vz: number, height: number, side: number): void {
    const e = this.pool.matrices;
    const o = this.pool.matrixOffset(this.slot[i]);
    let r = this.rods.find((q) => q.i === i);
    if (!r) {
      r = this.rods.find((q) => q.i < 0) ?? this.rods.reduce((a, b) => (b.age > a.age ? b : a));
      if (!this.before.has(i)) this.before.set(i, e.slice(o, o + 16));
      r.i = i;
      r.free = this.up[i] === 0;
      r.sunk = 0;
      r.v.fill(0);
      for (let k = 0; k < 3; k++) {
        r.p[k] = e[o + 12 + k] - e[o + 4 + k] * FOOT;
        r.p[3 + k] = e[o + 12 + k] + e[o + 4 + k] * MARKER_TOP;
      }
    }
    const v = Math.hypot(vx, vz) || 1;
    const dx = vx / v;
    const dz = vz / v;
    // Struck off the middle of the body it is pushed aside.
    const ax = dx - dz * side * 0.55;
    const az = dz + dx * side * 0.55;
    const l = 1 / Math.hypot(ax, az);
    r.still = r.age = 0;
    this.up[i] = 0;
    if (v < PULL_OUT && !r.free) {
      const top = Math.min(13, (v * MARKER_TOP) / Math.max(0.5, height));
      r.v[3] = ax * l * top;
      r.v[5] = az * l * top;
      return;
    }
    // The hole holds the foot back for a moment, so that the pole starts to turn; the hit is close to its middle.
    if (!r.free) r.sunk = Math.max(0, FOOT * e[o + 5]);
    r.free = true;
    const foot = v * (0.28 + 0.1 * Math.abs(side));
    const top = v * 1.06;
    r.v[0] += ax * l * foot;
    r.v[2] += az * l * foot;
    r.v[3] += ax * l * top;
    r.v[5] += az * l * top;
    r.v[1] += 0.05 * v;
    r.v[4] += 0.05 * v;
  }

  update(dt: number, height: (x: number, z: number) => number): void {
    for (const r of this.rods) {
      if (r.i < 0) continue;
      r.age += dt;
      for (let left = Math.min(dt, 0.1); left > 1e-5; left -= H) this.step(r, Math.min(H, left), height);
      this.pose(r);
      const v = Math.abs(r.v[0]) + Math.abs(r.v[1]) + Math.abs(r.v[2]) + Math.abs(r.v[3]) + Math.abs(r.v[4]) + Math.abs(r.v[5]);
      r.still = v < 0.25 ? r.still + dt : 0;
      if (r.still > 0.3 || r.age > 12) r.i = -1;
    }
  }

  private step(r: Rod, h: number, height: (x: number, z: number) => number): void {
    const { p, v } = r;
    const ox = this.at[r.i * 3];
    const oy = this.at[r.i * 3 + 1];
    const oz = this.at[r.i * 3 + 2];
    if (!r.free) {
      // The foot turns in its hole: the snow gives way plastically and holds the pole where it stops.
      const s = Math.hypot(v[3], v[4], v[5]);
      const brake = Math.min(1, (PLASTIC * h) / (s || 1));
      for (let k = 3; k < 6; k++) {
        v[k] -= v[k] * brake;
        p[k] += v[k] * h;
      }
      const ux = p[3] - ox;
      const uy = p[4] - oy;
      const uz = p[5] - oz;
      const l = MARKER_TOP / (Math.hypot(ux, uy, uz) || 1);
      const f = FOOT / MARKER_TOP;
      const nx = ox + ux * l;
      const ny = Math.max(oy + uy * l, height(ox + ux * l, oz + uz * l) + 0.02);
      const nz = oz + uz * l;
      v[3] += (nx - p[3]) / h;
      v[4] += (ny - p[4]) / h;
      v[5] += (nz - p[5]) / h;
      p[3] = nx;
      p[4] = ny;
      p[5] = nz;
      p[0] = ox - (nx - ox) * f;
      p[1] = oy - (ny - oy) * f;
      p[2] = oz - (nz - oz) * f;
      return;
    }
    const px = this.px;
    px.set(p);
    if (r.sunk > 0) {
      r.sunk = Math.max(0, r.sunk - DRAW * h);
      v[0] -= v[0] * HELD * h;
      v[2] -= v[2] * HELD * h;
    }
    for (let k = 0; k < 6; k += 3) {
      v[k + 1] -= G * h;
      const air = 1 - Math.min(0.5, 0.05 * Math.hypot(v[k], v[k + 1], v[k + 2]) * h);
      for (let j = 0; j < 3; j++) p[k + j] += (v[k + j] *= air) * h;
    }
    for (let n = 0; n < 3; n++) {
      const dx = p[3] - p[0];
      const dy = p[4] - p[1];
      const dz = p[5] - p[2];
      const l = Math.hypot(dx, dy, dz) || 1;
      const c = (0.5 * (l - LENGTH)) / l;
      p[0] += dx * c;
      p[1] += dy * c;
      p[2] += dz * c;
      p[3] -= dx * c;
      p[4] -= dy * c;
      p[5] -= dz * c;
      p[1] = Math.max(p[1], height(p[0], p[2]) + 0.025 - r.sunk);
      p[4] = Math.max(p[4], height(p[3], p[5]) + 0.025);
    }
    for (let k = 0; k < 6; k++) v[k] = (p[k] - px[k]) / h;
    if (r.sunk > 0) v[1] = Math.min(v[1], DRAW);
    for (let k = 0; k < 6; k += 3) {
      if (p[k + 1] > height(p[k], p[k + 2]) + 0.03) continue;
      // Fibreglass on snow.
      const s = Math.hypot(v[k], v[k + 2]) || 1;
      const brake = Math.min(1, (0.5 * G * h) / s + 2.2 * h);
      v[k] -= v[k] * brake;
      v[k + 2] -= v[k + 2] * brake;
      if (v[k + 1] > 0) v[k + 1] *= 0.3;
    }
  }

  /** Turns the marker from its first direction into the present one, without a twist. */
  private pose(r: Rod): void {
    const { p } = r;
    const b = this.before.get(r.i)!;
    let ux = p[3] - p[0];
    let uy = p[4] - p[1];
    let uz = p[5] - p[2];
    const l = 1 / (Math.hypot(ux, uy, uz) || 1);
    ux *= l;
    uy *= l;
    uz *= l;
    const c = Math.max(-0.999, b[4] * ux + b[5] * uy + b[6] * uz);
    const wx = b[5] * uz - b[6] * uy;
    const wy = b[6] * ux - b[4] * uz;
    const wz = b[4] * uy - b[5] * ux;
    const k = 1 / (1 + c);
    const m = this.m;
    for (const o of [0, 4, 8]) {
      const x = b[o];
      const y = b[o + 1];
      const z = b[o + 2];
      const d = (wx * x + wy * y + wz * z) * k;
      m[o] = c * x + wy * z - wz * y + wx * d;
      m[o + 1] = c * y + wz * x - wx * z + wy * d;
      m[o + 2] = c * z + wx * y - wy * x + wz * d;
      m[o + 3] = 0;
    }
    m[12] = p[0] + ux * FOOT;
    m[13] = p[1] + uy * FOOT;
    m[14] = p[2] + uz * FOOT;
    m[15] = 1;
    this.write(r.i, m);
  }

  private write(i: number, m: Float32Array): void {
    this.pool.matrices.set(m, this.pool.matrixOffset(this.slot[i]));
    this.pool.moved(this.slot[i]);
    const first = this.disc[i];
    if (first < 0 || !this.signs) return;
    const g = this.signs.geometry;
    const pos = g.getAttribute('position') as BufferAttribute;
    const nor = g.getAttribute('normal') as BufferAttribute;
    writeDisc(m, DISC.y, DISC.d, DISC.half, pos.array, nor.array, first * 3);
    for (const a of [pos, nor]) {
      a.addUpdateRange(first * 3, DISC_FLOATS);
      a.needsUpdate = true;
    }
  }

  /** Every marker back in its place. */
  reset(): void {
    for (const r of this.rods) r.i = -1;
    for (const [i, m] of this.before) this.write(i, m);
    this.before.clear();
    this.up.fill(1);
  }
}
