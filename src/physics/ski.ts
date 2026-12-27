import type { SnowSample } from '../core/types';
import type { SkiPreset } from './params';

/*
 * One ski as an elastic beam on snow.
 *
 * Coordinates: s along the ski from the boot centre, positive to the tip; n the snow surface normal;
 * r the direction to the skier's right inside the surface. Edge angle th is positive when the right edge bites.
 *
 * Unknowns per step: heave z, pitch al and two bending shapes (constant and linear curvature) for each half,
 * which the boot clamps in the middle. They minimise inertia + beam + snow energy (implicit Euler as a convex
 * minimisation), so the stiff contact needs no small time step.
 */

const MAX_SLOPE = 0.35;
/** Density to which loose snow is compacted under a ski, kg/m3 (groomed pistes: 420-620, Mössner et al. 2013). */
export const COMPACT_DENSITY = 550;

/** Friction angle of the base on the platform it cuts, rad. */
export const BASE_FRICTION = 0.025;
/** Edge angle at which the whole sidecut runs in the groove, rad. A flatter ski rests on its base and tracks straighter. */
const ENGAGE = 0.17;

/** Half length of the part that boot sole, plate and binding keep straight, m. */
const SOLE = 0.13;

/** Signed share of the sidecut that guides the ski at a given edge angle. */
export function engagement(th: number): number {
  const x = th / ENGAGE;
  if (x >= 1) return 1;
  if (x <= -1) return -1;
  return x * (1.5 - 0.5 * x * x);
}

/** Station data that depends only on the ski model. Shared by all skiers on the same ski. */
export class SkiProfile {
  readonly n: number;
  readonly ds: number;
  readonly half: number;
  readonly s: Float64Array;
  /** Half width and its slope. */
  readonly hw: Float64Array;
  readonly dhw: Float64Array;
  /** Unloaded height of the base over the boot-centre tangent and its slope: camber and shovel. */
  readonly c: Float64Array;
  readonly dc: Float64Array;
  /** Bending shapes x^2 and x^3, x = 0 at the end of the boot sole and 1 at the ski end, and slopes in s. */
  readonly p1: Float64Array;
  readonly p2: Float64Array;
  readonly d1: Float64Array;
  readonly d2: Float64Array;
  readonly kf: [number, number, number];
  readonly kr: [number, number, number];
  readonly frontLength: number;
  readonly rearLength: number;
  /** Stations inside the effective edge; behind it the ski gets narrower than its own groove. */
  readonly first: number;
  readonly last: number;
  /** First station in front of the boot. */
  readonly mid: number;
  readonly yawInertia: number;

  constructor(readonly preset: SkiPreset, n: number) {
    this.n = n;
    const mk = () => new Float64Array(n);
    this.s = mk();
    this.hw = mk();
    this.dhw = mk();
    this.c = mk();
    this.dc = mk();
    this.p1 = mk();
    this.p2 = mk();
    this.d1 = mk();
    this.d2 = mk();
    this.half = preset.waist / 2;
    const over = preset.length - preset.front - preset.rear;
    const lf = preset.front + over * 0.72;
    const lr = preset.rear + over * 0.28;
    this.frontLength = lf;
    this.rearLength = lr;
    /* A coarse ski puts all its stations on the running edge. */
    const tail = n < 10 ? preset.rear : lr;
    this.ds = (n < 10 ? preset.front + preset.rear : preset.length) / n;
    let mid = 0;
    let first = 0;
    let last = n - 1;
    for (let i = 0; i < n; i++) {
      const s = -tail + (i + 0.5) * this.ds;
      if (s < 0) mid = i + 1;
      this.s[i] = s;
      const edge = s > 0 ? preset.front : preset.rear;
      const a = Math.abs(s);
      const sg = Math.sign(s);
      const out = Math.max(0, a - edge);
      if (out > 0 && s < 0) first = i + 1;
      if (out > 0 && s > 0) last = Math.min(last, i - 1);
      this.hw[i] = Math.max(0.015, this.half + (Math.min(a, edge) ** 2) / (2 * preset.radius) - out * 0.22);
      this.dhw[i] = out > 0 ? -0.22 * sg : s / preset.radius;
      const x = Math.min(1, a / edge);
      const end = s > 0 ? lf - edge : lr - edge;
      const lift = s > 0 ? preset.tip : preset.tip * 0.25;
      this.c[i] = -preset.camber * x * x + lift * (out / end) ** 2;
      this.dc[i] = sg * (out > 0 ? (2 * lift * out) / (end * end) : (-2 * preset.camber * a) / (edge * edge));
      const h = s > 0 ? lf : lr;
      const u = Math.max(0, a - SOLE) / (h - SOLE);
      this.p1[i] = u * u;
      this.p2[i] = u * u * u;
      this.d1[i] = (sg * 2 * u) / (h - SOLE);
      this.d2[i] = (sg * 3 * u * u) / (h - SOLE);
    }
    this.mid = mid;
    this.first = first;
    this.last = last;
    this.kf = beamStiffness(preset.stiffness, lf - SOLE);
    this.kr = beamStiffness(preset.stiffness, lr - SOLE);
    this.yawInertia = (preset.mass * preset.length ** 2) / 14 + 0.12;
  }
}

