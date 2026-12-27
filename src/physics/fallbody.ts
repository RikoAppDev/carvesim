import type { Impact, SkierState, SnowSample, SurfaceSample, TerrainSampler, V3 } from '../core/types';
import { Articulated } from './articulated';
import { centres, CROWN, MASS, NECK, SPINE_LOW, type Shape } from './fallpose';
import { netForce, type Mesh } from './net';
import { G } from './params';
import { basis, clamp, fromY, mul, smooth, toQuat } from './rotation';
import { COMPACT_DENSITY, snowPush, softness } from './ski';

/*
 * The falling skier as 16 rigid bodies: pelvis, abdomen, chest, head, upper arms, forearms with hands, thighs, shanks with
 * boots, skis and poles. Joints have anatomical ranges with soft end stops; muscles are torques between two segments,
 * bounded by human strength, so they can bend the body but never push it as a whole.
 *
 * Body frames: X right, Y up along the bone (from the far to the near joint), Z back. A knee bends about -X, an elbow and
 * a hip about +X, the spine bends forward about -X.
 */

export const PELVIS = 0, ABDOMEN = 1, CHEST = 2, HEAD = 3, ARM = 4, FORE = 6, THIGH = 8, SHANK = 10, SKI = 12, POLE = 14;
export const NB = 16;
const PARENT = [-1, PELVIS, ABDOMEN, CHEST, CHEST, CHEST, ARM, ARM + 1, PELVIS, PELVIS, THIGH, THIGH + 1, SHANK, SHANK + 1, FORE, FORE + 1];
const DEG = Math.PI / 180;

/** Principal moments about X, Y, Z, kg m2, from the radii of gyration of the same tables; hand, boot and helmet added. */
const INERTIA = [
  0.058, 0.065, 0.072, 0.089, 0.133, 0.141, 0.077, 0.162, 0.191, 0.04, 0.028, 0.037,
  0.0125, 0.0043, 0.014, 0.0125, 0.0043, 0.014, 0.0266, 0.003, 0.027, 0.0266, 0.003, 0.027,
  0.219, 0.045, 0.219, 0.219, 0.045, 0.219, 0.196, 0.045, 0.19, 0.196, 0.045, 0.19,
  0.6, 0.6, 0.03, 0.6, 0.6, 0.03, 0.033, 0.002, 0.033, 0.033, 0.002, 0.033,
];
/** Drag area of the segments, m2; together the 0.35 m2 of a lying body. */
const AREA = [0.05, 0.05, 0.07, 0.03, 0.018, 0.018, 0.018, 0.018, 0.03, 0.03, 0.025, 0.025, 0.02, 0.02, 0.012, 0.012];

/** Middle position of the ball joints: direction of the child's Y axis in the parent. */
const MIDDLE: Record<number, readonly number[]> = {
  [ABDOMEN]: [0, 1, -0.2], [CHEST]: [0, 1, -0.16], [HEAD]: [0, 1, 0.04],
  [ARM]: [0.5, 0.42, 0.72], [ARM + 1]: [-0.5, 0.42, 0.72],
  [THIGH]: [0.18, 0.55, 0.82], [THIGH + 1]: [-0.18, 0.55, 0.82],
  [POLE]: [0, 0, -1], [POLE + 1]: [0, 0, -1],
};
/**
 * Range out of the middle position: bend about X, bend about Z, twist about the bone; for elbow and knee the smallest and
 * the largest angle and the twist.
 */
const RANGE: Record<number, readonly number[]> = {
  [ABDOMEN]: [27, 20, 10], [CHEST]: [20, 22, 32], [HEAD]: [54, 38, 65], [ARM]: [86, 86, 80], [ARM + 1]: [86, 86, 80],
  [FORE]: [3, 146, 78], [FORE + 1]: [3, 146, 78], [THIGH]: [67, 40, 40], [THIGH + 1]: [67, 40, 40],
  [SHANK]: [-142, -1, 11], [SHANK + 1]: [-142, -1, 11], [POLE]: [140, 130, 400], [POLE + 1]: [140, 130, 400],
};
/** Stiffness, N m/rad, and damping, N m s/rad, of the end stops. The last degrees in front of a stop already resist. */
const STOP = [0, 4200, 4200, 3400, 1800, 1800, 1600, 1600, 5600, 5600, 4500, 4500, 0, 0, 10, 10];
const STOP_DAMP = [0, 95, 85, 26, 18, 18, 10, 10, 110, 110, 55, 55, 0, 0, 0.2, 0.2];
const CUSHION = 7 * DEG;
/** Part of the strength of shoulder and hip that is left for turning the limb about its own bone: 47 and 60 N m. */
const TURNING = [0, 0, 0, 0, 0.55, 0.55, 0, 0, 0.4, 0.4, 0, 0, 0, 0, 0, 0];
/** Tissue: damping and stiffness that remain in a limp joint. */
export const LIMP_DAMP = [0, 9, 9, 1.4, 2.2, 2.2, 1, 1, 5, 5, 2.6, 2.6, 0, 0, 0.05, 0.05];

/** Contact points: body, offset (trunk and head from their centre, limbs from the near joint), radius, stiffness N/m, effective mass kg, cloth. */
const CLOTH = 0, GLOVE = 1, HELMET = 2, BOOT = 3, POLETIP = 4, TROUSERS = 5;
const SPHERES = [
  PELVIS, -0.07, -0.015, -0.025, 0.135, 6.5e4, 16, CLOTH, PELVIS, 0.07, -0.015, -0.025, 0.135, 6.5e4, 16, CLOTH,
  ABDOMEN, 0, -0.03, -0.03, 0.12, 4e4, 14, CLOTH, CHEST, 0, -0.1, -0.01, 0.135, 4.5e4, 14, CLOTH,
  CHEST, -0.15, 0.07, 0.01, 0.11, 5e4, 12, CLOTH, CHEST, 0.15, 0.07, 0.01, 0.11, 5e4, 12, CLOTH, CHEST, 0, 0.05, -0.005, 0.138, 5e4, 14, CLOTH,
  HEAD, 0, 0, 0, 0.135, 4e4, 5, HELMET,
  ARM, 0, -0.26, 0, 0.055, 4e4, 3, CLOTH, ARM + 1, 0, -0.26, 0, 0.055, 4e4, 3, CLOTH,
  FORE, 0, -0.15, 0, 0.045, 3e4, 2, GLOVE, FORE + 1, 0, -0.15, 0, 0.045, 3e4, 2, GLOVE,
  FORE, 0, -0.33, 0, 0.05, 3e4, 2, GLOVE, FORE + 1, 0, -0.33, 0, 0.05, 3e4, 2, GLOVE,
  THIGH, 0, -0.2, -0.025, 0.105, 4e4, 9, TROUSERS, THIGH + 1, 0, -0.2, -0.025, 0.105, 4e4, 9, TROUSERS,
  THIGH, 0, -0.45, -0.015, 0.07, 3.5e4, 8, TROUSERS, THIGH + 1, 0, -0.45, -0.015, 0.07, 3.5e4, 8, TROUSERS,
  SHANK, 0, -0.2, 0.012, 0.075, 3.5e4, 6, BOOT, SHANK + 1, 0, -0.2, 0.012, 0.075, 3.5e4, 6, BOOT,
  SHANK, 0, -0.42, 0, 0.055, 4e4, 6, BOOT, SHANK + 1, 0, -0.42, 0, 0.055, 4e4, 6, BOOT,
  POLE, 0, -0.55, 0, 0.012, 1.2e3, 0.2, POLETIP, POLE + 1, 0, -0.55, 0, 0.012, 1.2e3, 0.2, POLETIP,
  POLE, 0, -1.08, 0, 0.012, 1.2e3, 0.12, POLETIP, POLE + 1, 0, -1.08, 0, 0.012, 1.2e3, 0.12, POLETIP,
];
const STRIDE = 8;
export const NS = SPHERES.length / STRIDE;
/** Numbers of the points of interest. */
export const P_HEAD = 7, P_ELBOW = 8, P_WRIST = 10, P_HAND = 12, P_THIGH = 14, P_KNEE = 16;
/** Boot: toe and heel of the sole on both sides, boot frame from the ankle. */
const SOLE = [-0.045, -0.085, -0.2, 0.045, -0.085, -0.2, -0.035, -0.085, 0.05, 0.035, -0.085, 0.05];
const NSOLE = 4;
export const P_BOOT = NS;
/** Ski: both edges at the shovel, under the boot and at the tail. */
const EDGES = 6;
export const P_SKI = NS + 2 * NSOLE;
export const NC = P_SKI + 2 * EDGES;

/** Places at which the surface is looked up: body and point of it; the contacts share them. */
const PLACES = [PELVIS, CHEST, HEAD, FORE, FORE + 1, THIGH, THIGH + 1, SHANK, SHANK + 1, SKI, SKI, SKI + 1, SKI + 1];
const NG = PLACES.length;
const PLACE_OF = [0, 0, 1, 1, 1, 1, 1, 2, 3, 4, 3, 4, 3, 4, 5, 6, 5, 6, 7, 8, 7, 8, 3, 4, 3, 4];

