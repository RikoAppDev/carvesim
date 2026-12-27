import type { SkierState, SurfaceSample, TerrainSampler } from '../core/types';
import { ankle, ANKLE_BACK, ANKLE_UP, bendAt, centreOf, L_FORE, L_SHANK, L_THIGH, L_UPPER, leg, LEG, limitLegs, Shape, stance, trunk } from './fallpose';
import { basis, clamp, slerp, smooth } from './rotation';

/*
 * Getting up as skiers learn it: roll onto the uphill hip, bring the skis below the body across the slope, prop on the
 * uphill hand, move the seat over the boots, push up. Boots, seat and the propping hand keep their places on the snow while
 * they carry weight.
 */

const DEG = Math.PI / 180;
/** Distance from which a lost ski comes back to its skier, m; far enough to lie behind the follow camera. */
const GLIDE = 6;

/** Bump that is 0 at both ends and 1 in the middle. */
const arc = (t: number) => (t <= 0 || t >= 1 ? 0 : 4 * t * (1 - t));

export class GetUp {
  active = false;
  /** Duration, s. */
  time = 2.2;
  private t = 0;
  private readonly from = new Shape();
  private readonly sit = new Shape();
  private readonly crouch = new Shape();
  private readonly to = new Shape();
  /** Direction of a ski before its last turn, lying flat. */
  private readonly flat = new Float64Array(18);
  private readonly on = [true, true];
  /** Share of the time after which a ski from far away has arrived, 0 for a ski that lies near. */
  private readonly arrive = [0, 0];
  private readonly swing = [0, 0];
  private readonly ends = [0.8, 0.7];
  private readonly n = new Float64Array(3);
  private readonly f = new Float64Array(3);
  private readonly r = new Float64Array(3);
  private readonly prop = new Float64Array(3);
  private readonly offset = new Float64Array(3);
  private readonly com = new Float64Array(3);
  /** Which arm props: 0 left, 1 right. */
  private low = 1;
  private mass = 3.4;
  private readonly surf: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };
  private readonly rim: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };

  /** Plans the way from the lying pose to the stance of `s`, which already stands where the skier will ski on. */
  plan(lying: Shape, s: SkierState, terrain: TerrainSampler, ski: ArrayLike<number>, on: readonly boolean[], hurt: number, random: () => number): void {
    const { from, sit, crouch, to, n, f, r } = this;
    for (const k of ['p', 'f', 'k', 'kf', 'd'] as const) from[k].set(lying[k]);
    this.mass = ski[0];
    this.ends[0] = ski[1];
    this.ends[1] = -ski[2];
    this.on[0] = on[0];
    this.on[1] = on[1];
    stance(to, s, 22 * DEG, false, ski[0]);
    centreOf(to, ski[0], this.com);
    this.offset[0] = s.com.x - this.com[0];
    this.offset[1] = s.com.y - this.com[1];
    this.offset[2] = s.com.z - this.com[2];

    const cx = (to.k[0] + to.k[3]) / 2, cy = (to.k[1] + to.k[4]) / 2, cz = (to.k[2] + to.k[5]) / 2;
    const e = terrain.surface(cx, cz, this.surf);
    n[0] = e.nx;
    n[1] = e.ny;
    n[2] = e.nz;
    let fx = -to.kf[6] - to.kf[15], fy = -to.kf[7] - to.kf[16], fz = -to.kf[8] - to.kf[17];
    const k = fx * n[0] + fy * n[1] + fz * n[2];
    fx -= k * n[0];
    fy -= k * n[1];
    fz -= k * n[2];
    const l = 1 / Math.hypot(fx, fy, fz);
    f[0] = fx * l;
    f[1] = fy * l;
    f[2] = fz * l;
    /* Across the skis: up the slope, on the flat to the side on which the body lies. */
    const rx = f[1] * n[2] - f[2] * n[1], ry = f[2] * n[0] - f[0] * n[2], rz = f[0] * n[1] - f[1] * n[0];
    const steep = Math.hypot(n[0], n[2]);
    const side = steep > 0.06 ? -(rx * n[0] + rz * n[2]) : rx * (from.p[6] - cx) + ry * (from.p[7] - cy) + rz * (from.p[8] - cz);
    const up = side >= 0 ? 1 : -1;
    r[0] = rx * up;
    r[1] = ry * up;
    r[2] = rz * up;
    this.low = up > 0 ? 1 : 0;

    /* Sitting on the uphill hip, skis across below the seat */
    const wide = 0.02 * (random() - 0.5);
    this.key(sit, cx, cy, cz, 0.4 + wide, 0, -0.13);
    const h = terrain.surface(sit.p[6], sit.p[8], this.rim);
    const rise = (h.h - sit.p[7]) * h.ny + 0.13;
    for (let c = 0; c < 3; c++) sit.p[6 + c] += n[c] * rise;
    this.frame(sit.f, 0, 0.8, 0.5, 0, 0.75, -0.62);
    this.frame(sit.f, 9, 0.93, 0.16, 0.24, 0.72, -0.66);
    this.frame(sit.f, 18, 1, -0.05, 0.12, 0.5, -0.8);
    /* Crouched over the boots */
    this.key(crouch, cx, cy, cz, 0.09, 0.45 + 0.03 * random(), -0.23);
    this.frame(crouch.f, 0, 0.86, 0.12, 0.52, 0.95, -0.2);
    this.frame(crouch.f, 9, 0.52, 0.12, 0.85, 0.95, -0.22);
    this.frame(crouch.f, 18, 0.95, 0, 0.3, 0.9, -0.35);
    for (const g of [sit, crouch]) {
      g.k.set(to.k);
      g.kf.set(to.kf);
      for (let j = 0; j < 18; j++) g.f[27 + j] = to.kf[j];
      limitLegs(g);
      trunk(g);
      for (let i = 0; i < 2; i++) leg(g, i);
    }
    /* Where the propping hand stands: beside the seat, a little behind it */
    const sh = (3 + this.low * 3) * 3, p = this.prop;
    for (let c = 0; c < 3; c++) p[c] = sit.p[sh + c] + r[c] * (0.12 + 0.06 * random()) - f[c] * (0.06 + 0.1 * random());
    const w = terrain.surface(p[0], p[2], this.rim);
    p[1] = w.h + 0.045 / w.ny;

    /*
     * Way of the skis. A ski rolls about its own length until it lies on its base. One that stayed far up the slope comes
     * gliding down to the skier, the lower first.
     */
    let far = 0, travel = 0;
    const lean = Math.atan2(steep, n[1]) / DEG;
    for (let i = 0; i < 2; i++) {
      const o = i * 3, j = i * 9, dx = to.k[o] - from.k[o], dz = to.k[o + 2] - from.k[o + 2], d = Math.hypot(dx, dz), away = !on[i] && d > GLIDE;
      this.arrive[i] = 0;
      if (away) {
        far++;
        this.arrive[i] = to.k[o + 1] <= to.k[4 - o] ? 0.44 : 0.54;
        const s = i ? 0.35 : -0.35;
        from.k[o] = to.k[o] - (dx / d) * GLIDE - to.kf[j + 6] * s;
        from.k[o + 2] = to.k[o + 2] - (dz / d) * GLIDE - to.kf[j + 8] * s;
      } else travel = Math.max(travel, d);
      const q = terrain.surface(from.k[o], from.k[o + 2], this.rim);
      let ax = away ? dx : -from.kf[j + 6], ay = away ? 0 : -from.kf[j + 7], az = away ? dz : -from.kf[j + 8];
      if (away) {
        from.k[o + 1] = q.h + 0.01;
        const tip = ax * to.kf[j + 6] + az * to.kf[j + 8] <= 0 ? 1 : -1;
        ax *= tip;
        az *= tip;
        ay = -(ax * q.nx + az * q.nz) / q.ny;
      }
      const x = ay * q.nz - az * q.ny, y = az * q.nx - ax * q.nz, z = ax * q.ny - ay * q.nx;
      if (Math.hypot(x, y, z) > 0.2) basis(this.flat, j, q.nx, q.ny, q.nz, x, y, z);
      else for (let c = 0; c < 9; c++) this.flat[j + c] = to.kf[j + c];
      if (away) for (let c = 0; c < 9; c++) from.kf[j + c] = this.flat[j + c];
    }
    /* Both feet swing round the seat to the same side. */
    const a0 = this.angle(from, 0), a1 = this.angle(from, 1), b0 = this.angle(to, 0, sit), b1 = this.angle(to, 1, sit);
    const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    const mean = wrap(Math.atan2(Math.sin(b0) + Math.sin(b1), Math.cos(b0) + Math.cos(b1)) - Math.atan2(Math.sin(a0) + Math.sin(a1), Math.cos(a0) + Math.cos(a1)));
    this.swing[0] = mean + wrap(b0 - a0 - mean);
    this.swing[1] = mean + wrap(b1 - a1 - mean);

    /* The steeper the slope, the less the seat has to rise; a hard fall and a long way of the feet cost time. */
    this.time = clamp(2.35 - 0.6 * smooth(lean / 25) + 0.55 * hurt + 0.3 * Math.min(1.4, travel) + 0.3 * far + 0.25 * random(), 1.6, 3.4);
    this.t = 0;
    this.active = true;
  }

  /** Pelvis of key g from the middle between the boots: uphill, off the snow, forwards. */
  private key(g: Shape, x: number, y: number, z: number, up: number, off: number, ahead: number): void {
    const { n, f, r } = this;
    g.p[6] = x + r[0] * up + n[0] * off + f[0] * ahead;
    g.p[7] = y + r[1] * up + n[1] * off + f[1] * ahead;
    g.p[8] = z + r[2] * up + n[2] * off + f[2] * ahead;
  }

  /** Frame with the up axis (off the snow, uphill, along the skis) that looks along the skis and uphill. */
  private frame(m: Float64Array, o: number, a: number, b: number, c: number, look: number, hill: number): void {
    const { n, f, r } = this;
    const ux = n[0] * a + r[0] * b + f[0] * c, uy = n[1] * a + r[1] * b + f[1] * c, uz = n[2] * a + r[2] * b + f[2] * c;
    const fx = f[0] * look + r[0] * hill, fy = f[1] * look + r[1] * hill, fz = f[2] * look + r[2] * hill;
    basis(m, o, ux, uy, uz, fy * uz - fz * uy, fz * ux - fx * uz, fx * uy - fy * ux);
  }

  /** Direction from the seat to boot i in the snow plane. */
  private angle(g: Shape, i: number, seat: Shape = g): number {
    const { f, r } = this, x = g.k[i * 3] - seat.p[6], y = g.k[i * 3 + 1] - seat.p[7], z = g.k[i * 3 + 2] - seat.p[8];
    return Math.atan2(x * r[0] + y * r[1] + z * r[2], x * f[0] + y * f[1] + z * f[2]);
  }

  /** Next pose into g. True when the skier stands. */
  step(dt: number, terrain: TerrainSampler, g: Shape): boolean {
    this.t += dt;
    const { from, sit, crouch, to, n, f, r } = this, t = this.t / this.time;
    /* Roll and sit, seat over the boots, push up; the parts overlap. */
    const a = smooth(t / 0.46), b = smooth((t - 0.4) / 0.34), c = smooth((t - 0.66) / 0.34);
    for (let k = 6; k < 9; k++) g.p[k] = from.p[k] + (sit.p[k] - from.p[k]) * a + (crouch.p[k] - sit.p[k]) * b + (to.p[k] - crouch.p[k]) * c;
    for (let j = 0; j < 27; j += 9) {
      /* The head leads the turn, the pelvis follows the shoulders. */
      const e = smooth((t + (j === 18 ? 0.06 : j === 9 ? 0.03 : -0.02)) / 0.46);
      slerp(g.f, from.f, sit.f, j, e);
      slerp(g.f, g.f, crouch.f, j, b);
      slerp(g.f, g.f, to.f, j, c);
    }
    const s = terrain.surface(g.p[6], g.p[8], this.surf), h = s.h;
    trunk(g);
    /* Nothing of the trunk goes through the snow while it rolls. */
    let deep = 0.12 - this.above(g.p, 6, h);
    deep = Math.max(deep, 0.115 - this.above(g.p, 0, h), 0.09 - this.above(g.p, 9, h), 0.09 - this.above(g.p, 18, h));
    if (deep > 0) {
      for (let k = 0; k < 3; k++) g.p[6 + k] += n[k] * deep;
      trunk(g);
    }

    const way = smooth(t / 0.44);
    for (let i = 0; i < 2; i++) this.foot(g, i, t, way, h, terrain);

    /* The propping hand finds its place, carries, and then pushes off from the knee; the other one goes to its knee. */
    for (let i = 0; i < 2; i++) {
      const o = (3 + i * 3) * 3, w = o + 6, kn = (10 + i * 3) * 3, prop = i === this.low;
      const e = prop ? smooth(t / 0.3) : smooth(t / 0.42), l = prop ? smooth((t - 0.5) / 0.18) : smooth((t - 0.3) / 0.2), z = smooth((t - 0.76) / 0.24);
      for (let k = 0; k < 3; k++) {
        const q = o + k;
        /* Relative to the shoulder from the lying pose and to the stance, fixed in the world while it props */
        const start = g.p[q] + from.p[w + k] - from.p[q], stand = g.p[q] + to.p[w + k] - to.p[q];
        const knee = g.p[kn + k] + n[k] * 0.09 - g.f[27 + i * 9 + 6 + k] * 0.03;
        const hold = prop ? this.prop[k] : g.p[q] + f[k] * 0.3 - r[k] * 0.16 - n[k] * 0.22;
        let v = start + (hold - start) * e;
        v += (knee - v) * l;
        g.p[w + k] = v + (stand - v) * z + n[k] * 0.08 * (prop ? arc(t / 0.3) : 0);
      }
      const low = 0.045 - this.above(g.p, w, h);
      if (low > 0) for (let k = 0; k < 3; k++) g.p[w + k] += n[k] * low;
      const sd = i ? 1 : -1, m = g.f;
      this.clear(g.p, o, L_UPPER, L_FORE, m[9] * sd * 0.7 - m[12] * 0.5 + m[15] * 0.45, m[10] * sd * 0.7 - m[13] * 0.5 + m[16] * 0.45,
        m[11] * sd * 0.7 - m[14] * 0.5 + m[17] * 0.45, h, 0.045);
      /* Poles: along the snow while sitting, then hanging from the hands */
      const d = i * 3, u = smooth(t / 0.3), y = smooth((t - 0.5) / 0.3);
      let x0 = 0;
      for (let k = 0; k < 3; k++) {
        const lie = (prop ? r[k] * 0.5 - f[k] * 0.85 : -f[k] * 0.7 - r[k] * 0.45) + n[k] * 0.02;
        const v = from.d[d + k] + (lie - from.d[d + k]) * u;
        g.d[d + k] = v + (to.d[d + k] - v) * y;
        x0 += g.d[d + k] ** 2;
      }
      x0 = 1 / Math.sqrt(x0 || 1);
      for (let k = 0; k < 3; k++) g.d[d + k] *= x0;
    }
    return t >= 1;
  }

  /** Height of point o of p over the snow plane below the pelvis. */
  private above(p: Float64Array, o: number, h: number): number {
    const s = this.surf;
    return (p[o] - p[6]) * s.nx + (p[o + 1] - h) * s.ny + (p[o + 2] - p[8]) * s.nz;
  }

  /** Ski, boot, knee of leg i. */
  private foot(g: Shape, i: number, t: number, way: number, h: number, terrain: TerrainSampler): void {
    const { from, to, sit, n, f, r } = this, o = i * 3, m = i * 9, b = 27 + m, on = this.on[i];
    const u = this.arrive[i] ? Math.min(1, t / this.arrive[i]) : 0;
    if (on && from.kf[m + 3] * n[0] + from.kf[m + 4] * n[1] + from.kf[m + 5] * n[2] > 0.3) slerp(g.kf, from.kf, to.kf, m, way);
    else {
      slerp(g.kf, from.kf, this.flat, m, smooth(t / 0.24));
      slerp(g.kf, g.kf, to.kf, m, u ? smooth(u * 2 - 1) : smooth((t - 0.08) / 0.32));
    }
    /* Feet go round the seat, not through the body. */
    const x0 = from.k[o] - from.p[6], y0 = from.k[o + 1] - from.p[7], z0 = from.k[o + 2] - from.p[8];
    const x1 = to.k[o] - sit.p[6], y1 = to.k[o + 1] - sit.p[7], z1 = to.k[o + 2] - sit.p[8];
    const f0 = x0 * f[0] + y0 * f[1] + z0 * f[2], r0 = x0 * r[0] + y0 * r[1] + z0 * r[2], n0 = x0 * n[0] + y0 * n[1] + z0 * n[2];
    const f1 = x1 * f[0] + y1 * f[1] + z1 * f[2], r1 = x1 * r[0] + y1 * r[1] + z1 * r[2], n1 = x1 * n[0] + y1 * n[1] + z1 * n[2];
    const d0 = Math.hypot(f0, r0), d1 = Math.hypot(f1, r1), turn = Math.atan2(r0, f0) + this.swing[i] * way, d = d0 + (d1 - d0) * way;
    const cf = Math.cos(turn) * d, cr = Math.sin(turn) * d, cn = n0 + (n1 - n0) * way + 0.14 * arc(way) * Math.min(1, Math.abs(this.swing[i]));
    const an = (11 + i * 3) * 3, hp = (9 + i * 3) * 3, settled = smooth((t - 0.34) / 0.1);
    for (let k = 0; k < 3; k++) {
      const seat = from.p[6 + k] + (sit.p[6 + k] - from.p[6 + k]) * way, round = seat + f[k] * cf + r[k] * cr + n[k] * cn;
      const place = round + (to.k[o + k] - round) * settled;
      if (on) g.k[o + k] = place;
      else {
        const go = u ? 1 - (1 - u) ** 2.2 : smooth(t / 0.4);
        g.k[o + k] = from.k[o + k] + (to.k[o + k] - from.k[o + k]) * go;
      }
    }
    this.lift(g, i, terrain);
    if (on) {
      for (let k = 0; k < 9; k++) g.f[b + k] = g.kf[m + k];
      ankle(g, i);
    } else {
      slerp(g.f, from.f, to.f, b, way);
      /* The boot of a released ski comes along the hip and steps into the binding from above. */
      const step = smooth((t - 0.42) / 0.14), hover = 0.1 * (1 - step);
      for (let k = 0; k < 3; k++) {
        const e = to.k[o + k] + to.kf[m + 3 + k] * (ANKLE_UP + hover) + to.kf[m + 6 + k] * ANKLE_BACK;
        g.p[an + k] = from.p[an + k] + (e - from.p[an + k]) * way + n[k] * 0.1 * arc(way);
      }
    }
    const dx = g.p[an] - g.p[hp], dy = g.p[an + 1] - g.p[hp + 1], dz = g.p[an + 2] - g.p[hp + 2], l = Math.hypot(dx, dy, dz) || 1;
    const c = clamp(l, 0.24, LEG) / l - 1;
    if (c !== 0) {
      g.p[an] += dx * c;
      g.p[an + 1] += dy * c;
      g.p[an + 2] += dz * c;
      if (on) {
        g.k[o] += dx * c;
        g.k[o + 1] += dy * c;
        g.k[o + 2] += dz * c;
        this.lift(g, i, terrain);
        ankle(g, i);
      }
    }
    this.clear(g.p, hp, L_THIGH, L_SHANK, -g.f[b + 6] + n[0] * 0.3, -g.f[b + 7] + n[1] * 0.3, -g.f[b + 8] + n[2] * 0.3, h, 0.07);
  }

  /** Lifts ski i until neither end is under the snow. */
  private lift(g: Shape, i: number, terrain: TerrainSampler): void {
    const o = i * 3, b = i * 9, k = g.k, m = g.kf;
    for (let n = 0; n < 2; n++) {
      let low = 0;
      for (let e = 0; e < 3; e++) {
        const l = e === 2 ? 0 : -this.ends[e];
        const s = terrain.surface(k[o] + m[b + 6] * l, k[o + 2] + m[b + 8] * l, this.rim);
        low = Math.max(low, (s.h - k[o + 1] - m[b + 7] * l) * s.ny + 0.005);
      }
      k[o + 1] += low;
    }
  }

  /** Middle joint of a limb, turned up out of the snow where its usual side lies below it. */
  private clear(p: Float64Array, a: number, l1: number, l2: number, hx: number, hy: number, hz: number, h: number, r: number): void {
    const { surf } = this;
    for (let n = 0; n < 5; n++) {
      bendAt(p, a, a + 6, l1, l2, hx, hy, hz);
      if (this.above(p, a + 3, h) > r) return;
      hx += surf.nx * 0.6;
      hy += surf.ny * 0.6;
      hz += surf.nz * 0.6;
    }
  }

  /** Centre of mass of pose g for the state; it ends where the skiing model has it. */
  centre(g: Shape, s: SkierState): void {
    centreOf(g, this.mass, this.com);
    const b = smooth(this.t / this.time);
    s.com.x = this.com[0] + this.offset[0] * b;
    s.com.y = this.com[1] + this.offset[1] * b;
    s.com.z = this.com[2] + this.offset[2] * b;
  }

  /** Whether the skier holds on to the snow with a hand at the moment. */
  get propping(): boolean {
    const t = this.t / this.time;
    return this.active && t > 0.3 && t < 0.5;
  }
}