/** Stiffness of a clamped half ski for w = f1 x^2 + f2 x^3; E*I falls towards the end as the core gets thinner. */
function beamStiffness(ei0: number, L: number): [number, number, number] {
  let k11 = 0;
  let k12 = 0;
  let k22 = 0;
  const m = 64;
  for (let j = 0; j < m; j++) {
    const x = (j + 0.5) / m;
    const ei = ei0 * (1 - 0.9 * Math.pow(x, 1.3));
    const a = 2 / (L * L);
    const b = (6 * x) / (L * L);
    k11 += (ei * a * a * L) / m;
    k12 += (ei * a * b * L) / m;
    k22 += (ei * b * b * L) / m;
  }
  return [k11, k12, k22];
}

/**
 * Pressure scale of the loose layer, Pa: about 3 kPa after one half compression of 130 kg/m3 snow. Off the piste such
 * snow gets heavier than 200 kg/m3 by water, which softens the bonds.
 */
export function softness(snow: SnowSample): number {
  const wet = Math.min(1, Math.max(0, (snow.density - 200) / 170)) * (1 - snow.groomed);
  return 1350 * (snow.density / 130) ** 2 * (1 - 0.6 * wet);
}

/** Pressure on a blunt body that is pushed through the loose layer at the speed v, Pa: strength and inertia of the snow. */
export function snowPush(snow: SnowSample, v: number): number {
  return 2.5 * softness(snow) + snow.density * v * v;
}

/** Area with which a ski that has sunk `deep` pushes the loose snow aside, m2: the shovel, and boots and shins, which are wider than the trench. */
export function frontArea(deep: number, snow: SnowSample): number {
  return deep > 0 ? (1 - snow.groomed) * (0.0012 * Math.min(1, deep / 0.03) + 0.035 * Math.max(0, deep - 0.045)) : 0;
}

/** Depth to which a ski that stands still sinks under the load `N` before its base reaches the consolidated layer, m. */
export function staticSink(p: SkiProfile, N: number, snow: SnowSample): number {
  const D = Math.max(0.002, snow.loose);
  const xm = 1 - snow.density / COMPACT_DENSITY;
  const pc = softness(snow);
  const q = N / (2 * p.half * p.n * p.ds);
  return D * Math.min(q / (pc + q / xm), 0.86 * xm);
}

export class SkiContact {
  readonly n: number;
  /** Rigid and elastic coordinates. */
  z = 0;
  al = 0;
  alVel = 0;
  f1 = 0;
  f2 = 0;
  r1 = 0;
  r2 = 0;
  /** Station state. */
  readonly depth: Float64Array;
  readonly groove: Float64Array;
  readonly delta: Float64Array;
  readonly load: Float64Array;
  readonly loadLoose: Float64Array;
  readonly lat: Float64Array;
  readonly slip: Float64Array;
  private readonly tan: Float64Array;
  private readonly cap: Float64Array;
  private readonly capB: Float64Array;
  private readonly kn: Float64Array;
  /** Groove depth that arrives at a station, without and with the refresh by sideways slip. */
  private readonly cut: Float64Array;
  private readonly gt: Float64Array;
  private readonly dA: Float64Array;
  /** Depth at the last step. */
  private readonly was: Float64Array;
  /** Lateral force over load, smoothed over a few steps. */
  private readonly ratio: Float64Array;
  /** Results of the last step. */
  normal = 0;
  lateral = 0;
  /** Force along the ski from the slanted edge line and from compacting snow, N. */
  along = 0;
  compaction = 0;
  yawMoment = 0;
  /** Load-weighted slip speed, m/s, and share of the lateral capacity in use. */
  slipMean = 0;
  use = 0;
  /** Lateral capacity / normal load at the current edge angle. */
  grip = 0;
  velNormal = 0;
  velLat = 0;
  yawRate = 0;