/** Capsules that must not run into each other: body, both ends (trunk and head from the centre, limbs from the near joint), radius. */
const CAPSULE = [
  -0.06, -0.01, -0.025, 0.06, -0.01, -0.025, 0.13, -0.045, 0, -0.03, 0.045, 0, -0.03, 0.12, -0.06, 0.03, 0, 0.06, 0.03, 0, 0.135, 0, -0.025, 0, 0, 0.02, 0, 0.125,
  0, -0.05, 0, 0, -0.26, 0, 0.05, 0, -0.05, 0, 0, -0.26, 0, 0.05, 0, 0, 0, 0, -0.34, 0, 0.045, 0, 0, 0, 0, -0.34, 0, 0.045,
  0, -0.13, 0, 0, -0.45, 0, 0.075, 0, -0.13, 0, 0, -0.45, 0, 0.075, 0, 0, 0, 0, -0.44, 0, 0.062, 0, 0, 0, 0, -0.44, 0, 0.062,
  0, 0.01, 0, 0, 0.01, 0, 0.03, 0, 0.01, 0, 0, 0.01, 0, 0.03, 0, -0.12, 0, 0, -1.08, 0, 0.01, 0, -0.12, 0, 0, -1.08, 0, 0.01,
];
const PAIRS: number[] = [];
{
  const pair = (a: number, ...b: number[]) => b.forEach((c) => PAIRS.push(a, c));
  for (const i of [0, 1]) {
    pair(FORE + i, PELVIS, ABDOMEN, CHEST, HEAD, THIGH, THIGH + 1, SHANK, SHANK + 1);
    pair(ARM + i, ABDOMEN, HEAD, FORE + 1 - i);
    pair(THIGH + i, CHEST, HEAD, SHANK + 1 - i);
    pair(POLE + i, PELVIS, ABDOMEN, CHEST, HEAD, THIGH, THIGH + 1, SHANK, SHANK + 1, ARM + 1 - i);
    pair(SKI + i, PELVIS, ABDOMEN, CHEST, HEAD, THIGH, THIGH + 1, SHANK + 1 - i, FORE, FORE + 1, ARM, ARM + 1);
  }
  pair(FORE, FORE + 1);
  pair(THIGH, THIGH + 1);
  pair(SHANK, SHANK + 1);
  pair(SKI, SKI + 1);
  pair(SKI, SHANK);
  pair(SKI + 1, SHANK + 1);
}
const NP = PAIRS.length / 2;
/** The last two pairs, ski and own boot, count only once the binding is open. */
const OWN_BOOT = NP - 2;
const REACH = [0.2, 0.18, 0.22, 0.16, 0.2, 0.2, 0.25, 0.25, 0.33, 0.33, 0.36, 0.36, 1.12, 1.12, 0.6, 0.6];

/* Friction on groomed snow: clothing, gloves, helmet, plastic boots; ski along, across its edge under a
 * standing skier and across under the light legs of a lying one, released ski with its brake. */
const MU = [0.36, 0.36, 0.18, 0.14, 0.2, 0.22];
/** What the ploughed crust of wild snow adds. */
const MU_SOFT = 0.16;
/** Share of the sunk parts that pushes fresh snow aside; the rest follows in the trench. */
const PLOUGH = 0.22;
const MU_GLIDE = 0.06, MU_EDGE = 0.55, MU_SCRAPE = 0.34, MU_BRAKE = 0.75;
/** Skis under a sprawled body lie skewed and scrape. */
const SKEW = 0.14;
/** Friction of heels, elbows and gloves that are dug in on purpose. */
const MU_DIG = [0.8, 1, 0.18, 1.2, 0.2, 0.6];
/** Load up to which a hand or forearm digs in, N. */
const CLAW = 170;
/** Binding release at a setting of 7.5, N m: falling forwards (heel opens), backwards (the toe piece hardly gives) and twisting. */
const RELEASE_BEND = 285, RELEASE_BACK = 480, RELEASE_TWIST = 78;
/** Stiffness and damping of boot shaft and binding between shank and ski. */
const CUFF = 1100, CUFF_DAMP = 16;
/** Time over which a binding averages the torque, s: short knocks pass. */
const KNOCK = 0.05;
const RHO = 1.1;

const enum Solid { none, trunk, person, marker, net }

export class FallBody {
  readonly tree = new Articulated(NB, PARENT, NC + NS + 2);
  /** Muscles: wanted posture of the child in the parent, stiffness, damping, largest torque; twist aim of the forearms. */
  readonly aim = new Float64Array(NB * 4);
  readonly kp = new Float64Array(NB);
  readonly kd = new Float64Array(NB);
  readonly strength = new Float64Array(NB);
  readonly bend = new Float64Array(NB);
  /** How hard a body digs itself in, 0..1. */
  readonly dig = new Float64Array(NB);
  /** Relative orientation at the start. */
  readonly held = new Float64Array(NB * 4);
  readonly on = [true, true];
  /** Normal force on each contact point in the last step, N, and the force of the solid obstacle on the whole body. */
  readonly load = new Float64Array(NC);
  /** The part of it that comes from the obstacle, N. */
  readonly knock = new Float64Array(NC);
  /** Mean normal load of the trunk and the head over a few hundredths, N. */
  jolt = 0;
  /** Power that the muscles put into the body in the last step, W, and the muscle torque of each joint over a hundredth, N m. */
  power = 0;
  readonly effort = new Float64Array(NB);
  /** Snow planes: normal and offset per place. */
  readonly plane = new Float64Array(NG * 4);
  readonly snow: SnowSample = { groomed: 1, loose: 0.02, density: 380, hardness: 4e7, shear: 9e4, mu: 0.035 };
  mass = 90;
  /** Caught or lost edge: factor on the grip of the skis across and how long it lasts; the way a caught shovel steers. */
  bite = 1;
  biteLeft = 0;
  hook = 0;
  /** Skew friction of skis under a lying body, 0..1. */
  skew = 0;
  /** Contacts with the snow and gravity can be taken away for checks. */
  free = false;

  private readonly mid = new Float64Array(NB * 4);
  private readonly range = new Float64Array(NB * 3);
  /** By how much the first pose exceeds the range of a joint, rad; the end stop closes in on it within a tenth or two. */
  readonly loose = new Float64Array(NB);
  private readonly boots = new Float64Array(8);
  /** Load on the bindings, N m: lean about the toe axis (falling forwards is negative) and twist. */
  readonly strain = [0, 0];
  readonly turn = [0, 0];

  private readonly cb = new Int32Array(NC);
  private readonly cl = new Float64Array(NC * 3);
  private readonly pit = new Float64Array(NC);
  /** How deep a point may still sit in the snow because it started there, m, and whether it is still in the obstacle (< 0). */
  private readonly deep = new Float64Array(NC);
  private readonly inside = new Float64Array(NC);
  private readonly source = new Int32Array(NC + NS + 2);
  private readonly near = new Float64Array(NB * 3);
  private readonly cap = new Float64Array(NB * 6);
  private readonly gap = new Float64Array(NP);
  readonly skiEnds = new Float64Array(2);

  private readonly solid = { kind: Solid.none as Solid, x: 0, z: 0, r: 0, nx: 0, nz: 0, vx: 0, vz: 0, im: 0, k: 0, c: 0, left: 0 };
  private readonly surf: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };
  private readonly t4 = new Float64Array(8);
  private readonly tmp = new Float64Array(12);

  constructor() {
    const t = this.tree;
    t.mass.set(MASS);
    t.inertia.set(INERTIA);
    for (let j = 1; j < NB; j++) {
      const m = MIDDLE[j], r = RANGE[j];
      if (m) fromY(this.mid, j, m[0], m[1], m[2]);
      if (r) for (let k = 0; k < 3; k++) this.range[j * 3 + k] = r[k] * DEG;
    }
  }

  /* ------------------------------------------------------------------ start */

  /** Puts the bodies on the pose g; `ski` is the mass and the reach of a ski in front of and behind the boot centre. */
  attach(g: Shape, ski: ArrayLike<number>): void {
    const t = this.tree, { x, q, la, lb } = t, { p, f, k, kf } = g, m = this.tmp;
    for (let i = SKI; i < SKI + 2; i++) {
      const l = ski[1] + ski[2], w = ski[0];
      t.mass[i] = w;
      t.inertia[i * 3] = (w * l * l) / 14;
      t.inertia[i * 3 + 1] = (w * l * l) / 14 + 0.02;
      t.inertia[i * 3 + 2] = 0.03;
      t.parent[i] = i - 2;
      this.on[i - SKI] = true;
      this.strain[i - SKI] = this.turn[i - SKI] = 0;
    }
    this.skiEnds[0] = ski[1];
    this.skiEnds[1] = ski[2];

    /* Orientations: the abdomen lies halfway between pelvis and chest. */
    toQuat(f, 0, q, PELVIS);
    toQuat(f, 9, q, CHEST);
    toQuat(f, 18, q, HEAD);
    const half = this.tree.rot;
    for (let c = 0; c < 9; c++) m[c] = f[c] + f[9 + c];
    basis(half, 9, m[3], m[4], m[5], m[0], m[1], m[2]);
    toQuat(half, 9, q, ABDOMEN);
    for (let i = 0; i < 2; i++) {
      this.limb(ARM + i, FORE + i, p, (3 + i * 3) * 3, f, 9, 1);
      this.limb(THIGH + i, SHANK + i, p, (9 + i * 3) * 3, f, 27 + i * 9, -1);
      toQuat(kf, i * 9, q, SKI + i);
      /* A pole hangs from the hand: Y from the tip to the grip */
      const d = i * 3;
      basis(m, 0, -g.d[d], -g.d[d + 1], -g.d[d + 2], f[9], f[10], f[11]);
      toQuat(m, 0, q, POLE + i);
    }
    t.axes();

    /* Joint points in the world: b below, a above */
    const joint = this.joint;
    for (let c = 0; c < 3; c++) {
      const low = p[6 + c] + f[c] * SPINE_LOW[0] + f[3 + c] * SPINE_LOW[1] + f[6 + c] * SPINE_LOW[2];
      const chest = p[3 + c] - f[9 + c] * NECK[0] - f[12 + c] * NECK[1] - f[15 + c] * NECK[2];
      joint[ABDOMEN * 3 + c] = low;
      joint[CHEST * 3 + c] = chest;
      /* Between the neck joint and the head joint of the drawn skeleton */
      joint[HEAD * 3 + c] = p[c] - f[21 + c] * (CROWN + 0.05);
      for (let i = 0; i < 2; i++) {
        const s = (3 + i * 3) * 3, h = (9 + i * 3) * 3;
        joint[(ARM + i) * 3 + c] = p[s + c];
        joint[(FORE + i) * 3 + c] = p[s + 3 + c];
        joint[(THIGH + i) * 3 + c] = p[h + c];
        joint[(SHANK + i) * 3 + c] = p[h + 3 + c];
        /* The shaft of the boot turns about the ankle, as it is drawn. */
        joint[(SKI + i) * 3 + c] = p[h + 6 + c];
        joint[(POLE + i) * 3 + c] = p[s + 6 + c] + (p[s + 6 + c] - p[s + 3 + c]) * 0.3;
      }
    }
    centres(g, x);
    for (let c = POLE * 3; c < NB * 3; c++) x[c] = joint[c] + g.d[c - POLE * 3] * 0.5;
    for (let i = 1; i < NB; i++) {
      this.toLocal(PARENT[i], joint, i * 3, la, i * 3);
      this.toLocal(i, joint, i * 3, lb, i * 3);
      mul(this.held, i, q, PARENT[i], q, i, -1);
      /* Trunk and head parts are given from the centre, limbs from the near joint. */
      const limb = i >= ARM && !(i >= SKI && i < POLE);
      for (let c = 0; c < 3; c++) this.near[i * 3 + c] = limb ? lb[i * 3 + c] : 0;
    }
    for (let i = 0; i < NB; i++) {
      for (let e = 0; e < 2; e++) for (let c = 0; c < 3; c++) this.cap[i * 6 + e * 3 + c] = CAPSULE[i * 7 + e * 3 + c] + this.near[i * 3 + c];
      if (i >= SKI && i < POLE) {
        this.cap[i * 6 + 2] = -ski[1];
        this.cap[i * 6 + 5] = ski[2];
      }
    }
    for (let i = 0; i < 2; i++) mul(this.boots, i, q, SHANK + i, q, SKI + i, -1);
    for (let j = 1; j < NB; j++) this.loose[j] = 0;
    for (let j = 1; j < NB; j++) this.loose[j] = this.excess(j) > 0 ? this.excess(j) + CUSHION : 0;
    this.contactPoints(g);
    let sum = 0;
    for (let i = 0; i < NB; i++) sum += t.mass[i];
    this.mass = sum;
    this.solid.kind = Solid.none;
    this.jolt = this.power = 0;
    this.effort.fill(0);
    this.load.fill(0);
    this.pit.fill(0);
    this.dig.fill(0);
    this.kp.fill(0);
    this.kd.fill(0);
    t.v.fill(0);
    t.w.fill(0);
    t.chain(false);
    for (let i = 0; i < NP; i++) this.gap[i] = 9;
    for (let i = 0; i < NP; i++) {
      this.closest(PAIRS[i * 2], PAIRS[i * 2 + 1]);
      this.gap[i] = Math.min(CAPSULE[PAIRS[i * 2] * 7 + 6] + CAPSULE[PAIRS[i * 2 + 1] * 7 + 6], this.seg[6]);
    }
  }
  private readonly joint = new Float64Array(NB * 3);

  /** Frames of two bones that share a hinge; an almost straight limb takes the X axis of frame `o`. */
  private limb(a: number, b: number, p: Float64Array, s: number, f: Float64Array, o: number, sign: number): void {
    const m = this.tmp;
    let ax = p[s] - p[s + 3], ay = p[s + 1] - p[s + 4], az = p[s + 2] - p[s + 5];
    let bx = p[s + 3] - p[s + 6], by = p[s + 4] - p[s + 7], bz = p[s + 5] - p[s + 8];
    const la = 1 / (Math.hypot(ax, ay, az) || 1), lb = 1 / (Math.hypot(bx, by, bz) || 1);
    ax *= la;
    ay *= la;
    az *= la;
    bx *= lb;
    by *= lb;
    bz *= lb;
    let hx = (ay * bz - az * by) * sign, hy = (az * bx - ax * bz) * sign, hz = (ax * by - ay * bx) * sign;
    /* A knee that is drawn bent to the wrong side counts as overstretched, not as a thigh turned round. */
    if (sign < 0 && hx * f[o] + hy * f[o + 1] + hz * f[o + 2] < 0) {
      hx = -hx;
      hy = -hy;
      hz = -hz;
    }
    const c = clamp((0.12 - Math.hypot(hx, hy, hz)) / 0.12, 0, 1) * 0.12;
    hx += f[o] * c;
    hy += f[o + 1] * c;
    hz += f[o + 2] * c;
    basis(m, 0, ax, ay, az, hx, hy, hz);
    toQuat(m, 0, this.tree.q, a);
    basis(m, 0, bx, by, bz, hx, hy, hz);
    toQuat(m, 0, this.tree.q, b);
  }

  /** World point p at offset o into the frame of body b. */
  toLocal(b: number, p: ArrayLike<number>, o: number, out: Float64Array, k: number): void {
    const { x, rot } = this.tree, r = b * 9, a = p[o] - x[b * 3], c = p[o + 1] - x[b * 3 + 1], d = p[o + 2] - x[b * 3 + 2];
    out[k] = rot[r] * a + rot[r + 1] * c + rot[r + 2] * d;
    out[k + 1] = rot[r + 3] * a + rot[r + 4] * c + rot[r + 5] * d;
    out[k + 2] = rot[r + 6] * a + rot[r + 7] * c + rot[r + 8] * d;
  }

  private contactPoints(g: Shape): void {
    const { cb, cl } = this, m = this.tmp;
    for (let i = 0; i < NS; i++) {
      const o = i * STRIDE, b = SPHERES[o];
      cb[i] = b;
      for (let k = 0; k < 3; k++) cl[i * 3 + k] = this.near[b * 3 + k] + SPHERES[o + 1 + k];
    }
    for (let i = 0; i < 2 * NSOLE; i++) {
      const c = P_BOOT + i, s = i < NSOLE ? 0 : 1, f = 27 + s * 9, a = (11 + s * 3) * 3, b = (i % NSOLE) * 3;
      for (let k = 0; k < 3; k++) m[k] = g.p[a + k] + g.f[f + k] * SOLE[b] + g.f[f + 3 + k] * SOLE[b + 1] + g.f[f + 6 + k] * SOLE[b + 2];
      cb[c] = SHANK + s;
      this.toLocal(SHANK + s, m, 0, cl, c * 3);
    }
    for (let i = 0; i < 2 * EDGES; i++) {
      const c = P_SKI + i, s = i < EDGES ? 0 : 1, e = i % EDGES, at = e >> 1;
      cb[c] = SKI + s;
      cl[c * 3] = (e & 1 ? 1 : -1) * (at === 1 ? 0.038 : 0.046);
      cl[c * 3 + 1] = -0.015 + (at === 0 ? 0.03 : 0);
      cl[c * 3 + 2] = at === 0 ? -this.skiEnds[0] : at === 1 ? 0 : this.skiEnds[1];
    }
  }

  /** First look at the ground: whatever starts below the surface may stay there for a moment. */
  settle(terrain: TerrainSampler): void {
    this.sense(terrain);
    const { deep, tmp } = this;
    for (let i = 0; i < NC; i++) {
      deep[i] = 0;
      this.point(i, tmp);
      deep[i] = Math.min(0, this.height(i, tmp));
    }
  }

  /** World place of contact point i. */
  point(i: number, out: Float64Array): void {
    const { x, rot } = this.tree, b = this.cb[i], r = b * 9, l = this.cl, o = i * 3;
    out[0] = x[b * 3] + rot[r] * l[o] + rot[r + 3] * l[o + 1] + rot[r + 6] * l[o + 2];
    out[1] = x[b * 3 + 1] + rot[r + 1] * l[o] + rot[r + 4] * l[o + 1] + rot[r + 7] * l[o + 2];
    out[2] = x[b * 3 + 2] + rot[r + 2] * l[o] + rot[r + 5] * l[o + 1] + rot[r + 8] * l[o + 2];
  }

  private placeOf(i: number): number {
    return i < NS ? PLACE_OF[i] : i < P_SKI ? 7 + ((i - NS) >= NSOLE ? 1 : 0) : 9 + (i - P_SKI >= EDGES ? 2 : 0) + ((i - P_SKI) % EDGES >= 4 ? 1 : 0);
  }

  /** Height of the lower side of contact point i, given in p, over the snow. */
  height(i: number, p: Float64Array): number {
    const n = this.placeOf(i) * 4, s = this.plane;
    return s[n] * p[0] + s[n + 1] * p[1] + s[n + 2] * p[2] - s[n + 3] - (i < NS ? SPHERES[i * STRIDE + 4] : i < P_SKI ? 0.025 : 0);
  }

  /**
   * Tree, pylon, wall, net, light pole or person. `hit` gives the direction from the obstacle to the body and the overlap.
   * Only the middle of the skier has been tested against it, so head and hands may already be behind the trunk: the body
   * goes back to the moment of the touch. `back` receives this way.
   */
  obstacle(s: SkierState, kind: string, hit: Impact | null, chance: number, back: Float64Array, later = false): void {
    const o = this.solid;
    const person = kind === 'collision' || kind === 'person', wall = kind === 'building', net = kind === 'net', marker = kind === 'marker';
    if (!person && !wall && !net && !marker && kind !== 'tree' && kind !== 'pylon') return;
    let nx: number, nz: number, depth = 0.1;
    if (hit) {
      nx = hit.nx;
      nz = hit.nz;
      depth = hit.depth;
    } else {
      /* Nothing is known about the contact: straight ahead, a hand's width off the middle. */
      const a = Math.atan2(-s.vel.z, -s.vel.x) + (chance - 0.5) * 0.7;
      nx = Math.cos(a);
      nz = Math.sin(a);
    }
    const l = 1 / (Math.hypot(nx, nz) || 1);
    nx *= l;
    nz *= l;
    /* A flat side is part of a very wide cylinder. */
    const r = hit?.r ?? (wall ? 60 : person ? 0.19 : marker ? 0.03 : 0.22), d = (net ? 0 : r) + 0.28 - clamp(depth, -1.5, 0.26);
    const px = hit?.x ?? s.com.x - nx * d, pz = hit?.z ?? s.com.z - nz * d;
    if (later && o.kind !== Solid.none) {
      /* A person who is in the way stays there until the two have parted. */
      if (o.kind === Solid.person && person) return;
      if (o.kind === Solid.trunk) {
        if (person || marker) return;
        const away = Math.hypot(o.x - px, o.z - pz);
        if (o.r === r && away < (r > 10 ? 6 : 0.02)) {
          o.x = px;
          o.z = pz;
          return;
        }
        /* Of several obstacles the nearest one counts. */
        if (o.r < 10 && Math.hypot(s.com.x - px, s.com.z - pz) - r > Math.hypot(s.com.x - o.x, s.com.z - o.z) - o.r - 0.05) return;
      }
    }
    o.kind = person ? Solid.person : marker ? Solid.marker : net ? Solid.net : Solid.trunk;
    o.nx = nx;
    o.nz = nz;
    o.r = r;
    o.x = px;
    o.z = pz;
    o.vx = hit?.vx ?? 0;
    o.vz = hit?.vz ?? 0;
    o.im = person ? 1 / 80 : marker ? 1 / 1.5 : 0;
    o.left = person ? 0.4 : marker ? 0.25 : net ? 6 : 1e9;
    /* Flesh, jacket and bark; the mesh of a net gives by a metre and more. */
    o.k = net ? 420 : marker ? 6e3 : person ? 1.6e4 : 1.1e5;
    o.c = net ? 25 : marker ? 40 : person ? 500 : 420;
    const p = this.tmp, { x } = this.tree;
    let way = 0, bx = o.vx - s.vel.x, bz = o.vz - s.vel.z;
    const fast = Math.hypot(bx, bz);
    /* The way back is that of the approach. */
    if (fast > 0.5) {
      bx /= fast;
      bz /= fast;
    } else {
      bx = nx;
      bz = nz;
    }
    if (person || o.kind === Solid.trunk) {
      for (let i = 0; i <= P_KNEE + 1; i++) {
        this.point(i, p);
        const reach = o.r + SPHERES[i * STRIDE + 4], side = (p[0] - o.x) * -bz + (p[2] - o.z) * bx, ahead = (p[0] - o.x) * bx + (p[2] - o.z) * bz;
        /* Arms fold round a trunk; what counts is the rest. */
        if (Math.abs(side) < reach && !(i >= P_ELBOW && i < P_THIGH)) way = Math.max(way, Math.sqrt(reach * reach - side * side) - ahead);
      }
      way = Math.min(way, later ? 0.25 : 0.6);
    }
    back[0] = bx * way;
    back[1] = (-(this.plane[0] * bx + this.plane[2] * bz) / this.plane[1]) * way;
    back[2] = bz * way;
    if (way > 0) for (let i = 0; i < NB; i++) for (let k = 0; k < 3; k++) x[i * 3 + k] += back[k];
    /* What still sits in the obstacle passes until it has come out. */
    for (let i = 0; i < NS; i++) {
      this.point(i, p);
      this.inside[i] = this.clear(p[0], p[2]) < SPHERES[i * STRIDE + 4] - 0.01 ? -9 : 0;
    }
    for (let i = 0; i < 2; i++) {
      const b = SKI + i, z = this.passing(b), { rot: R } = this.tree;
      this.inside[P_SKI + i * EDGES + 2] = this.clear(x[b * 3] + R[b * 9 + 6] * z, x[b * 3 + 2] + R[b * 9 + 8] * z) < 0.05 ? -9 : 0;
    }
  }

  /** Nothing fixed is near any more. A person stays until the two have parted. */
  freed(): void {
    if (this.solid.kind === Solid.trunk) this.solid.kind = Solid.none;
  }

  /** Safety net in which the body lies; whoever set it moves it along with the body. */
  get mesh(): Mesh | null {
    return this.web;
  }
  set mesh(m: Mesh | null) {
    this.web = m;
    if (m && this.solid.kind === Solid.net) this.solid.kind = Solid.none;
  }
  private web: Mesh | null = null;

  /** Hangs in a net. */
  get netted(): boolean {
    return this.solid.kind === Solid.net || this.web !== null;
  }

  /** Kinetic energy of a person who was hit, J. */
  get struck(): number {
    const o = this.solid;
    return o.kind === Solid.person ? (0.5 / o.im) * (o.vx * o.vx + o.vz * o.vz) : 0;
  }

  /** Direction from the obstacle to the skier in the ground plane into `out`; false without one. */
  facing(out: Float64Array): boolean {
    const o = this.solid;
    if (o.kind === Solid.none) return false;
    out[0] = o.nx;
    out[1] = 0;
    out[2] = o.nz;
    return true;
  }

  /* ------------------------------------------------------------------ dynamics */

  /** Height of the point `at` of `x` over snow plane number `i`, m. */
  over(i: number, x: Float64Array, at: number): number {
    const p = this.plane, k = i * 4;
    return p[k] * x[at] + p[k + 1] * x[at + 1] + p[k + 2] * x[at + 2] - p[k + 3];
  }

  /** Snow planes under the body. */
  sense(terrain: TerrainSampler): void {
    const { x, rot, v } = this.tree, { plane, surf } = this;
    terrain.snow(x[0], x[2], this.snow);
    const speed = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    /* Groomed ridges, lumps and tracks that the terrain does not know, m */
    const rough = (0.004 + 0.008 * (1 - this.snow.groomed)) * Math.min(1, speed / 6);
    for (let i = 0; i < NG; i++) {
      const b = PLACES[i], r = b * 9;
      let px = x[b * 3], pz = x[b * 3 + 2];
      if (b >= SKI) {
        const l = i & 1 ? -this.skiEnds[0] * 0.6 : this.skiEnds[1];
        px += rot[r + 6] * l;
        pz += rot[r + 8] * l;
      } else if (b >= FORE) {
        px -= rot[r + 3] * 0.15;
        pz -= rot[r + 5] * 0.15;
      }
      const s = terrain.surface(px, pz, surf);
      const bump = rough > 0 ? rough * (Math.sin(px * 5.1 + pz * 3.3 + i) + Math.sin(pz * 6.7 - px * 2.9)) : 0;
      plane[i * 4] = s.nx;
      plane[i * 4 + 1] = s.ny;
      plane[i * 4 + 2] = s.nz;
      plane[i * 4 + 3] = s.nx * px + s.ny * (s.h + bump) + s.nz * pz;
    }
  }

  sub(h: number): void {
    const t = this.tree;
    this.biteLeft -= h;
    t.begin(this.free ? 0 : G);
    this.joints(h);
    this.aloft();
    if (this.web) this.caught(this.web, h);
    this.apart();
    this.load.fill(0);
    this.knock.fill(0);
    if (!this.free) this.snowContacts(h);
    const first = t.contacts;
    if (this.solid.kind !== Solid.none) this.bump(h);
    t.finish(h);

    /* What was under the snow at the start comes out within a tenth of a second. */
    const { deep, load } = this;
    for (let i = 0; i < NC; i++) if (deep[i] < 0) deep[i] = Math.min(0, deep[i] + (0.8 - 22 * deep[i]) * h);
    const { contact, contacts } = t;
    let trunk = 0;
    const s = this.solid;
    let fx = 0, fz = 0;
    for (let c = 0; c < contacts; c++) {
      const i = this.source[c], o = c * 12, n = this.placeOf(i) * 4;
      const f = c < first ? contact[o + 9] * this.plane[n] + contact[o + 10] * this.plane[n + 1] + contact[o + 11] * this.plane[n + 2] : Math.sqrt(contact[o + 9] ** 2 + contact[o + 11] ** 2);
      load[i] += f;
      if (this.touch.length) {
        this.point(i, this.tmp);
        this.touch.set(this.tmp.subarray(0, 3), c * 3);
      }
      if (i <= P_HEAD) trunk += f;
      if (c >= first) {
        this.knock[i] += f;
        fx += contact[o + 9];
        fz += contact[o + 11];
      }
    }
    this.jolt += (trunk - this.jolt) * Math.min(1, h / 0.02);
    if (s.kind !== Solid.none) {
      /* Whoever was hit slides on the snow too. */
      const go = s.im > 0 ? Math.max(0, 1 - (4 * h) / Math.max(0.1, Math.sqrt(s.vx * s.vx + s.vz * s.vz))) : 1;
      s.vx *= go;
      s.vz *= go;
      s.vx -= fx * s.im * h;
      s.vz -= fz * s.im * h;
      s.x += s.vx * h;
      s.z += s.vz * h;
      s.left -= h;
      if (s.left < 0) s.kind = Solid.none;
    }
    this.muscleWork(h);
    for (let i = 0; i < 2; i++) if (this.on[i]) this.binding(i, h);
  }

  /** Drag of the air on every segment. */
  private aloft(): void {
    const t = this.tree, { x, v, origin, root, at, force } = t;
    const vx = v[0], vy = v[1], vz = v[2];
    if (this.free || vx * vx + vy * vy + vz * vz < 9) return;
    for (let i = 0; i < NB; i++) {
      const k = i * 3, z = root[i] * 3, s = Math.sqrt(v[k] * v[k] + v[k + 1] * v[k + 1] + v[k + 2] * v[k + 2]), c = 0.5 * RHO * AREA[i] * s;
      at[0] = x[k] - origin[z];
      at[1] = x[k + 1] - origin[z + 1];
      at[2] = x[k + 2] - origin[z + 2];
      force[0] = -c * v[k];
      force[1] = -c * v[k + 1];
      force[2] = -c * v[k + 2];
      t.push(i);
    }
  }

  /** Every row of a net brakes the parts that are in it; the joints pull the rest of the body along. */
  private caught(g: Mesh, h: number): void {
    const t = this.tree, { x, v, mass, origin, root, at, force } = t, { cb, sunk, part, tmp: p } = this;
    for (let r = 0; r < g.rows; r++) {
      sunk.fill(-9);
      let most = 0;
      for (let i = 0; i < NC; i++) {
        const b = cb[i];
        if (b >= POLE) continue;
        this.point(i, p);
        if (p[1] > g.top) continue;
        const d = (i < NS ? SPHERES[i * STRIDE + 4] : 0.02) - (p[0] - g.x) * g.nx - (p[2] - g.z) * g.nz - r * g.gap;
        if (d > sunk[b]) sunk[b] = d;
        /* Hands and skis reach far ahead without carrying the load. */
        if (d > most && (b < ARM || (b >= THIGH && b < SKI))) most = d;
      }
      const f = netForce(g.law, most, g.depth[r]);
      g.now[r] = most;
      g.load[r] = f;
      if (most > g.depth[r]) g.depth[r] = most;
      if (f <= 0) continue;
      let m = 0;
      for (let b = 0; b < POLE; b++) {
        part[b] = clamp((sunk[b] - most + 0.7) / 0.35, 0, 1);
        m += part[b] * mass[b];
      }
      for (let b = 0; b < POLE; b++) {
        if (part[b] <= 0) continue;
        const k = b * 3, z = root[b] * 3, vn = v[k] * g.nx + v[k + 2] * g.nz;
        const push = Math.max(0, Math.min((part[b] * f * h) / m, 0.5 - vn)), rub = push * g.law.mu * (b >= SKI ? 2.5 : 1);
        const side = clamp(v[k + 2] * g.nx - v[k] * g.nz, -rub, rub), c = mass[b] / h;
        force[0] = c * (g.nx * push + g.nz * side);
        force[1] = -c * clamp(v[k + 1], -rub * 0.5, rub * 0.5);
        force[2] = c * (g.nz * push - g.nx * side);
        at[0] = x[k] - origin[z];
        at[1] = x[k + 1] - origin[z + 1];
        at[2] = x[k + 2] - origin[z + 2];
        t.push(b);
      }
    }
  }
  private readonly sunk = new Float64Array(NB);
  private readonly part = new Float64Array(NB);

  /** Muscles, tissue and end stops. */
  private joints(h: number): void {
    const t = this.tree, { q, w, rot: R, torque, slope } = t, { aim, kp, kd, strength, range, loose, t4: a } = this;
    for (let j = 1; j < NB; j++) {
      const p = t.parent[j];
      if (p < 0) continue;
      const k = j * 3, s = j * 6, u = p * 9, d = j * 9, y = p * 3;
      const wx = w[k] - w[y], wy = w[k + 1] - w[y + 1], wz = w[k + 2] - w[y + 2], more = loose[j];
      let tx = 0, ty = 0, tz = 0;
      if (more > 0) loose[j] = Math.max(0, more - 8 * h);
      if (j >= SKI && j < POLE) {
        /* Boot shaft and binding */
        mul(a, 0, q, p, this.boots, j - SKI);
        mul(a, 1, a, 0, q, j, 1);
        this.error(j, a);
        /* The plastic shaft gives back only a part of the work, or the skier would bounce off the boots. */
        const out = a[4] * wx + a[5] * wy + a[6] * wz, bent = Math.sqrt(a[4] * a[4] + a[5] * a[5] + a[6] * a[6]);
        const c = CUFF_DAMP + h * CUFF, f = CUFF * (1 - 0.65 * smooth(-out / (bent * 0.6 + 1e-6)));
        torque[k] = -f * a[4] - c * wx;
        torque[k + 1] = -f * a[5] - c * wy;
        torque[k + 2] = -f * a[6] - c * wz;
        slope[s] = slope[s + 3] = slope[s + 5] = c;
        continue;
      }
      if ((j >= FORE && j < THIGH) || (j >= SHANK && j < SKI)) {
        /* Hinge: flexion about X of the upper bone, twist about Y of the lower one, the third axis is stiff. */
        const X0 = R[u], X1 = R[u + 1], X2 = R[u + 2], Y0 = R[d + 3], Y1 = R[d + 4], Y2 = R[d + 5];
        let N0 = X1 * Y2 - X2 * Y1, N1 = X2 * Y0 - X0 * Y2, N2 = X0 * Y1 - X1 * Y0;
        const l = 1 / Math.sqrt(N0 * N0 + N1 * N1 + N2 * N2);
        N0 *= l;
        N1 *= l;
        N2 *= l;
        const cy = Y0 * R[u + 3] + Y1 * R[u + 4] + Y2 * R[u + 5], cz = Y0 * R[u + 6] + Y1 * R[u + 7] + Y2 * R[u + 8];
        const flex = Math.atan2(cz, cy), side = Math.asin(clamp(X0 * Y0 + X1 * Y1 + X2 * Y2, -1, 1));
        /* X of the lower bone against X of the upper one made square to Y */
        const bx = R[d], by = R[d + 1], bz = R[d + 2];
        const twist = Math.atan2(-(bx * N0 + by * N1 + bz * N2), bx * (Y1 * N2 - Y2 * N1) + by * (Y2 * N0 - Y0 * N2) + bz * (Y0 * N1 - Y1 * N0));
        const knee = j >= SHANK;
        const wf = wx * X0 + wy * X1 + wz * X2, wt = wx * Y0 + wy * Y1 + wz * Y2, wn = wx * N0 + wy * N1 + wz * N2;
        /* flexion */
        let pull = kp[j], give = kd[j];
        const err = flex - this.bend[j], m = Math.abs(pull * err + give * wf);
        if (m > strength[j]) {
          pull *= strength[j] / m;
          give *= strength[j] / m;
        }
        this.gain[j * 2] = pull;
        this.gain[j * 2 + 1] = give + h * pull;
        this.slack[k] = err;
        let c1 = give + h * pull + LIMP_DAMP[j], f1 = -pull * err - c1 * wf;
        const lo = range[k] - more + CUSHION - flex, hi = flex - range[k + 1] - more + CUSHION, e = lo > 0 ? -lo : hi > 0 ? hi : 0;
        if (e !== 0) {
          const x = Math.abs(e), f = this.stop(j, x), c = STOP_DAMP[j] * Math.min(1, x / CUSHION) + h * this.steep;
          c1 += c;
          f1 -= Math.sign(e) * f + c * wf;
        }
        /* twist: the forearm rolls freely, the knee gives a little */
        const out = Math.abs(twist) - range[k + 2] - more;
        const k2 = out > 0 ? STOP[j] * 0.5 : knee ? 130 : 0.5 * pull * 0.3, c2 = (knee ? 6 : 0.35) + (out > 0 ? 3 : 0) + h * k2;
        const f2 = -k2 * (out > 0 ? Math.sign(twist) * out : twist) - c2 * wt - (out > 0 && knee ? 130 * range[k + 2] * Math.sign(twist) : 0);
        const c3 = 40 + h * 9000, f3 = 9000 * side - c3 * wn;
        tx = f1 * X0 + f2 * Y0 + f3 * N0;
        ty = f1 * X1 + f2 * Y1 + f3 * N1;
        tz = f1 * X2 + f2 * Y2 + f3 * N2;
        slope[s] = c1 * X0 * X0 + c2 * Y0 * Y0 + c3 * N0 * N0;
        slope[s + 1] = c1 * X0 * X1 + c2 * Y0 * Y1 + c3 * N0 * N1;
        slope[s + 2] = c1 * X0 * X2 + c2 * Y0 * Y2 + c3 * N0 * N2;
        slope[s + 3] = c1 * X1 * X1 + c2 * Y1 * Y1 + c3 * N1 * N1;
        slope[s + 4] = c1 * X1 * X2 + c2 * Y1 * Y2 + c3 * N1 * N2;
        slope[s + 5] = c1 * X2 * X2 + c2 * Y2 * Y2 + c3 * N2 * N2;
        torque[k] = tx;
        torque[k + 1] = ty;
        torque[k + 2] = tz;
        continue;
      }
      /* Ball joint: muscle towards the aim */
      mul(a, 0, q, p, aim, j);
      mul(a, 1, a, 0, q, j, 1);
      this.error(j, a);
      const ex = a[4], ey = a[5], ez = a[6];
      let pull = kp[j], give = kd[j];
      {
        const mx = pull * ex + give * wx, my = pull * ey + give * wy, mz = pull * ez + give * wz, m = Math.sqrt(mx * mx + my * my + mz * mz);
        if (m > strength[j]) {
          pull *= strength[j] / m;
          give *= strength[j] / m;
        }
      }
      this.gain[j * 2] = pull;
      this.gain[j * 2 + 1] = give + h * pull;
      this.slack[k] = ex;
      this.slack[k + 1] = ey;
      this.slack[k + 2] = ez;
      const c = give + h * pull + LIMP_DAMP[j];
      tx = -pull * ex - c * wx;
      ty = -pull * ey - c * wy;
      tz = -pull * ez - c * wz;
      slope[s] = slope[s + 3] = slope[s + 5] = c;
      this.ease[j] = 0;
      if (TURNING[j]) {
        const nx = R[d + 3], ny = R[d + 4], nz = R[d + 5], e = ex * nx + ey * ny + ez * nz, o = wx * nx + wy * ny + wz * nz;
        const m = Math.abs(pull * e + give * o), top = TURNING[j] * strength[j];
        if (m > top) {
          const less = 1 - top / m, b = less * (give + h * pull), back = less * pull * e + b * o;
          this.ease[j] = less;
          tx += back * nx;
          ty += back * ny;
          tz += back * nz;
          slope[s] -= b * nx * nx;
          slope[s + 1] -= b * nx * ny;
          slope[s + 2] -= b * nx * nz;
          slope[s + 3] -= b * ny * ny;
          slope[s + 4] -= b * ny * nz;
          slope[s + 5] -= b * nz * nz;
        }
      }

      /* End stops: swing out of the middle position and twist about the bone */
      mul(a, 0, q, p, this.mid, j);
      mul(a, 1, a, 0, q, j, -1);
      const g = a[7] < 0 ? -1 : 1, qx = a[4] * g, qy = a[5] * g, qz = a[6] * g, qw = a[7] * g;
      const l = 1 / Math.max(1e-6, Math.sqrt(qy * qy + qw * qw)), hy = qy * l, hw = qw * l;
      const sx = qx * hw + qz * hy, sz = qz * hw - qx * hy, n = Math.sqrt(sx * sx + sz * sz);
      if (n > 1e-6) {
        const swing = 2 * Math.atan2(n, qw * hw + qy * hy), ax = (sx / n) * swing, az = (sz / n) * swing;
        const over = Math.sqrt((ax / (range[k] + more)) ** 2 + (az / (range[k + 1] + more)) ** 2), x = swing * (1 - 1 / over) + CUSHION;
        if (x > 0) {
          const f = this.stop(j, x), st = this.steep;
          const ux = sx / n, uz = sz / n, A = a[0], B = a[1], C = a[2], W = a[3];
          /* (ux, 0, uz) out of the middle frame */
          const px = 2 * (B * uz), py = 2 * (C * ux - A * uz), pz = 2 * (-B * ux);
          const nx = ux + W * px + (B * pz - C * py), ny = W * py + (C * px - A * pz), nz = uz + W * pz + (A * py - B * px);
          const cc = STOP_DAMP[j] * Math.min(1, x / CUSHION) + h * st, m = f + cc * (wx * nx + wy * ny + wz * nz);
          tx -= m * nx;
          ty -= m * ny;
          tz -= m * nz;
          slope[s] += cc * nx * nx;
          slope[s + 1] += cc * nx * ny;
          slope[s + 2] += cc * nx * nz;
          slope[s + 3] += cc * ny * ny;
          slope[s + 4] += cc * ny * nz;
          slope[s + 5] += cc * nz * nz;
        }
      }
      const twist = 2 * Math.atan2(hy, hw), x = Math.abs(twist) - range[k + 2] - more + CUSHION;
      if (x > 0) {
        const f = this.stop(j, x) * Math.sign(twist), st = this.steep;
        const nx = R[d + 3], ny = R[d + 4], nz = R[d + 5];
        const cc = STOP_DAMP[j] * 0.5 * Math.min(1, x / CUSHION) + h * st, m = f + cc * (wx * nx + wy * ny + wz * nz);
        tx -= m * nx;
        ty -= m * ny;
        tz -= m * nz;
        slope[s] += cc * nx * nx;
        slope[s + 1] += cc * nx * ny;
        slope[s + 2] += cc * nx * nz;
        slope[s + 3] += cc * ny * ny;
        slope[s + 4] += cc * ny * nz;
        slope[s + 5] += cc * nz * nz;
      }
      torque[k] = tx;
      torque[k + 1] = ty;
      torque[k + 2] = tz;
    }
  }

  /** Torque of the end stop of joint j, x rad after its cushion begins: ligaments stiffen the more they are stretched. */
  private stop(j: number, x: number): number {
    const k = STOP[j], e = x - CUSHION;
    if (e < 0) {
      this.steep = (k * x) / (3 * CUSHION);
      return (k * x * x) / (6 * CUSHION);
    }
    this.steep = k * (1 + e / 0.04);
    return k * (CUSHION / 6 + e + (e * e) / 0.08);
  }
  /** Stiffness that belongs to the last `stop`, N m/rad. */
  private steep = 0;

  /** Muscle gains in force in this step and the error they work on. */
  private readonly gain = new Float64Array(NB * 2);
  private readonly slack = new Float64Array(NB * 3);
  /** Part of the turning about the bone that the muscle gives up. */
  private readonly ease = new Float64Array(NB);

  /** Rotation vector from the wanted orientation a[0..3] to that of body j, into a[4..6]. */
  private error(j: number, a: Float64Array): void {
    const q = this.tree.q, k = j * 4;
    /* q_j * conj(want) */
    const bx = -a[0], by = -a[1], bz = -a[2], bw = a[3], ax = q[k], ay = q[k + 1], az = q[k + 2], aw = q[k + 3];
    let x = aw * bx + ax * bw + ay * bz - az * by, y = aw * by - ax * bz + ay * bw + az * bx, z = aw * bz + ax * by - ay * bx + az * bw;
    const w = aw * bw - ax * bx - ay * by - az * bz, l = Math.sqrt(x * x + y * y + z * z);
    const f = l < 1e-9 ? 2 : ((w < 0 ? -2 : 2) * Math.atan2(l, Math.abs(w))) / l;
    x *= f;
    y *= f;
    z *= f;
    a[4] = x;
    a[5] = y;
    a[6] = z;
  }

  /** Power and torque of the muscles at the end of the step. */
  private muscleWork(h: number): void {
    const mean = h / 0.01;
    const { w, rot: R, parent } = this.tree, { gain, slack, effort } = this;
    let sum = 0;
    for (let j = 1; j < NB; j++) {
      if (j >= SKI && j < POLE) continue;
      const k = j * 3, p = parent[j] * 3, a = gain[j * 2], b = gain[j * 2 + 1];
      const x = w[k] - w[p], y = w[k + 1] - w[p + 1], z = w[k + 2] - w[p + 2];
      if ((j >= FORE && j < THIGH) || (j >= SHANK && j < SKI)) {
        const u = parent[j] * 9, wf = x * R[u] + y * R[u + 1] + z * R[u + 2], m = -a * slack[k] - b * wf;
        effort[j] += (Math.abs(m) - effort[j]) * mean;
        sum += m * wf;
        continue;
      }
      let mx = -a * slack[k] - b * x, my = -a * slack[k + 1] - b * y, mz = -a * slack[k + 2] - b * z;
      if (this.ease[j]) {
        const d = j * 9 + 3, m = this.ease[j] * (mx * R[d] + my * R[d + 1] + mz * R[d + 2]);
        mx -= m * R[d];
        my -= m * R[d + 1];
        mz -= m * R[d + 2];
      }
      effort[j] += (Math.sqrt(mx * mx + my * my + mz * mz) - effort[j]) * mean;
      sum += mx * x + my * y + mz * z;
    }
    this.power = sum;
  }

  /** Opens the binding when the torque stays too high. */
  private binding(i: number, h: number): void {
    const { torque: T, rot: R, parent } = this.tree, j = SKI + i, k = j * 3, o = j * 9, { strain, turn } = this;
    const bend = T[k] * R[o] + T[k + 1] * R[o + 1] + T[k + 2] * R[o + 2], twist = T[k] * R[o + 3] + T[k + 1] * R[o + 4] + T[k + 2] * R[o + 5];
    strain[i] += (bend - strain[i]) * (h / KNOCK);
    turn[i] += (twist - turn[i]) * (h / KNOCK);
    if (strain[i] > -RELEASE_BEND && strain[i] < RELEASE_BACK && Math.abs(turn[i]) < RELEASE_TWIST) return;
    this.on[i] = false;
    parent[j] = -1;
    const p = OWN_BOOT + i;
    this.closest(j, SHANK + i);
    this.gap[p] = Math.min(CAPSULE[j * 7 + 6] + CAPSULE[(SHANK + i) * 7 + 6], this.seg[6]);
    mul(this.lost, i, this.tree.q, SHANK + i, this.tree.q, j, -1);
  }
  /** Ski i was in the hand or on the shoulder: it falls on its own from `o` on in p, relative to `c`, laid out as BodyShape.skis. */
  unload(i: number, p: ArrayLike<number>, o: number, c: V3): void {
    const { x, q, parent } = this.tree, j = SKI + i, k = j * 3;
    mul(this.lost, i, q, SHANK + i, q, j, -1);
    this.on[i] = false;
    parent[j] = -1;
    toQuat(p, o + 3, q, j);
    x[k] = c.x + p[o] + p[o + 6] * 0.015;
    x[k + 1] = c.y + p[o + 1] + p[o + 7] * 0.015;
    x[k + 2] = c.z + p[o + 2] + p[o + 8] * 0.015;
    this.tree.axes();
    const n = OWN_BOOT + i;
    this.closest(j, SHANK + i);
    this.gap[n] = Math.min(CAPSULE[j * 7 + 6] + CAPSULE[(SHANK + i) * 7 + 6], this.seg[6]);
  }

  /** Boot in the frame of the shank from the moment its ski was lost. */
  readonly lost = new Float64Array(8);

  /** Snow under every contact point: it gives, packs down and does not spring back. */
  private snowContacts(h: number): void {
    const t = this.tree, { x, v, w, rot: R, origin, root, at, damp, force } = t;
    const { cb, cl, plane, pit, deep, dig, on, snow } = this;
    const wild = 1 - snow.groomed, loose = snow.loose * 0.8, dense = snow.density;
    const soft = softness(snow), firm = snowPush(snow, 0), most = Math.max(0.05, 1 - dense / COMPACT_DENSITY);
    for (let i = 0; i < NC; i++) {
      const b = cb[i], k = b * 3, r = b * 9, o = i * 3;
      const n = (i < NS ? PLACE_OF[i] : i < P_SKI ? 7 + (i - NS >= NSOLE ? 1 : 0) : 9 + (i - P_SKI >= EDGES ? 2 : 0) + ((i - P_SKI) % EDGES >= 4 ? 1 : 0)) * 4;
      const nx = plane[n], ny = plane[n + 1], nz = plane[n + 2];
      const far = nx * x[k] + ny * x[k + 1] + nz * x[k + 2] - plane[n + 3];
      if (far > 1.3) continue;
      const lx = R[r] * cl[o] + R[r + 3] * cl[o + 1] + R[r + 6] * cl[o + 2], ly = R[r + 1] * cl[o] + R[r + 4] * cl[o + 1] + R[r + 7] * cl[o + 2];
      const lz = R[r + 2] * cl[o] + R[r + 5] * cl[o + 1] + R[r + 8] * cl[o + 2];
      const sphere = i < NS, e = i * STRIDE, rad = sphere ? SPHERES[e + 4] : i < P_SKI ? 0.025 : 0;
      const d = rad - far - nx * lx - ny * ly - nz * lz + deep[i];
      if (d <= 0) {
        pit[i] = 0;
        if (deep[i] < 0) deep[i] = Math.min(0, deep[i] - d);
        continue;
      }
      const rx = lx - nx * rad, ry = ly - ny * rad, rz = lz - nz * rad;
      const ux = v[k] + w[k + 1] * rz - w[k + 2] * ry, uy = v[k + 1] + w[k + 2] * rx - w[k] * rz, uz = v[k + 2] + w[k] * ry - w[k + 1] * rx;
      const un = ux * nx + uy * ny + uz * nz;
      const sx = ux - un * nx, sy = uy - un * ny, sz = uz - un * nz, slip = Math.sqrt(sx * sx + sy * sy + sz * sz);
      const stuff = sphere ? SPHERES[e + 7] : i < P_SKI ? BOOT : -1;
      const hard = sphere ? SPHERES[e + 5] : i < P_SKI ? 3e4 : 4.5e4, m = sphere ? SPHERES[e + 6] : i < P_SKI ? 5 : 2;

      /* Loose snow first, then the packed base */
      const wide = sphere ? rad * rad * 3 : i < P_SKI ? 0.006 : 0.03;
      const top = d < loose ? d : loose, ks = (wide * dense * 260 + 60) * (stuff === POLETIP ? 0.15 : 1), base = d - loose;
      let k1 = ks, f = ks * top;
      if (base > 0) {
        /* It gets harder the more it is packed. */
        f += hard * base * (1 + base / 0.034);
        k1 = hard * (1 + base / 0.017);
      }
      /* Packed snow gives back a fifth of the work. */
      const back = k1 * 5, lift = back * (d - pit[i]);
      if (lift < f) {
        f = Math.max(0, lift);
        k1 = back;
      } else pit[i] = Math.max(0, d - f / back);
      pit[i] *= Math.max(0, 1 - (slip * h) / 0.12);
      const crush = un < 0 ? (base > 0 ? 0.9 * Math.sqrt(hard * m) : 0) + wide * dense * (3 + 2.2 * -un) : 0.05 * Math.sqrt(hard * m) * (base > 0 ? 1 : 0.1);
      const cn = crush + h * k1, N = f - cn * un;
      if (N <= 0) continue;
      const load = N / (1 + (h * cn) / m);

      force[0] = N * nx;
      force[1] = N * ny;
      force[2] = N * nz;
      let ca: number;
      if (stuff >= 0) {
        const a = dig[b];
        let mu = MU[stuff] + wild * MU_SOFT;
        /* Fingers claw only as deep as they can hold. */
        mu += (Math.max(mu, MU_DIG[stuff]) - mu) * (stuff === GLOVE && load > CLAW ? (a * CLAW) / load : a);
        ca = (mu * load) / Math.max(slip, 0.04);
        if (wild > 0.05) {
          /* Ploughing: the snow in front has to be crushed and thrown aside as deep as the weight presses the part in. */
          const q = load / wide, sunk = Math.min(Math.max(top, loose * Math.min(q / (soft + q / most), 0.86 * most)), 2 * rad);
          ca += (wild * PLOUGH * sunk * 2 * rad * (firm + dense * slip * slip)) / Math.max(slip, 0.04);
        }
        damp[0] = ca + (cn - ca) * nx * nx;
        damp[1] = (cn - ca) * nx * ny;
        damp[2] = (cn - ca) * nx * nz;
        damp[3] = ca + (cn - ca) * ny * ny;
        damp[4] = (cn - ca) * ny * nz;
        damp[5] = ca + (cn - ca) * nz * nz;
        force[0] -= ca * sx;
        force[1] -= ca * sy;
        force[2] -= ca * sz;
      } else {
        /* A ski glides along its axis and scrapes across it; a tip or tail that points into the snow digs in. */
        const s = b - SKI, zx = -R[r + 6], zy = -R[r + 7], zz = -R[r + 8], tip = zx * nx + zy * ny + zz * nz;
        let fx = zx - tip * nx, fy = zy - tip * ny, fz = zz - tip * nz;
        const l = Math.sqrt(fx * fx + fy * fy + fz * fz);
        if (l < 1e-3) continue;
        fx /= l;
        fy /= l;
        fz /= l;
        const qx = fy * nz - fz * ny, qy = fz * nx - fx * nz, qz = fx * ny - fy * nx;
        const released = !on[s], steep = clamp((Math.abs(tip) - 0.2) * 1.6, 0, 0.8);
        const along = released ? MU_BRAKE : MU_GLIDE + steep + SKEW * this.skew;
        const across = released ? MU_BRAKE : (MU_EDGE + (MU_SCRAPE - MU_EDGE) * this.skew) * (this.biteLeft > 0 ? this.bite : 1) + wild * MU_SOFT;
        const va = sx * fx + sy * fy + sz * fz;
        let vc = sx * qx + sy * qy + sz * qz;
        if (this.hook !== 0 && this.biteLeft > 0 && !released && (i - P_SKI) % EDGES < 2) vc -= this.hook * 0.6 * va;
        const g = load / Math.sqrt((along * va) ** 2 + (across * vc) ** 2 + (along * 0.04) ** 2), c1 = along * along * g, c2 = across * across * g;
        ca = c1;
        force[0] -= c1 * va * fx + c2 * vc * qx;
        force[1] -= c1 * va * fy + c2 * vc * qy;
        force[2] -= c1 * va * fz + c2 * vc * qz;
        damp[0] = cn * nx * nx + c1 * fx * fx + c2 * qx * qx;
        damp[1] = cn * nx * ny + c1 * fx * fy + c2 * qx * qy;
        damp[2] = cn * nx * nz + c1 * fx * fz + c2 * qx * qz;
        damp[3] = cn * ny * ny + c1 * fy * fy + c2 * qy * qy;
        damp[4] = cn * ny * nz + c1 * fy * fz + c2 * qy * qz;
        damp[5] = cn * nz * nz + c1 * fz * fz + c2 * qz * qz;
      }
      const z = root[b] * 3;
      at[0] = x[k] - origin[z] + rx;
      at[1] = x[k + 1] - origin[z + 1] + ry;
      at[2] = x[k + 2] - origin[z + 2] + rz;
      this.source[t.press(b, h)] = i;
    }
  }

  /** Contact with the tree, wall, net or person. */
  private bump(h: number): void {
    const { cb, cl, solid: s } = this, { rot: R } = this.tree;
    for (let i = 0; i < NS; i++) {
      const stuff = SPHERES[i * STRIDE + 7];
      if (stuff === POLETIP && s.kind !== Solid.trunk) continue;
      const b = cb[i], r = b * 9, o = i * 3;
      const rx = R[r] * cl[o] + R[r + 3] * cl[o + 1] + R[r + 6] * cl[o + 2], ry = R[r + 1] * cl[o] + R[r + 4] * cl[o + 1] + R[r + 7] * cl[o + 2];
      const rz = R[r + 2] * cl[o] + R[r + 5] * cl[o + 1] + R[r + 8] * cl[o + 2];
      this.knockAt(i, b, rx, ry, rz, SPHERES[i * STRIDE + 4], SPHERES[i * STRIDE + 6], stuff === POLETIP ? 0.04 : SPHERES[i * STRIDE + 6] / 14, h);
    }
    if (s.kind !== Solid.trunk || s.r > 1) return;
    /* A ski touches a trunk at the place where it passes closest. */
    for (let i = 0; i < 2; i++) {
      const b = SKI + i, z = this.passing(b);
      this.knockAt(P_SKI + i * EDGES + 2, b, R[b * 9 + 6] * z, R[b * 9 + 7] * z, R[b * 9 + 8] * z, 0.05, 2, 0.2, h);
    }
  }

  /** Place along ski b, m behind its middle, that is closest to the axis of the obstacle. */
  private passing(b: number): number {
    const { x, rot: R } = this.tree, s = this.solid, ax = R[b * 9 + 6], az = R[b * 9 + 8];
    return clamp(((s.x - x[b * 3]) * ax + (s.z - x[b * 3 + 2]) * az) / Math.max(0.05, ax * ax + az * az), -this.skiEnds[0], this.skiEnds[1]);
  }

  /** Distance of a point from the surface of the obstacle; the direction away from it stays in `off`. */
  private clear(px: number, pz: number): number {
    const s = this.solid, o = this.off;
    if (s.kind === Solid.net) {
      o[0] = s.nx;
      o[1] = s.nz;
      return (px - s.x) * s.nx + (pz - s.z) * s.nz;
    }
    const nx = px - s.x, nz = pz - s.z, l = Math.sqrt(nx * nx + nz * nz) || 1e-6;
    o[0] = nx / l;
    o[1] = nz / l;
    return l - s.r;
  }
  private readonly off = new Float64Array(2);

  /** Contact i of body b at the offset r from its centre with the obstacle: radius, effective mass, share of the stiffness. */
  private knockAt(i: number, b: number, rx: number, ry: number, rz: number, rad: number, mass: number, light: number, h: number): void {
    const t = this.tree, { x, v, w, origin, root, at, damp, force } = t, { inside, solid: s, off } = this, net = s.kind === Solid.net, k = b * 3;
    const d = rad - this.clear(x[k] + rx, x[k + 2] + rz), nx = off[0], nz = off[1];
    if (d <= 0) inside[i] = 0;
    if (d <= 0 || inside[i] < 0) return;
    const ux = v[k] + w[k + 1] * rz - w[k + 2] * ry - s.vx, uy = v[k + 1] + w[k + 2] * rx - w[k] * rz, uz = v[k + 2] + w[k] * ry - w[k + 1] * rx - s.vz;
    const un = ux * nx + uz * nz, part = net ? 1 : Math.min(1, light), stiff = s.k * part;
    /* A body that is squeezed gives back little, a trunk throws it back more than another person does. */
    const cn = s.c * part * (un < 0 ? 1 + (s.kind === Solid.trunk ? 0.12 : 0.5) * -un : 0.3) + h * stiff;
    const N = stiff * d * (un > 0 ? (net ? 0.35 : s.kind === Solid.trunk ? 0.75 : 0.12) : 1) - cn * un;
    if (N <= 0) return;
    const sx = ux - un * nx, sz = uz - un * nz, slip = Math.sqrt(sx * sx + uy * uy + sz * sz);
    const ca = ((net ? 0.7 : 0.3) * N) / (1 + (h * cn) / mass) / Math.max(slip, 0.05);
    force[0] = N * nx - ca * sx;
    force[1] = -ca * uy;
    force[2] = N * nz - ca * sz;
    damp[0] = ca + (cn - ca) * nx * nx;
    damp[1] = 0;
    damp[2] = (cn - ca) * nx * nz;
    damp[3] = ca;
    damp[4] = 0;
    damp[5] = ca + (cn - ca) * nz * nz;
    const z = root[b] * 3;
    at[0] = x[k] - origin[z] + rx;
    at[1] = x[k + 1] - origin[z + 1] + ry;
    at[2] = x[k + 2] - origin[z + 2] + rz;
    this.source[t.press(b, h)] = i;
  }

  /** Segments push each other away with equal and opposite forces. */
  private apart(): void {
    const t = this.tree, { x, v, w, origin, root, at, force } = t, { gap } = this;
    for (let i = 0; i < NP; i++) {
      const a = PAIRS[i * 2], b = PAIRS[i * 2 + 1], ka = a * 3, kb = b * 3;
      if (i >= OWN_BOOT && this.on[i - OWN_BOOT]) continue;
      const full = CAPSULE[a * 7 + 6] + CAPSULE[b * 7 + 6];
      const ex = x[ka] - x[kb], ey = x[ka + 1] - x[kb + 1], ez = x[ka + 2] - x[kb + 2], reach = REACH[a] + REACH[b] + full;
      if (ex * ex + ey * ey + ez * ez > reach * reach) continue;
      this.closest(a, b);
      const d = this.seg[6];
      if (d >= gap[i]) {
        if (gap[i] < full) gap[i] = Math.min(full, d);
        continue;
      }
      if (gap[i] < full) gap[i] = Math.min(full, gap[i] + 0.0008);
      if (d < 1e-5) continue;
      const c = this.t4, nx = c[0] / d, ny = c[1] / d, nz = c[2] / d;
      const px = this.seg[0], py = this.seg[1], pz = this.seg[2], qx = this.seg[3], qy = this.seg[4], qz = this.seg[5];
      const ax = px - x[ka], ay = py - x[ka + 1], az = pz - x[ka + 2], bx = qx - x[kb], by = qy - x[kb + 1], bz = qz - x[kb + 2];
      /* closing speed, normal from a to b */
      const ux = v[ka] + w[ka + 1] * az - w[ka + 2] * ay - (v[kb] + w[kb + 1] * bz - w[kb + 2] * by);
      const uy = v[ka + 1] + w[ka + 2] * ax - w[ka] * az - (v[kb + 1] + w[kb + 2] * bx - w[kb] * bz);
      const uz = v[ka + 2] + w[ka] * ay - w[ka + 1] * ax - (v[kb + 2] + w[kb] * by - w[kb + 1] * bx);
      const un = ux * nx + uy * ny + uz * nz, light = a >= POLE;
      const x0 = gap[i] - d, k = light ? 6500 * (1 + x0 / 0.009) : a >= SKI ? 1e4 * (1 + x0 / 0.006) : 3e4 * (1 + x0 / 0.016), f = k * x0 * (un > 0 ? 1 : 0.3) + (un > 0 ? (light ? 20 : 160) * un : 0);
      const za = root[a] * 3, zb = root[b] * 3;
      force[0] = -f * nx;
      force[1] = -f * ny;
      force[2] = -f * nz;
      /* The same point for both, so that the pair of forces carries no torque */
      const mx = (px + qx) / 2, my = (py + qy) / 2, mz = (pz + qz) / 2;
      at[0] = mx - origin[za];
      at[1] = my - origin[za + 1];
      at[2] = mz - origin[za + 2];
      t.push(a);
      force[0] = f * nx;
      force[1] = f * ny;
      force[2] = f * nz;
      at[0] = mx - origin[zb];
      at[1] = my - origin[zb + 1];
      at[2] = mz - origin[zb + 2];
      t.push(b);
    }
  }
  private readonly seg = new Float64Array(7);

  /** Where the axes of two capsules come closest: the two points and their distance in `seg`, b - a in `t4`. */
  private closest(a: number, b: number): void {
    const { x, rot: R } = this.tree, c = this.cap, ra = a * 9, rb = b * 9, u = a * 6, w = b * 6, ka = a * 3, kb = b * 3;
    const ax = x[ka] + R[ra] * c[u] + R[ra + 3] * c[u + 1] + R[ra + 6] * c[u + 2], ay = x[ka + 1] + R[ra + 1] * c[u] + R[ra + 4] * c[u + 1] + R[ra + 7] * c[u + 2];
    const az = x[ka + 2] + R[ra + 2] * c[u] + R[ra + 5] * c[u + 1] + R[ra + 8] * c[u + 2];
    const e0 = c[u + 3] - c[u], e1 = c[u + 4] - c[u + 1], e2 = c[u + 5] - c[u + 2];
    const dx = R[ra] * e0 + R[ra + 3] * e1 + R[ra + 6] * e2, dy = R[ra + 1] * e0 + R[ra + 4] * e1 + R[ra + 7] * e2, dz = R[ra + 2] * e0 + R[ra + 5] * e1 + R[ra + 8] * e2;
    const bx = x[kb] + R[rb] * c[w] + R[rb + 3] * c[w + 1] + R[rb + 6] * c[w + 2], by = x[kb + 1] + R[rb + 1] * c[w] + R[rb + 4] * c[w + 1] + R[rb + 7] * c[w + 2];
    const bz = x[kb + 2] + R[rb + 2] * c[w] + R[rb + 5] * c[w + 1] + R[rb + 8] * c[w + 2];
    const f0 = c[w + 3] - c[w], f1 = c[w + 4] - c[w + 1], f2 = c[w + 5] - c[w + 2];
    const ex = R[rb] * f0 + R[rb + 3] * f1 + R[rb + 6] * f2, ey = R[rb + 1] * f0 + R[rb + 4] * f1 + R[rb + 7] * f2, ez = R[rb + 2] * f0 + R[rb + 5] * f1 + R[rb + 8] * f2;
    const rx = ax - bx, ry = ay - by, rz = az - bz;
    const A = dx * dx + dy * dy + dz * dz + 1e-9, E = ex * ex + ey * ey + ez * ez + 1e-9;
    const F = ex * rx + ey * ry + ez * rz, C = dx * rx + dy * ry + dz * rz, B = dx * ex + dy * ey + dz * ez, den = A * E - B * B;
    let s = den > 1e-7 * A * E ? clamp((B * F - C * E) / den, 0, 1) : 0.5, t = (B * s + F) / E;
    if (t < 0) {
      t = 0;
      s = clamp(-C / A, 0, 1);
    } else if (t > 1) {
      t = 1;
      s = clamp((B - C) / A, 0, 1);
    }
    const g = this.seg, o = this.t4;
    g[0] = ax + dx * s;
    g[1] = ay + dy * s;
    g[2] = az + dz * s;
    g[3] = bx + ex * t;
    g[4] = by + ey * t;
    g[5] = bz + ez * t;
    o[0] = g[3] - g[0];
    o[1] = g[4] - g[1];
    o[2] = g[5] - g[2];
    g[6] = Math.sqrt(o[0] * o[0] + o[1] * o[1] + o[2] * o[2]);
  }

  /* ------------------------------------------------------------------ for checks */

  /** Bend of the elbow or knee j, rad. */
  flex(j: number): number {
    const R = this.tree.rot, u = PARENT[j] * 9, d = j * 9;
    return Math.atan2(R[d + 3] * R[u + 6] + R[d + 4] * R[u + 7] + R[d + 5] * R[u + 8], R[d + 3] * R[u + 3] + R[d + 4] * R[u + 4] + R[d + 5] * R[u + 5]);
  }

  /** Brings the aim of ball joint j, number `at` in `want`, into the range of the joint. */
  within(want: Float64Array, j: number, at = j): void {
    const { mid, range, t4: a } = this, k = j * 3;
    mul(a, 1, mid, j, want, at, -1);
    const g = a[7] < 0 ? -1 : 1, x = a[4] * g, y = a[5] * g, z = a[6] * g, w = a[7] * g;
    const l = 1 / Math.max(1e-6, Math.sqrt(y * y + w * w)), hy = y * l, hw = w * l, sx = x * hw + z * hy, sz = z * hw - x * hy, n = Math.sqrt(sx * sx + sz * sz);
    const limit = 0.94, top = range[k + 2] * limit;
    let swing = 2 * Math.atan2(n, w * hw + y * hy);
    const twist = 2 * Math.atan2(hy, hw), over = n > 1e-6 ? Math.sqrt((((sx / n) * swing) / range[k]) ** 2 + (((sz / n) * swing) / range[k + 1]) ** 2) / limit : 0;
    if (over <= 1 && Math.abs(twist) <= top) return;
    if (over > 1) swing /= over;
    const t = clamp(twist, -top, top) / 2, sn = Math.sin(swing / 2) / Math.max(n, 1e-6), qx = sx * sn, qz = sz * sn, qw = Math.cos(swing / 2), ty = Math.sin(t), tw = Math.cos(t);
    a[4] = qx * tw - qz * ty;
    a[5] = qw * ty;
    a[6] = qz * tw + qx * ty;
    a[7] = qw * tw;
    mul(want, at, mid, j, a, 1);
  }

  /** Largest angle of joint j out of its range, rad; 0 inside. */
  excess(j: number): number {
    const t = this.tree, { q, rot: R } = t, p = t.parent[j], k = j * 3, a = this.t4, { range } = this;
    if (p < 0 || (j >= SKI && j < POLE)) return 0;
    if ((j >= FORE && j < THIGH) || j >= SHANK && j < SKI) {
      const u = p * 9, d = j * 9;
      const cy = R[d + 3] * R[u + 3] + R[d + 4] * R[u + 4] + R[d + 5] * R[u + 5], cz = R[d + 3] * R[u + 6] + R[d + 4] * R[u + 7] + R[d + 5] * R[u + 8];
      const flex = Math.atan2(cz, cy), side = Math.asin(clamp(R[u] * R[d + 3] + R[u + 1] * R[d + 4] + R[u + 2] * R[d + 5], -1, 1));
      return Math.max(0, range[k] - flex, flex - range[k + 1], Math.abs(side));
    }
    mul(a, 0, q, p, this.mid, j);
    mul(a, 1, a, 0, q, j, -1);
    const g = a[7] < 0 ? -1 : 1, x = a[4] * g, y = a[5] * g, z = a[6] * g, w = a[7] * g;
    const l = 1 / Math.max(1e-6, Math.sqrt(y * y + w * w)), hy = y * l, hw = w * l, sx = x * hw + z * hy, sz = z * hw - x * hy, n = Math.sqrt(sx * sx + sz * sz);
    const swing = 2 * Math.atan2(n, w * hw + y * hy), over = n > 1e-6 ? Math.sqrt(((sx / n) * swing / range[k]) ** 2 + ((sz / n) * swing / range[k + 1]) ** 2) : 0;
    return Math.max(0, swing * (1 - 1 / Math.max(over, 1e-6)), Math.abs(2 * Math.atan2(hy, hw)) - range[k + 2]);
  }

  /** Places of the contacts of the last step if a check gives room for them. */
  touch = new Float64Array(0);
  contactBody(c: number): number {
    return this.cb[this.source[c]];
  }

  /** Deepest overlap of two segments beyond what they started with, m; `worst` names them. */
  readonly worst = [0, 0];
  overlap(): number {
    let most = 0;
    for (let i = 0; i < NP; i++) {
      if (i >= OWN_BOOT && this.on[i - OWN_BOOT]) continue;
      this.closest(PAIRS[i * 2], PAIRS[i * 2 + 1]);
      const d = this.gap[i] - this.seg[6];
      if (d <= most) continue;
      most = d;
      this.worst[0] = PAIRS[i * 2];
      this.worst[1] = PAIRS[i * 2 + 1];
    }
    return most;
  }

  /** Depth of contact point i below the snow, m. */
  depth(i: number): number {
    this.point(i, this.tmp);
    return -this.height(i, this.tmp);
  }

  bodyOf(i: number): number {
    return this.cb[i];
  }
}