  constructor(public prof: SkiProfile) {
    const n = prof.n;
    this.n = n;
    const mk = () => new Float64Array(n);
    this.depth = mk();
    this.groove = mk();
    this.delta = mk();
    this.load = mk();
    this.loadLoose = mk();
    this.lat = mk();
    this.slip = mk();
    this.tan = mk();
    this.cap = mk();
    this.capB = new Float64Array(prof.n);
    this.kn = mk();
    this.cut = mk();
    this.gt = mk();
    this.dA = mk();
    this.was = mk();
    this.ratio = mk();
  }

  clear(): void {
    this.z = this.al = this.alVel = this.f1 = this.f2 = this.r1 = this.r2 = 0;
    this.normal = this.lateral = this.along = this.compaction = this.yawMoment = 0;
    this.slipMean = this.use = this.grip = 0;
    for (const a of [this.depth, this.groove, this.delta, this.load, this.loadLoose, this.lat, this.slip, this.was, this.ratio]) a.fill(0);
  }

  /**
   * Normal direction. `z` is the height of the boot centre over the snow before the step, `vn` its predicted
   * normal velocity without contact, `ta`, `tb` the terrain shape along the ski: h(s) = ta s^2 + tb s^3.
   * `moment` is the nose-up torque from the boot. Updates normal, velNormal and the station loads.
   */
  solveNormal(
    dt: number, mass: number, pitchInertia: number, z: number, vn: number, th: number,
    ta: number, tb: number, moment: number, snow: SnowSample, vf: number, vl: number, iters: number,
  ): void {
    const p = this.prof;
    const n = p.n;
    const ct = Math.cos(th);
    const st = Math.max(0.012, Math.abs(Math.sin(th)));
    const sth = Math.sin(th);
    const tan = st / ct;
    const cot = ct / st;
    const ds = p.ds;
    const { s, hw, c, p1, p2, mid } = p;
    const { depth, was, groove, load, loadLoose, kn, gt, ratio } = this;

    /* Snow moves backwards under the ski: transport the groove depth, and forget it when slipping onto fresh snow. */
    const av = Math.abs(vf);
    const conv = (av * dt) / ds;
    const inv = 1 / (1 + conv);
    const lateralRefresh = 1 / (1 + (Math.abs(vl) * dt) / 0.03);
    const { cut } = this;
    let ahead = 0;
    if (vf >= 0) {
      for (let i = n - 1; i >= 0; i--) {
        const old = groove[i];
        cut[i] = (old + conv * ahead) * inv;
        gt[i] = cut[i] * lateralRefresh;
        ahead = old;
      }
    } else {
      for (let i = 0; i < n; i++) {
        const old = groove[i];
        cut[i] = (old + conv * ahead) * inv;
        gt[i] = cut[i] * lateralRefresh;
        ahead = old;
      }
    }

    const D = Math.max(0.002, snow.loose);
    const invD = 1 / D;
    const xm = 1 - snow.density / COMPACT_DENSITY;
    const xl = 0.86 * xm;
    const pc = softness(snow);
    const base = xl * D;
    const ql = (pc * xl) / (1 - xl / xm);
    const dql = pc / (1 - xl / xm) ** 2;
    const H = snow.hardness * ds;

    /*
     * Planing pressure of a plate at a small angle of attack, 0.5 rho v^2 * (pi/2) * angle. The angle is the speed at which
     * the base presses into the snow over the speed of the ski: slope of the base, heave and pitch, sideways slip of a
     * tilted base. The share of the heave damps the ski, so that it floats up without porpoising.
     */
    const flow = Math.sqrt(vf * vf + vl * vl + vn * vn);
    const dyn = 0.25 * Math.PI * snow.density * flow * Math.min(1, D / 0.08) * ds;
    const rate = av / ds + 1 / dt;
    const across = Math.max(0, -vl * sth);
    const next = vf >= 0 ? 1 : -1;
    was.set(depth);

    const A = mass / (dt * dt);
    const zh = z + dt * vn;
    const B = pitchInertia / (dt * dt);
    const ah = this.al + dt * this.alVel * 0.9;
    const alOld = this.al;
    let Z = z;
    let al = this.al;
    let { f1, f2, r1, r2 } = this;
    const f11 = p.kf[0], f12 = p.kf[1], f22 = p.kf[2];
    const r11 = p.kr[0], r12 = p.kr[1], r22 = p.kr[2];

    let done = false;
    for (let it = 0; !done; it++) {
      let g0 = A * (Z - zh);
      let g1 = B * (al - ah) - moment;
      let h00 = A;
      let h01 = 0;
      let h11 = B;
      let gf1 = f11 * f1 + f12 * f2;
      let gf2 = f12 * f1 + f22 * f2;
      let gr1 = r11 * r1 + r12 * r2;
      let gr2 = r12 * r1 + r22 * r2;
      let hf11 = f11, hf12 = f12, hf22 = f22, hr11 = r11, hr12 = r12, hr22 = r22;
      let f0a = 0, f0b = 0, f1a = 0, f1b = 0, r0a = 0, r0b = 0, r1a = 0, r1b = 0;
      /* Rows of the heave equation; they differ from the columns because the lateral force follows the load. */
      let h10 = 0, e0a = 0, e0b = 0, t0a = 0, t0b = 0;
      for (let i = 0; i < n; i++) {
        const front = i >= mid;
        const a1 = p1[i];
        const a2 = p2[i];
        const si = s[i];
        const w = front ? f1 * a1 + f2 * a2 : r1 * a1 + r2 * a2;
        const d = -Z + hw[i] * st - ct * (al * si + c[i] + w) + si * si * (ta + tb * si);
        depth[i] = d;
        let N = 0;
        let Nl = 0;
        let k = 0;
        if (d > 0) {
          const ws = 2 * hw[i] * st;
          const wc = 2 * hw[i] * ct;
          const full = d > ws;
          const width = full ? wc : d * cot;
          const x = (d - 0.5 * width * tan) * invD;
          let q: number;
          let dq: number;
          if (x < xl) {
            const u = 1 / (1 - x / xm);
            q = pc * x * u;
            dq = pc * u * u;
          } else {
            q = ql + dql * 0.25 * (x - xl);
            dq = dql * 0.25;
          }
          Nl = ds * width * q;
          k = ds * (width * dq * invD * (full ? 1 : 0.5) + (full ? 0 : q * cot));
          const j = i + next;
          const ahead = j >= 0 && j < n && was[j] > 0 ? was[j] : 0;
          const press = (av * (d - ahead)) / ds + (d - was[i]) / dt + across;
          if (press > 0) {
            const plane = dyn * width * (d < 0.03 ? d / 0.03 : 1);
            Nl += plane * press;
            k += plane * rate;
          }
          const e = d - base;
          let Nb = 0;
          if (e > 0) {
            if (e > ws) {
              Nb = H * wc * (e - 0.5 * ws);
              k += H * wc;
            } else {
              Nb = 0.5 * H * e * e * cot;
              k += H * e * cot;
            }
          }
          N = Nl + Nb;
          /* Compacted snow springs back very little, so the ski unloads within a short distance. */
          const g = gt[i];
          if (d < g) {
            const rr = 0.0012 + 0.04 * g;
            const m = 1 - (g - d) / rr;
            if (m <= 0) {
              N = 0;
              Nl = 0;
              k = 0;
            } else {
              k = k * m + N / rr;
              N *= m;
              Nl *= m;
            }
          }
        }
        load[i] = N;
        loadLoose[i] = Nl;
        kn[i] = k;
        /* Load that bends the ski: share of normal and lateral force across its base, both proportional to N. */
        const qb = Math.max(0.1, ct + ratio[i] * sth);
        const Nc = N * qb;
        g0 -= N;
        g1 -= Nc * si;
        const kr = k * ct;
        const kc = k * qb;
        const kcc = kc * ct;
        h00 += k;
        h01 += kr * si;
        h10 += kc * si;
        h11 += kcc * si * si;
        if (front) {
          gf1 -= Nc * a1;
          gf2 -= Nc * a2;
          hf11 += kcc * a1 * a1;
          hf12 += kcc * a1 * a2;
          hf22 += kcc * a2 * a2;
          e0a += kr * a1;
          e0b += kr * a2;
          f0a += kc * a1;
          f0b += kc * a2;
          f1a += kcc * si * a1;
          f1b += kcc * si * a2;
        } else {
          gr1 -= Nc * a1;
          gr2 -= Nc * a2;
          hr11 += kcc * a1 * a1;
          hr12 += kcc * a1 * a2;
          hr22 += kcc * a2 * a2;
          t0a += kr * a1;
          t0b += kr * a2;
          r0a += kc * a1;
          r0b += kc * a2;
          r1a += kcc * si * a1;
          r1b += kcc * si * a2;
        }
      }
      /* Condense the bending coordinates of both halves onto heave and pitch. */
      const idf = 1 / (hf11 * hf22 - hf12 * hf12);
      const idr = 1 / (hr11 * hr22 - hr12 * hr12);
      const fa0 = (hf22 * f0a - hf12 * f0b) * idf;
      const fb0 = (hf11 * f0b - hf12 * f0a) * idf;
      const fa1 = (hf22 * f1a - hf12 * f1b) * idf;
      const fb1 = (hf11 * f1b - hf12 * f1a) * idf;
      const ra0 = (hr22 * r0a - hr12 * r0b) * idr;
      const rb0 = (hr11 * r0b - hr12 * r0a) * idr;
      const ra1 = (hr22 * r1a - hr12 * r1b) * idr;
      const rb1 = (hr11 * r1b - hr12 * r1a) * idr;
      const qf1 = (hf22 * gf1 - hf12 * gf2) * idf;
      const qf2 = (hf11 * gf2 - hf12 * gf1) * idf;
      const qr1 = (hr22 * gr1 - hr12 * gr2) * idr;
      const qr2 = (hr11 * gr2 - hr12 * gr1) * idr;
      const s00 = h00 - fa0 * e0a - fb0 * e0b - ra0 * t0a - rb0 * t0b;
      const s01 = h01 - fa1 * e0a - fb1 * e0b - ra1 * t0a - rb1 * t0b;
      const s10 = h10 - fa0 * f1a - fb0 * f1b - ra0 * r1a - rb0 * r1b;
      const s11 = h11 - fa1 * f1a - fb1 * f1b - ra1 * r1a - rb1 * r1b;
      const b0 = -g0 + qf1 * e0a + qf2 * e0b + qr1 * t0a + qr2 * t0b;
      const b1 = -g1 + fa1 * gf1 + fb1 * gf2 + ra1 * gr1 + rb1 * gr2;
      const id = 1 / (s00 * s11 - s01 * s10);
      const dz = (s11 * b0 - s01 * b1) * id;
      const da = (s00 * b1 - s10 * b0) * id;
      const cf1 = -gf1 - f0a * dz - f1a * da;
      const cf2 = -gf2 - f0b * dz - f1b * da;
      const cr1 = -gr1 - r0a * dz - r1a * da;
      const cr2 = -gr2 - r0b * dz - r1b * da;
      const df1 = (hf22 * cf1 - hf12 * cf2) * idf;
      const df2 = (hf11 * cf2 - hf12 * cf1) * idf;
      const dr1 = (hr22 * cr1 - hr12 * cr2) * idr;
      const dr2 = (hr11 * cr2 - hr12 * cr1) * idr;
      Z += dz;
      al += da;
      f1 += df1;
      f2 += df2;
      r1 += dr1;
      r2 += dr2;
      if (it >= iters - 1 && (it >= iters + 5 || (dz < 2e-4 && dz > -2e-4))) {
        done = true;
        for (let i = 0; i < n; i++) {
          const w = i >= mid ? df1 * p1[i] + df2 * p2[i] : dr1 * p1[i] + dr2 * p2[i];
          const dd = -dz - ct * (da * s[i] + w);
          depth[i] += dd;
          const N0 = load[i];
          const N1 = Math.max(0, N0 + kn[i] * dd);
          load[i] = N1;
          loadLoose[i] = N0 > 1e-6 ? loadLoose[i] * (N1 / N0) : 0;
        }
      }
    }
    this.z = Z;
    this.al = al;
    this.alVel = (al - alOld) / dt;
    this.f1 = f1;
    this.f2 = f2;
    this.r1 = r1;
    this.r2 = r2;
    this.velNormal = (Z - z) / dt;
    this.normal = Math.max(0, (mass * (this.velNormal - vn)) / dt);

    /*
     * Work done on compaction, as a force along the ski: only the depth that the ski finds by moving on. What the weight
     * presses down in the same step is paid for by the heave, and snow displaced by sideways slip by the lateral force.
     */
    const path = Math.sqrt(vf * vf + vl * vl);
    const travel = path * dt + 1e-4;
    const share = av / (path + 0.05);
    let R = 0;
    for (let i = 0; i < n; i++) {
      const d = depth[i];
      const g = gt[i];
      const found = (d < was[i] ? d : was[i]) - cut[i];
      if (found > 0) R += load[i] * Math.min(MAX_SLOPE, found / travel);
      groove[i] = d > g ? d : g;
    }
    this.compaction = R * share;
  }

  /**
   * Direction across the ski and yaw. The edge runs in a groove; `delta` is its offset from the groove wall at
   * each station and travels backwards with the snow (brush model with convection), limited by what the snow holds.
   * `vl`, `om` are velocity and yaw rate predicted without snow, `kw` adds an implicit yaw drive kw * (omRef - om).
   */
  solveLateral(
    dt: number, mass: number, vf: number, vl: number, om: number, th: number, snow: SnowSample,
    kw: number, omRef: number, torqueMax: number, pivot: number, iters: number,
  ): void {
    const p = this.prof;
    const n = p.n;
    const { s, hw, dhw, dc, d1, d2, mid, ds } = p;
    const { load, loadLoose, depth, delta, cap, capB, tan, dA, lat, slip, ratio } = this;
    const ct = Math.cos(th);
    const sth = Math.sin(th);
    const side = engagement(th);
    const ath = Math.abs(th);
    const conv = (Math.abs(vf) * dt) / ds;
    const inv = 1 / (1 + conv);
    const B = dt * inv;

    const D = Math.max(0.002, snow.loose);
    const base = 0.86 * (1 - snow.density / COMPACT_DENSITY) * D;
    const hard = Math.min(1, Math.max(0, (snow.hardness - 2e7) / 1.8e8));
    const dy = 0.0025 - 0.0012 * hard;
    const tanPhi = 0.5 - 0.25 * hard;
    const blunt = p.preset.bluntness;
    /* A platform carries force up to the normal of the ski base, widened or narrowed by friction on the base. */
    const holdA = Math.max(0.11, Math.tan(Math.min(1.38, ath + BASE_FRICTION)));
    const slideA = Math.max(0.09, Math.tan(Math.min(1.34, Math.max(0, ath - BASE_FRICTION))));
    /* Hard snow fails in a brittle way: less force is left once the edge has broken away. */
    const residual = 0.72 - 0.3 * hard;
    /*
     * Moving towards the edge side the base leaves its wall and only the edge itself bears on the snow. Its force lies in
     * the plane of the ski, so per unit of load it cannot exceed cot(theta).
     */
    const back = 1 / Math.tan(Math.max(0.1, ath - BASE_FRICTION));
    const shear2 = 2 * snow.shear * ds;
    /* Off the piste the side of the ski and the boot push the snow away, unless a tilted base glides over it. */
    const wild = 1 - snow.groomed;
    const facing = 1 - Math.min(1, Math.abs(sth) / 0.22);
    const wall = wild > 0.01 ? wild * ds * snowPush(snow, vl) : 0;
    const vsk = 0.35;

    let sumCap = 0;
    let sumN = 0;
    for (let i = 0; i < n; i++) {
      const w = i >= mid ? this.f1 * d1[i] + this.f2 * d2[i] : this.r1 * d1[i] + this.r2 * d2[i];
      tan[i] = side * dhw[i] * ct + (this.al + dc[i] + w) * sth;
      const N = load[i];
      const v = vl + om * s[i] - vf * tan[i];
      const up = vf >= 0 ? (i < n - 1 ? delta[i + 1] : 0) : i > 0 ? delta[i - 1] : 0;
      dA[i] = N > 0 ? (delta[i] + conv * up) * inv : 0;
      if (N <= 0 || i < p.first || i > p.last) {
        cap[i] = 0;
        continue;
      }
      const Nl = loadLoose[i];
      const Nb = N - Nl;
      const sl = Math.abs(slip[i] * 0.5 + v * 0.5) / vsk;
      const kin = (sl * sl) / (1 + sl * sl);
      const e = Math.max(0, depth[i] - base);
      const e2 = e * e;
      const hold = e2 / (e2 + blunt * blunt);
      let cb = Nb * (0.11 + (holdA - 0.11) * hold);
      const cs = shear2 * e + tanPhi * Nb;
      if (cs < cb) cb = cs;
      let ck = Nb * (0.09 + (slideA - 0.09) * hold);
      const ckMax = residual * cs;
      if (ckMax < ck) ck = ckMax;
      const cl = Nl * (holdA + (slideA - holdA) * kin);
      const cp = cl + cb + (Math.min(ck, cb) - cb) * kin;
      cap[i] = cp;
      capB[i] = Math.min(cp, N * back);
      if (wall > 0) {
        const high = Math.min(0.02, depth[i]) + (s[i] < 0.16 && s[i] > -0.16 ? Math.max(0, depth[i] - 0.045) : 0);
        cap[i] += wall * high * facing;
        capB[i] += wall * high;
      }
      sumCap += cb + cl;
      sumN += N;
    }
    this.grip = sumN > 1 ? sumCap / sumN : 0;

    const Mi = mass / dt;
    const Ii = p.yawInertia / dt;
    let V = this.velLat * 0.5 + vl * 0.5;
    let W = this.yawRate;
    const pv = pivot;
    for (let it = 0; it < iters; it++) {
      let a = Mi;
      let b = 0;
      let c = Ii;
      let g = Mi * vl;
      let h = Ii * om;
      for (let i = 0; i < n; i++) {
        const cp = cap[i];
        if (cp <= 0) continue;
        const si = s[i] * pv;
        const A0 = dA[i] - B * vf * tan[i];
        const dn = A0 + B * (V + W * si);
        const dl = Math.abs(dn);
        const K = (dn * side > 0 ? capB[i] : cp) / (dl > dy ? dl : dy);
        const kb = K * B;
        a += kb;
        b += kb * si;
        c += kb * si * si;
        g -= K * A0;
        h -= K * A0 * si;
      }
      const tq = kw * (omRef - W);
      if (tq > torqueMax) h += torqueMax;
      else if (tq < -torqueMax) h -= torqueMax;
      else {
        c += kw;
        h += kw * omRef;
      }
      const id = 1 / (a * c - b * b);
      V = (c * g - b * h) * id;
      W = (a * h - b * g) * id;
    }
    let sumF = 0;
    let along = 0;
    let mz = 0;
    let sv = 0;
    let cu = 0;
    for (let i = 0; i < n; i++) {
      let cp = cap[i];
      const v = V + W * s[i] - vf * tan[i];
      slip[i] = v;
      if (cp <= 0) {
        delta[i] = 0;
        lat[i] = 0;
        ratio[i] *= 0.7;
        continue;
      }
      let d = dA[i] + B * (V + W * s[i] * pv - vf * tan[i]);
      const lim = dy;
      if (d * side > 0) cp = capB[i];
      let F: number;
      if (d > lim) {
        F = -cp;
        d = lim;
      } else if (d < -lim) {
        F = cp;
        d = -lim;
      } else F = (-cp * d) / lim;
      delta[i] = d;
      lat[i] = F;
      const fr = F / Math.max(1, load[i]);
      ratio[i] += ((fr > 5 ? 5 : fr < -5 ? -5 : fr) - ratio[i]) * 0.3;
      sumF += F;
      along -= F * tan[i];
      mz += F * s[i] * pv;
      sv += Math.abs(v) * load[i];
      cu += cp;
    }
    this.velLat = V;
    this.yawRate = W;
    this.lateral = (mass * (V - vl)) / dt;
    this.along = along;
    this.yawMoment = mz;
    this.slipMean = sumN > 1 ? sv / sumN : 0;
    this.use = cu > 1 ? Math.min(1, Math.abs(sumF) / cu) : 0;
  }
}
