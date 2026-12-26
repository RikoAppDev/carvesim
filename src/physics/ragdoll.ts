import { RAGDOLL_POINTS, type BodyShape, type Impact, type SkierState, type SnowSample, type SurfaceSample, type TerrainSampler } from '../core/types';
import { G } from './params';

/*
 * Falling body: 13 rigid bodies (pelvis, chest, head, upper arms, forearms, thighs, shanks with boots, skis) with
 * position-based dynamics of rigid bodies (Müller et al. 2020, "Detailed Rigid Body Simulation with Extended
 * Position Based Dynamics"). Joints have anatomical ranges and a fading muscle tone; the bindings are welds that open.
 *
 * Body frames: X right, Y up along the bone (from the far to the near joint), Z back. A knee bends about -X, an elbow about +X.
 * Points: 0 head, 1 neck, 2 pelvis, 3-5 left shoulder, elbow, hand, 6-8 right, 9-11 left hip, knee, ankle, 12-14 right.
 */

const PELVIS = 0, CHEST = 1, HEAD = 2, ARM = 3, FORE = 5, THIGH = 7, SHANK = 9, SKI = 11;
const NB = 13;
const H = 1 / 480;
const ITER = 2;
/** Substeps between two looks at the terrain. */
const SENSE = 4;
const DEG = Math.PI / 180;

/** Segment masses, kg (de Leva 1996 for 79.6 kg, boots and poles added). Skis come from their preset. */
const MASS = [14.1, 20.5, 5.52, 2.16, 2.16, 1.78, 1.78, 11.27, 11.27, 6.34, 6.34];
/** Principal moments about the X, Y and Z axis of the segment, kg m2. */
const INERTIA = [
  [0.12, 0.11, 0.13], [0.3, 0.2, 0.28], [0.035, 0.03, 0.035], [0.018, 0.007, 0.018], [0.018, 0.007, 0.018],
  [0.022, 0.007, 0.022], [0.022, 0.007, 0.022], [0.22, 0.05, 0.22], [0.22, 0.05, 0.22], [0.16, 0.05, 0.15], [0.16, 0.05, 0.15],
];

/* Proportions of the 1.80 m body, used when nobody draws the skier. */
const L_THIGH = 0.457, L_SHANK = 0.445, L_UPPER = 0.264, L_FORE = 0.265;
const HIP = [0.1096, -0.0068, 0.01], SHOULDER = [0.1992, 0.2445, -0.0732], NECK = [0, 0.3479, -0.0342];
const SPINE_LOW = [0, 0.086, 0.0334], SPINE_HIGH = [0, 0.1339, -0.0046];
/** Joint between the pelvis and the chest body, pelvis frame. */
const WAIST = [0, 0.13, 0.02];
/** Head joint above the neck and the head point above that. */
const SKULL = [0, 0.0959, -0.0297], CROWN = 0.1;
/** Ankle over the running surface and behind the boot centre. */
const ANKLE_UP = 0.152, ANKLE_BACK = 0.074;
const REACH = (L_THIGH + L_SHANK) * 0.995, FOLD = 0.34;

/** Joints: parent and child. 0 spine, 1 neck, 2-3 shoulders, 4-5 elbows, 6-7 hips, 8-9 knees. */
const PARENT = [PELVIS, CHEST, CHEST, CHEST, ARM, ARM + 1, PELVIS, PELVIS, THIGH, THIGH + 1];
const CHILD = [CHEST, HEAD, ARM, ARM + 1, FORE, FORE + 1, THIGH, THIGH + 1, SHANK, SHANK + 1];
const NJ = 10;
/** Point of the skeleton in which each joint lies; the spine has none. */
const HINGE = [0, 0, 0, 0, 1, 1, 0, 0, 1, 1];
/** Ball joints: largest swing out of the middle position and twist about the bone. Hinges: smallest and largest angle. */
const RANGE = [
  38 * DEG, 32 * DEG, 48 * DEG, 65 * DEG, 88 * DEG, 75 * DEG, 88 * DEG, 75 * DEG, 4 * DEG, 145 * DEG, 4 * DEG, 145 * DEG,
  62 * DEG, 38 * DEG, 62 * DEG, 38 * DEG, -138 * DEG, -3 * DEG, -138 * DEG, -3 * DEG,
];
/** Middle position of the ball joints: direction of the child's Y axis in the parent. */
const MIDDLE = [
  0, 0.93, -0.36, 0, 1, 0.1, 0.5, 0.42, 0.72, -0.5, 0.42, 0.72, 0, 0, 0, 0, 0, 0, 0.1, 0.66, 0.74, -0.1, 0.66, 0.74, 0, 0, 0, 0, 0, 0,
];
/** Muscle tone while the skier still fights for balance and later in the slide, N m/rad; joint damping, 1/s. */
const TENSE = [420, 45, 32, 32, 14, 14, 380, 380, 380, 380];
const LOOSE = [55, 10, 6, 6, 3, 3, 28, 28, 18, 18];
const DAMP = [14, 14, 7, 7, 7, 7, 9, 9, 9, 9];

/** Contact spheres of the body: body, x, y, z (from the near joint of the segment), radius. */
const SPHERES = [
  PELVIS, -0.09, 0, 0.015, 0.125, PELVIS, 0.09, 0, 0.015, 0.125, PELVIS, 0, 0.1, 0.03, 0.12,
  CHEST, -0.15, 0.22, -0.02, 0.1, CHEST, 0.15, 0.22, -0.02, 0.1, CHEST, 0, 0.2, 0.0, 0.135, CHEST, 0, 0.03, -0.02, 0.13,
  HEAD, 0, 0.075, -0.012, 0.135,
  ARM, 0, -0.26, 0, 0.055, ARM + 1, 0, -0.26, 0, 0.055, FORE, 0, -0.33, 0, 0.05, FORE + 1, 0, -0.33, 0, 0.05,
  THIGH, 0, -0.2, 0, 0.09, THIGH + 1, 0, -0.2, 0, 0.09, THIGH, 0, -0.45, -0.015, 0.07, THIGH + 1, 0, -0.45, -0.015, 0.07,
  SHANK, 0, -0.2, 0.01, 0.065, SHANK + 1, 0, -0.2, 0.01, 0.065, SHANK, 0, -0.43, 0, 0.055, SHANK + 1, 0, -0.43, 0, 0.055,
];
const NS = SPHERES.length / 5;
/** Boot: toe and heel of the sole, boot frame from the ankle. */
const BOOT = [0, -0.085, -0.2, 0, -0.085, 0.05];
/** Ski: both edges at the shovel, the front, the boot, the rear and the tail. */
const EDGES = 10;
const NC = NS + 4 + 2 * EDGES;
const FIRST_SKI = NS + 4;

/** Capsules that must not run into each other: body, near and far end (y), radius. */
const CAPSULE = [
  PELVIS, 0.02, 0.16, 0.13, CHEST, 0, 0.27, 0.135, HEAD, 0.07, 0.08, 0.125, ARM, 0, -0.26, 0.05, ARM + 1, 0, -0.26, 0.05,
  FORE, 0, -0.34, 0.045, FORE + 1, 0, -0.34, 0.045, THIGH, -0.12, -0.45, 0.075, THIGH + 1, -0.12, -0.45, 0.075,
  SHANK, 0, -0.45, 0.065, SHANK + 1, 0, -0.45, 0.065, SKI, 0, 0, 0.03, SKI + 1, 0, 0, 0.03,
];
const PAIRS = [
  FORE, PELVIS, FORE, CHEST, FORE, HEAD, FORE + 1, PELVIS, FORE + 1, CHEST, FORE + 1, HEAD, THIGH, THIGH + 1, SHANK, SHANK + 1,
  SKI, PELVIS, SKI, CHEST, SKI, HEAD, SKI, THIGH, SKI, THIGH + 1, SKI, SHANK + 1, SKI, FORE, SKI, FORE + 1,
  SKI + 1, PELVIS, SKI + 1, CHEST, SKI + 1, HEAD, SKI + 1, THIGH, SKI + 1, THIGH + 1, SKI + 1, SHANK, SKI + 1, FORE, SKI + 1, FORE + 1,
  SKI, SKI + 1, SKI, SHANK, SKI + 1, SHANK + 1,
];
const NP = PAIRS.length / 2;
const OWN_BOOT = NP - 2;

/* Clothing on groomed and on soft snow, plastic helmet, ski along and across its edge, released ski with its brake. */
const MU_CLOTH = 0.34, MU_SOFT = 0.24, MU_HELMET = 0.22, MU_GLIDE = 0.06, MU_EDGE = 0.5, MU_BRAKE = 0.75;
/** Added to the gliding friction once the skier is down: skis under a sprawled body lie skewed and scrape. */
const SKEW = 0.3;
/** Binding release, N m: falling forwards (heel opens), backwards (the toe piece hardly gives) and twisting. */
const RELEASE_BEND = 225, RELEASE_BACK = 480, RELEASE_TWIST = 75;
/** Stiffness of ankle, boot shaft and binding between shank and ski, N m/rad: a boot gives about 12 degrees before the heel opens. */
const CUFF = 1000;
/** Time over which a binding averages the torque, s: short knocks pass. */
const KNOCK = 0.03;
/** Distance from which a lost ski comes back to its skier, m; far enough to lie behind the follow camera. */
const GLIDE = 6;
/** Power with which the muscles may add to the energy of the fall, W. */
const MUSCLE = 60;
/** Air drag of a lying body, 0.5 rho Cd A, kg/m. */
const AIR = 0.21;

/** Pose of the whole skier, world frame; also the unit in which poses are blended while getting up. */
class Shape {
  readonly p = new Float64Array(RAGDOLL_POINTS * 3);
  readonly f = new Float64Array(45);
  /** Running surface under the boot centre and the ski frame. */
  readonly k = new Float64Array(6);
  readonly kf = new Float64Array(18);
}

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/* Vectors go through these arrays in the inner loops: a fractional number in a module variable or in a call costs an allocation. */
/** Result of the vector helpers below. */
const res = new Float64Array(4);
/** Levers of an impulse on two bodies, its direction and its size. */
const arm = new Float64Array(6), dir = new Float64Array(3), size = new Float64Array(1);

/** Rotates v by quaternion k of q; `s` = -1 rotates back. */
function rot(q: Float64Array, k: number, x: number, y: number, z: number, s = 1): void {
  k *= 4;
  const a = q[k] * s, b = q[k + 1] * s, c = q[k + 2] * s, w = q[k + 3];
  const tx = 2 * (b * z - c * y), ty = 2 * (c * x - a * z), tz = 2 * (a * y - b * x);
  res[0] = x + w * tx + b * tz - c * ty;
  res[1] = y + w * ty + c * tx - a * tz;
  res[2] = z + w * tz + a * ty - b * tx;
}

/** The same for the vector in `res`. */
function turned(q: Float64Array, k: number, s: number): void {
  k *= 4;
  const x = res[0], y = res[1], z = res[2], a = q[k] * s, b = q[k + 1] * s, c = q[k + 2] * s, w = q[k + 3];
  const tx = 2 * (b * z - c * y), ty = 2 * (c * x - a * z), tz = 2 * (a * y - b * x);
  res[0] = x + w * tx + b * tz - c * ty;
  res[1] = y + w * ty + c * tx - a * tz;
  res[2] = z + w * tz + a * ty - b * tx;
}

/** Quaternion `res` = conj(a) * b, or a * b with s = 1. */
function mul(a: Float64Array, i: number, b: Float64Array, j: number, s: number): void {
  i *= 4;
  j *= 4;
  const ax = a[i] * s, ay = a[i + 1] * s, az = a[i + 2] * s, aw = a[i + 3];
  const bx = b[j], by = b[j + 1], bz = b[j + 2], bw = b[j + 3];
  res[0] = aw * bx + ax * bw + ay * bz - az * by;
  res[1] = aw * by - ax * bz + ay * bw + az * bx;
  res[2] = aw * bz + ax * by - ay * bx + az * bw;
  res[3] = aw * bw - ax * bx - ay * by - az * bz;
}

/** World component of the offset `a` in the frame that starts at index o - k of f; `side` mirrors it. */
const part = (f: Float64Array, o: number, a: readonly number[], side: number) => f[o] * a[0] * side + f[o + 3] * a[1] + f[o + 6] * a[2];

/** Basis at offset o of m from Y (kept) and an approximate X. */
function basis(m: Float64Array, o: number, yx: number, yy: number, yz: number, xx: number, xy: number, xz: number): void {
  let l = 1 / (Math.hypot(yx, yy, yz) || 1);
  yx *= l;
  yy *= l;
  yz *= l;
  const d = xx * yx + xy * yy + xz * yz;
  xx -= d * yx;
  xy -= d * yy;
  xz -= d * yz;
  l = 1 / (Math.hypot(xx, xy, xz) || 1);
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

function toQuat(m: Float64Array, o: number, q: Float64Array, k: number): void {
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
  q[k] = x;
  q[k + 1] = y;
  q[k + 2] = z;
  q[k + 3] = w;
}

function toMatrix(q: Float64Array, k: number, m: { [i: number]: number }, o: number): void {
  rot(q, k, 1, 0, 0);
  m[o] = res[0];
  m[o + 1] = res[1];
  m[o + 2] = res[2];
  rot(q, k, 0, 1, 0);
  m[o + 3] = res[0];
  m[o + 4] = res[1];
  m[o + 5] = res[2];
  rot(q, k, 0, 0, 1);
  m[o + 6] = res[0];
  m[o + 7] = res[1];
  m[o + 8] = res[2];
}

/** Smallest rotation that takes the Y axis onto (x, y, z). */
function fromY(q: Float64Array, k: number, x: number, y: number, z: number): void {
  const l = 1 / Math.hypot(x, y, z);
  const w = 1 + y * l, n = 1 / Math.hypot(z * l, x * l, w);
  k *= 4;
  q[k] = z * l * n;
  q[k + 1] = 0;
  q[k + 2] = -x * l * n;
  q[k + 3] = w * n;
}

const qa = new Float64Array(4), qb = new Float64Array(4);
/** Spherical blend of the bases at offset o. */
function slerp(out: Float64Array, a: Float64Array, b: Float64Array, o: number, t: number): void {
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

export class Ragdoll {
  private readonly x = new Float64Array(NB * 3);
  private readonly q = new Float64Array(NB * 4);
  private readonly v = new Float64Array(NB * 3);
  private readonly w = new Float64Array(NB * 3);
  private readonly px = new Float64Array(NB * 3);
  private readonly pq = new Float64Array(NB * 4);
  private readonly im = new Float64Array(NB);
  private readonly ii = new Float64Array(NB * 3);
  private mass = 90;

  /* joints */
  private readonly la = new Float64Array(NJ * 3);
  private readonly lb = new Float64Array(NJ * 3);
  private readonly mid = new Float64Array(NJ * 4);
  private readonly range = new Float64Array(NJ * 2);
  /** Relative orientation at the start, the bracing posture and the present aim of the muscles. */
  private readonly held = new Float64Array(NJ * 4);
  private readonly brace = new Float64Array(NJ * 4);
  private readonly aim = new Float64Array(NJ * 4);

  /* bindings */
  private readonly ba = new Float64Array(6);
  private readonly bb = new Float64Array(6);
  private readonly bq = new Float64Array(8);
  private readonly on = [true, true];
  private readonly bend = [0, 0];
  private readonly turn = [0, 0];

  /* contacts */
  private readonly cb = new Int32Array(NC);
  private readonly cl = new Float64Array(NC * 3);
  private readonly cr = new Float64Array(NC);
  private readonly plane = new Float64Array(NC * 4);
  private readonly mu = new Float64Array(NC);
  /** How deep a point may still sit in the snow or in the obstacle because it started there, m. */
  private readonly deep = new Float64Array(NC);
  private readonly inside = new Float64Array(NC);
  private readonly press = new Float64Array(NC);
  private readonly hold = new Float64Array(NC);
  private readonly gap = new Float64Array(NP);
  private readonly skiEnds = new Float64Array(4);

  /** Points fixed to the bodies; boot in the shank frame once its ski is off. */
  private readonly pb = new Int32Array(RAGDOLL_POINTS);
  private readonly pl = new Float64Array(RAGDOLL_POINTS * 3);
  private readonly bootQ = new Float64Array(8);

  /** Tree, pylon, wall or person: a vertical cylinder. */
  private readonly solid = { on: false, x: 0, z: 0, r: 0, vx: 0, vz: 0, im: 0, left: 0 };

  private readonly surf: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };
  private readonly snow: SnowSample = { groomed: 1, loose: 0.02, density: 380, hardness: 4e7, shear: 9e4, mu: 0.035 };
  private readonly from = new Shape();
  private readonly via = new Shape();
  private readonly to = new Shape();
  private readonly now = new Shape();
  private acc = 0;
  private count = 0;
  private age = 0;
  private still = 0;
  private stopped = false;
  private bite = 1;
  private biteLeft = 0;
  private seed = 1;
  /** From the centre of mass of the drawn body to the one of the skiing model at the start; the reported one glides over. */
  private readonly drift = [0, 0, 0];
  /** How long the skier fights for balance, s, and the joint that gives way first. */
  private fight = 0.42;
  private weak = -1;
  /** Slope of the line onto which a caught shovel steers, to the right of the ski. */
  private hook = 0;
  /** Energy of the skier at the last look, J. */
  private power = 0;
  private readonly skiPower = [0, 0];
  private rising = 0;
  private riseTime = 1;
  /** Share of the rise after which a ski from far away has arrived, 0 for a ski that lies near. */
  private readonly arrive = [0, 0];
  private readonly hand = [0, 0];
  private readonly riseCom = new Float64Array(6);

  constructor() {
    for (let i = 0; i < 11; i++) {
      this.im[i] = 1 / MASS[i];
      for (let k = 0; k < 3; k++) this.ii[i * 3 + k] = 1 / INERTIA[i][k];
    }
    for (let j = 0; j < NJ; j++) if (!HINGE[j]) fromY(this.mid, j, MIDDLE[j * 3], MIDDLE[j * 3 + 1], MIDDLE[j * 3 + 2]);
  }

  private random(): number {
    this.seed = (Math.imul(this.seed, 48271) + 11) & 0x7fffffff;
    return this.seed / 0x7fffffff;
  }

  /* ------------------------------------------------------------------ start of a fall */

  /**
   * `moment` is the angular momentum about the centre of mass, kg m2/s; `seen` the drawn pose, if there is one;
   * `ski` the mass and the reach of a ski in front of and behind the boot centre.
   */
  start(s: SkierState, terrain: TerrainSampler, moment: ArrayLike<number>, ski: ArrayLike<number>, seen: BodyShape | null, reason: string, hit: Impact | null): void {
    this.seed = (Math.abs(Math.floor(s.com.x * 977 + s.com.z * 1409 + s.time * 6007)) % 0x7ffffffe) + 1;
    this.random();
    for (let i = SKI; i < NB; i++) {
      const m = ski[0], l = ski[1] + ski[2];
      this.im[i] = 1 / m;
      this.ii[i * 3] = 1 / ((m * l * l) / 14);
      this.ii[i * 3 + 1] = 1 / ((m * l * l) / 14 + 0.02);
      this.ii[i * 3 + 2] = 1 / 0.03;
    }
    const g = this.from;
    if (!seen || !this.fromSeen(g, s, seen)) this.stance(g, s, 37 * DEG, true);
    this.skiEnds[0] = this.skiEnds[2] = ski[1];
    this.skiEnds[1] = this.skiEnds[3] = -ski[2];
    this.pose(g);
    this.centre();
    this.drift[0] = s.com.x - res[0];
    this.drift[1] = s.com.y - res[1];
    this.drift[2] = s.com.z - res[2];
    this.attach(g);
    this.launch(s, moment, s.com.x - this.drift[0], s.com.y - this.drift[1], s.com.z - this.drift[2]);
    this.contacts(terrain, g);
    this.muscles();

    this.acc = this.count = this.age = this.still = 0;
    this.stopped = false;
    this.rising = 0;
    /* A caught edge holds sideways like a rail, a lost one gives way. */
    this.bite = reason === 'edge' ? 5 : reason === 'grip' ? 0.45 : 1;
    this.biteLeft = reason === 'edge' ? 0.3 : 0.7;
    this.fight = reason === 'balance' ? 0.17 : reason === 'landing' ? 0.25 : 0.42;
    this.weak = reason === 'balance' ? (this.random() < 0.5 ? 8 : 9) : -1;
    this.hook = 0;
    if (reason === 'edge') {
      /* The caught ski turns in under the body, to the side to which the skier leans. */
      const a = s.skis[0], b = s.skis[1];
      const lean = (s.com.x - (a.pos.x + b.pos.x) / 2) * a.right.x + (s.com.y - (a.pos.y + b.pos.y) / 2) * a.right.y + (s.com.z - (a.pos.z + b.pos.z) / 2) * a.right.z;
      const roll = a.edge + b.edge + lean;
      this.hook = Math.abs(roll) > 0.06 ? Math.sign(roll) : this.random() < 0.5 ? -1 : 1;
    }
    this.power = Infinity;
    this.obstacle(s, reason, hit);
  }

  private fromSeen(g: Shape, s: SkierState, seen: BodyShape): boolean {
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
      if (Math.hypot(g.k[i * 3] - o.x, g.k[i * 3 + 1] - o.y, g.k[i * 3 + 2] - o.z) > 0.35) return false;
    }
    return true;
  }

  /** Stance over the given skis with the centre of mass where the state has it. */
  private stance(g: Shape, s: SkierState, pitch: number, reach: boolean): void {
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
    let l = 0.62 / (Math.hypot(s.com.x - ax, s.com.y - ay, s.com.z - az) || 1);
    const ux = (s.com.x - ax) * l + nx * 0.19, uy = (s.com.y - ay) * l + ny * 0.19, uz = (s.com.z - az) * l + nz * 0.19;
    const m = this.frame;
    basis(m, 0, ux, uy, uz, fy * uz - fz * uy, fz * ux - fx * uz, fx * uy - fy * ux);
    this.pitched(f, 0, pitch * 0.7);
    this.pitched(f, 9, pitch * 1.1 + 0.05);
    this.pitched(f, 18, pitch * 0.3);
    for (let j = 0; j < 18; j++) f[27 + j] = kf[j];
    p[6] = s.com.x;
    p[7] = s.com.y;
    p[8] = s.com.z;
    for (let n = 0; n < 14; n++) {
      this.trunk(g);
      for (let i = 0; i < 2; i++) {
        const sd = i ? 1 : -1, h = (3 + i * 3) * 3;
        const a = reach ? 0.35 : 0.3, b = reach ? 0.13 : 0.1, c = reach ? -0.25 : -0.3;
        for (let q = 0; q < 3; q++) p[h + 6 + q] = p[h + q] - m[6 + q] * a + m[q] * sd * b + m[3 + q] * c;
        this.arm(g, i);
        this.leg(g, i);
      }
      this.pose(g);
      this.centre();
      l = 1.35;
      p[6] += (s.com.x - res[0]) * l;
      p[7] += (s.com.y - res[1]) * l;
      p[8] += (s.com.z - res[2]) * l;
      this.limitLegs(g);
    }
    this.trunk(g);
    for (let i = 0; i < 2; i++) {
      this.arm(g, i);
      this.leg(g, i);
    }
  }
  private readonly frame = new Float64Array(9);

  /** `frame` pitched forward, written to offset o. */
  private pitched(f: Float64Array, o: number, a: number): void {
    const m = this.frame, c = Math.cos(a), n = Math.sin(a);
    basis(f, o, m[3] * c - m[6] * n, m[4] * c - m[7] * n, m[5] * c - m[8] * n, m[0], m[1], m[2]);
  }

  /** Neck, head, shoulders and hips from the pelvis point and the three trunk frames. */
  private trunk(g: Shape): void {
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

  private limitLegs(g: Shape): void {
    const { p } = g;
    for (let n = 0; n < 2; n++)
      for (let i = 0; i < 2; i++) {
        const h = (9 + i * 3) * 3, a = this.ankle(g, i);
        this.trunk(g);
        const dx = p[h] - p[a], dy = p[h + 1] - p[a + 1], dz = p[h + 2] - p[a + 2], d = Math.hypot(dx, dy, dz) || 1;
        const c = clamp(d, FOLD, REACH) / d - 1;
        p[6] += dx * c;
        p[7] += dy * c;
        p[8] += dz * c;
      }
  }

  private ankle(g: Shape, i: number): number {
    const a = (11 + i * 3) * 3, f = 27 + i * 9;
    for (let k = 0; k < 3; k++) g.p[a + k] = g.k[i * 3 + k] + g.f[f + 3 + k] * ANKLE_UP + g.f[f + 6 + k] * ANKLE_BACK;
    return a;
  }

  /** Knee between hip and ankle, bent towards the tip of the boot. */
  private leg(g: Shape, i: number): void {
    const f = 27 + i * 9, a = this.ankle(g, i);
    this.bendAt(g.p, (9 + i * 3) * 3, a, L_THIGH, L_SHANK, -g.f[f + 6], -g.f[f + 7], -g.f[f + 8]);
  }

  /** Elbow out, down and slightly back. */
  private arm(g: Shape, i: number): void {
    const s = i ? 1 : -1, f = g.f, h = (3 + i * 3) * 3;
    this.bendAt(g.p, h, h + 6, L_UPPER, L_FORE, f[9] * s * 0.7 - f[12] * 0.7 + f[15] * 0.25, f[10] * s * 0.7 - f[13] * 0.7 + f[16] * 0.25,
      f[11] * s * 0.7 - f[14] * 0.7 + f[17] * 0.25);
  }

  /** Middle joint of a two-bone limb from point a to point b; b is pulled in when it is out of reach. */
  private bendAt(p: Float64Array, a: number, b: number, l1: number, l2: number, hx: number, hy: number, hz: number): void {
    let dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
    const l = Math.hypot(dx, dy, dz) || 1, d = clamp(l, Math.abs(l1 - l2) + 0.08, (l1 + l2) * 0.998);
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
    const n = h / (Math.hypot(hx, hy, hz) || 1);
    p[a + 3] = p[a] + dx * c + hx * n;
    p[a + 4] = p[a + 1] + dy * c + hy * n;
    p[a + 5] = p[a + 2] + dz * c + hz * n;
  }

  /** Places the bodies on a pose. */
  private pose(g: Shape): void {
    const { x, q } = this, { p, f, k, kf } = g, m = this.tmp;
    const put = (b: number, a: number, o: number, y: number, z: number) => {
      for (let c = 0; c < 3; c++) x[b * 3 + c] = p[a * 3 + c] + f[o + 3 + c] * y + f[o + 6 + c] * z;
      toQuat(f, o, q, b);
    };
    put(PELVIS, 2, 0, 0.066, 0.003);
    put(CHEST, 1, 9, 0.0674 - NECK[1], -0.014 - NECK[2]);
    put(HEAD, 0, 18, 0.075 - CROWN, -0.01);
    for (let i = 0; i < 2; i++) {
      const s = 3 + i * 3, h = 9 + i * 3, b = 27 + i * 9;
      this.limb(ARM + i, FORE + i, p, s, f, 9, 1);
      this.limb(THIGH + i, SHANK + i, p, h, f, b, -1);
      for (let c = 0; c < 3; c++) {
        x[(ARM + i) * 3 + c] = p[s * 3 + c] * 0.423 + p[s * 3 + 3 + c] * 0.577;
        x[(FORE + i) * 3 + c] = p[s * 3 + 3 + c] * 0.312 + p[s * 3 + 6 + c] * 0.688;
        x[(THIGH + i) * 3 + c] = p[h * 3 + c] * 0.59 + p[h * 3 + 3 + c] * 0.41;
        x[(SHANK + i) * 3 + c] = (3.447 * (p[h * 3 + 3 + c] * 0.554 + p[h * 3 + 6 + c] * 0.446)
          + 2.893 * (p[h * 3 + 6 + c] - 0.55 * (f[b + 3 + c] * 0.109 + f[b + 6 + c] * 0.074))) / 6.34;
        x[(SKI + i) * 3 + c] = k[i * 3 + c] + kf[i * 9 + 3 + c] * 0.015;
      }
      for (let c = 0; c < 9; c++) m[c] = kf[i * 9 + c];
      toQuat(m, 0, q, SKI + i);
    }
  }
  private readonly tmp = new Float64Array(9);

  /** Frames of two bones that share a hinge; an almost straight limb takes the X axis of frame `o`. */
  private limb(a: number, b: number, p: Float64Array, s: number, f: Float64Array, o: number, sign: number): void {
    const m = this.tmp;
    s *= 3;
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
    const c = clamp((0.12 - Math.hypot(hx, hy, hz)) / 0.12, 0, 1) * 0.12;
    hx += f[o] * c;
    hy += f[o + 1] * c;
    hz += f[o + 2] * c;
    basis(m, 0, ax, ay, az, hx, hy, hz);
    toQuat(m, 0, this.q, a);
    basis(m, 0, bx, by, bz, hx, hy, hz);
    toQuat(m, 0, this.q, b);
  }

  /** Centre of mass into `res`. */
  private centre(): void {
    let m = 0, a = 0, b = 0, c = 0;
    for (let i = 0; i < NB; i++) {
      const k = 1 / (this.im[i] || 0.3);
      m += k;
      a += k * this.x[i * 3];
      b += k * this.x[i * 3 + 1];
      c += k * this.x[i * 3 + 2];
    }
    this.mass = m;
    res[0] = a / m;
    res[1] = b / m;
    res[2] = c / m;
  }

  /** World point p at offset o into the frame of body b. */
  private toLocal(b: number, p: Float64Array, o: number, out: Float64Array, k: number): void {
    rot(this.q, b, p[o] - this.x[b * 3], p[o + 1] - this.x[b * 3 + 1], p[o + 2] - this.x[b * 3 + 2], -1);
    out[k] = res[0];
    out[k + 1] = res[1];
    out[k + 2] = res[2];
  }

  private attach(g: Shape): void {
    const { q, la, lb, range } = this, { p, f } = g, m = this.tmp;
    for (let k = 0; k < 3; k++) m[k] = p[6 + k] + f[k] * WAIST[0] + f[3 + k] * WAIST[1] + f[6 + k] * WAIST[2];
    this.toLocal(PELVIS, m, 0, la, 0);
    this.toLocal(CHEST, m, 0, lb, 0);
    const at = [0, 1, 3, 6, 4, 7, 9, 12, 10, 13];
    for (let j = 1; j < NJ; j++) {
      this.toLocal(PARENT[j], p, at[j] * 3, la, j * 3);
      this.toLocal(CHILD[j], p, at[j] * 3, lb, j * 3);
    }
    for (let j = 0; j < NJ; j++) {
      range[j * 2] = RANGE[j * 2];
      range[j * 2 + 1] = RANGE[j * 2 + 1];
      const [a, b] = this.angles(j);
      if (HINGE[j]) {
        range[j * 2] = Math.min(range[j * 2], a - 0.01);
        range[j * 2 + 1] = Math.max(range[j * 2 + 1], a + 0.01);
      } else {
        range[j * 2] = Math.max(range[j * 2], a + 0.01);
        range[j * 2 + 1] = Math.max(range[j * 2 + 1], Math.abs(b) + 0.01);
      }
      mul(q, PARENT[j], q, CHILD[j], -1);
      this.held.set([res[0], res[1], res[2], res[3]], j * 4);
    }
    const owner = [HEAD, CHEST, PELVIS, CHEST, ARM, FORE, CHEST, ARM + 1, FORE + 1, PELVIS, THIGH, SHANK, PELVIS, THIGH + 1, SHANK + 1];
    for (let i = 0; i < RAGDOLL_POINTS; i++) {
      this.pb[i] = owner[i];
      this.toLocal(owner[i], p, i * 3, this.pl, i * 3);
    }
    for (let i = 0; i < 2; i++) {
      mul(q, SHANK + i, q, SKI + i, -1);
      this.bq.set([res[0], res[1], res[2], res[3]], i * 4);
      for (let k = 0; k < 3; k++) m[k] = g.k[i * 3 + k] + g.kf[i * 9 + 3 + k] * 0.043;
      this.toLocal(SHANK + i, m, 0, this.ba, i * 3);
      this.toLocal(SKI + i, m, 0, this.bb, i * 3);
      this.on[i] = true;
      this.bend[i] = this.turn[i] = 0;
    }
  }

  /** Swing and twist of a ball joint out of its middle position, or the angle of a hinge. */
  private angles(j: number): [number, number] {
    const { q } = this, a = PARENT[j], b = CHILD[j];
    if (HINGE[j]) {
      mul(q, a, q, b, -1);
      const s = res[3] < 0 ? -1 : 1;
      this.pair[0] = 2 * Math.atan2(res[0] * s, res[3] * s);
      this.pair[1] = 0;
    } else {
      mul(q, a, this.mid, j, 1);
      qa[0] = res[0];
      qa[1] = res[1];
      qa[2] = res[2];
      qa[3] = res[3];
      mul(qa, 0, q, b, -1);
      const s = res[3] < 0 ? -1 : 1;
      this.pair[0] = 2 * Math.acos(Math.min(1, Math.sqrt(res[3] * res[3] + res[1] * res[1])));
      this.pair[1] = 2 * Math.atan2(res[1] * s, res[3] * s);
    }
    return this.pair;
  }
  private readonly pair: [number, number] = [0, 0];

  /** One rigid motion with the linear and angular momentum that the skier had. */
  private launch(s: SkierState, L: ArrayLike<number>, cx: number, cy: number, cz: number): void {
    const { x, q, v, w, im, ii } = this;
    let xx = 0, yy = 0, zz = 0, xy = 0, xz = 0, yz = 0;
    for (let i = 0; i < NB; i++) {
      const m = 1 / im[i], dx = x[i * 3] - cx, dy = x[i * 3 + 1] - cy, dz = x[i * 3 + 2] - cz;
      xx += m * (dy * dy + dz * dz);
      yy += m * (dx * dx + dz * dz);
      zz += m * (dx * dx + dy * dy);
      xy -= m * dx * dy;
      xz -= m * dx * dz;
      yz -= m * dy * dz;
      for (let k = 0; k < 3; k++) {
        rot(q, i, k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0);
        const e = 1 / ii[i * 3 + k];
        xx += e * res[0] * res[0];
        yy += e * res[1] * res[1];
        zz += e * res[2] * res[2];
        xy += e * res[0] * res[1];
        xz += e * res[0] * res[2];
        yz += e * res[1] * res[2];
      }
    }
    const a = yy * zz - yz * yz, b = xz * yz - xy * zz, d = xy * yz - xz * yy;
    const det = 1 / (xx * a + xy * b + xz * d);
    let wx = (a * L[0] + b * L[1] + d * L[2]) * det;
    let wy = (b * L[0] + (xx * zz - xz * xz) * L[1] + (xy * xz - xx * yz) * L[2]) * det;
    let wz = (d * L[0] + (xy * xz - xx * yz) * L[1] + (xx * yy - xy * xy) * L[2]) * det;
    const k = Math.min(1, 9 / Math.max(1e-6, Math.hypot(wx, wy, wz)));
    wx *= k;
    wy *= k;
    wz *= k;
    for (let i = 0; i < NB; i++) {
      const o = i * 3, dx = x[o] - cx, dy = x[o + 1] - cy, dz = x[o + 2] - cz;
      v[o] = s.vel.x + wy * dz - wz * dy;
      v[o + 1] = s.vel.y + wz * dx - wx * dz;
      v[o + 2] = s.vel.z + wx * dy - wy * dx;
      w[o] = wx;
      w[o + 1] = wy;
      w[o + 2] = wz;
    }
  }

  private contacts(terrain: TerrainSampler, g: Shape): void {
    const { cb, cl, cr, deep, inside, x } = this, m = this.tmp;
    /* Sphere offsets count from the pelvis, the chest joint, the head joint and the near end of each limb. */
    const from = [2, 1, 0, 3, 6, 4, 7, 9, 12, 10, 13];
    for (let i = 0; i < NS; i++) {
      const b = SPHERES[i * 5], r = from[b] * 3;
      cb[i] = b;
      this.toLocal(b, g.p, r, cl, i * 3);
      const dy = b === CHEST ? -NECK[1] : b === HEAD ? -CROWN : 0, dz = b === CHEST ? -NECK[2] : 0;
      cl[i * 3] += SPHERES[i * 5 + 1];
      cl[i * 3 + 1] += SPHERES[i * 5 + 2] + dy;
      cl[i * 3 + 2] += SPHERES[i * 5 + 3] + dz;
      cr[i] = SPHERES[i * 5 + 4];
    }
    for (let i = 0; i < 4; i++) {
      const c = NS + i, s = i >> 1, f = 27 + s * 9, a = (11 + s * 3) * 3, b = (i & 1) * 3;
      for (let k = 0; k < 3; k++) m[k] = g.p[a + k] + g.f[f + 3 + k] * BOOT[b + 1] + g.f[f + 6 + k] * BOOT[b + 2];
      cb[c] = SHANK + s;
      this.toLocal(SHANK + s, m, 0, cl, c * 3);
      cr[c] = 0.03;
    }
    for (let i = 0; i < 2 * EDGES; i++) {
      const c = FIRST_SKI + i, s = i < EDGES ? 0 : 1, e = i % EDGES, at = e >> 1;
      const z = [-this.skiEnds[0], -this.skiEnds[0] * 0.55, 0, -this.skiEnds[1] * 0.55, -this.skiEnds[1]][at];
      cb[c] = SKI + s;
      cl[c * 3] = (e & 1 ? 1 : -1) * (at === 0 || at === 4 ? 0.045 : 0.04);
      cl[c * 3 + 1] = -0.015 + (at === 0 ? 0.045 : 0);
      cl[c * 3 + 2] = z;
      cr[c] = 0;
    }
    this.sense(terrain);
    for (let i = 0; i < NC; i++) {
      const b = cb[i] * 3, o = i * 4, n = this.plane;
      rot(this.q, cb[i], cl[i * 3], cl[i * 3 + 1], cl[i * 3 + 2]);
      deep[i] = Math.min(0, n[o] * (x[b] + res[0]) + n[o + 1] * (x[b + 1] + res[1]) + n[o + 2] * (x[b + 2] + res[2]) - n[o + 3] - cr[i]);
      inside[i] = -9;
    }
    for (let i = 0; i < NP; i++) this.gap[i] = 0;
    for (let i = 0; i < NP; i++) this.gap[i] = this.apart(i);
  }

  /** Postures in which a falling skier braces: trunk curled, knees drawn up, arms out in front. No two falls alike. */
  private muscles(): void {
    const { brace } = this, r = () => this.random() - 0.5;
    const ball = (j: number, x: number, y: number, z: number) => fromY(brace, j, x, y, z);
    const hinge = (j: number, a: number) => brace.set([Math.sin(a / 2), 0, 0, Math.cos(a / 2)], j * 4);
    ball(0, 0.25 * r(), 0.88, -0.45 + 0.2 * r());
    ball(1, 0.2 * r(), 1, -0.05 + 0.3 * r());
    ball(2, 0.75 + 0.3 * r(), 0.2 + 0.5 * r(), 0.6);
    ball(3, -0.75 + 0.3 * r(), 0.2 + 0.5 * r(), 0.6);
    hinge(4, (62 + 50 * r()) * DEG);
    hinge(5, (62 + 50 * r()) * DEG);
    ball(6, 0.16 + 0.2 * r(), 0.68, 0.72 + 0.4 * r());
    ball(7, -0.16 + 0.2 * r(), 0.68, 0.72 + 0.4 * r());
    hinge(8, (-68 + 40 * r()) * DEG);
    hinge(9, (-68 + 40 * r()) * DEG);
    this.aim.set(this.held);
  }

  /** The lying body slides against something solid. */
  meet(s: SkierState, kind: string, hit: Impact): void {
    if (!this.solid.on && !this.rising && !this.stopped) this.obstacle(s, kind, hit);
  }

  private obstacle(s: SkierState, reason: string, hit: Impact | null): void {
    const o = this.solid, person = reason === 'collision';
    o.on = person || reason === 'tree' || reason === 'pylon' || reason === 'building';
    if (!o.on) return;
    let nx: number, nz: number, depth = 0.1;
    if (hit) {
      nx = hit.nx;
      nz = hit.nz;
      depth = hit.depth;
    } else {
      /* Nothing is known about the contact: straight ahead, a hand's width off the middle. */
      const a = Math.atan2(-s.vel.z, -s.vel.x) + (this.random() - 0.5) * 0.7;
      nx = Math.cos(a);
      nz = Math.sin(a);
    }
    const l = 1 / (Math.hypot(nx, nz) || 1);
    nx *= l;
    nz *= l;
    o.r = reason === 'building' ? 60 : person ? 0.2 : 0.22;
    const d = o.r + 0.28 - clamp(depth, 0, 0.26);
    o.x = s.com.x - nx * d;
    o.z = s.com.z - nz * d;
    o.vx = hit?.vx ?? 0;
    o.vz = hit?.vz ?? 0;
    o.im = person ? 1 / 80 : 0;
    o.left = person ? 0.35 : 1e9;
    for (let i = 0; i < FIRST_SKI; i++) {
      const b = this.cb[i] * 3;
      rot(this.q, this.cb[i], this.cl[i * 3], this.cl[i * 3 + 1], this.cl[i * 3 + 2]);
      this.inside[i] = Math.min(0, Math.hypot(this.x[b] + res[0] - o.x, this.x[b + 2] + res[2] - o.z) - o.r - this.cr[i]);
    }
  }

  /* ------------------------------------------------------------------ dynamics */

  /** Runs the fall for dt seconds. True once the skier lies still and can get up. */
  step(dt: number, terrain: TerrainSampler): boolean {
    this.age += dt;
    this.relax(dt);
    this.acc += dt;
    while (this.acc >= H) {
      this.acc -= H;
      if (this.stopped) continue;
      if (this.count++ % SENSE === 0) {
        this.sense(terrain);
        this.spend();
      }
      this.sub();
    }
    this.centreVelocity();
    const v = Math.hypot(res[0], res[1], res[2]);
    this.still = v < 0.4 ? this.still + dt : 0;
    return this.age > 0.5 && (this.still > 0.22 || (this.age > 14 && v < 3));
  }

  /** Muscles and corrected overlaps must not drive the fall: energy beyond a little muscle power is taken from the inner motion. */
  private spend(): void {
    const { x, v, w, im } = this, n = SKI + 2;
    let m = 0, a = 0, b = 0, c = 0, h = 0, e = 0;
    for (let i = 0; i < n; i++) {
      if (i >= SKI && !this.on[i - SKI]) continue;
      const k = 1 / im[i], o = i * 3;
      m += k;
      a += k * v[o];
      b += k * v[o + 1];
      c += k * v[o + 2];
      h += k * x[o + 1];
      e += this.moving(i);
    }
    a /= m;
    b /= m;
    c /= m;
    /* A lost ski may be dragged along, but nothing shoots it away faster than its skier moves. */
    for (let i = 0; i < 2; i++) {
      if (this.on[i]) continue;
      const k = SKI + i, o = k * 3, vv = v[o] * v[o] + v[o + 1] * v[o + 1] + v[o + 2] * v[o + 2];
      const own = this.moving(k), all = own + (G * x[o + 1]) / im[k], more = all - this.skiPower[i];
      this.skiPower[i] = all;
      if (more <= 0 || vv < a * a + b * b + c * c) continue;
      const f = Math.sqrt(Math.max(0, 1 - more / own));
      for (let j = o; j < o + 3; j++) {
        v[j] *= f;
        w[j] *= f;
      }
      this.skiPower[i] -= own * (1 - f * f);
    }
    const whole = 0.5 * m * (a * a + b * b + c * c), inner = e - whole, total = e + G * h;
    const over = total - this.power - MUSCLE * SENSE * H;
    this.power = total;
    if (over <= 0) return;
    /* What the inner motion cannot give comes out of the slide. */
    const f = Math.sqrt(Math.max(0.25, 1 - over / (inner + 1e-6))), cut = inner * (1 - f * f);
    const d = Math.sqrt(Math.max(0, 1 - Math.max(0, over - cut) / (whole + 1e-6)));
    this.power -= cut + whole * (1 - d * d);
    for (let i = 0; i < n; i++) {
      if (i >= SKI && !this.on[i - SKI]) continue;
      const o = i * 3;
      v[o] = a * d + (v[o] - a) * f;
      v[o + 1] = b * d + (v[o + 1] - b) * f;
      v[o + 2] = c * d + (v[o + 2] - c) * f;
      w[o] *= f;
      w[o + 1] *= f;
      w[o + 2] *= f;
    }
  }

  private centreVelocity(): void {
    let a = 0, b = 0, c = 0;
    for (let i = 0; i < NB; i++) {
      const m = 1 / this.im[i];
      a += m * this.v[i * 3];
      b += m * this.v[i * 3 + 1];
      c += m * this.v[i * 3 + 2];
    }
    res[0] = a / this.mass;
    res[1] = b / this.mass;
    res[2] = c / this.mass;
  }

  /** The muscles go from the pose of the fall to the bracing posture. */
  private relax(dt: number): void {
    const { aim, brace } = this, t = 1 - Math.exp((-dt / 0.25) * clamp((this.age - 0.12) / 0.3, 0, 1));
    for (let j = 0; j < NJ * 4; j += 4) {
      const s = aim[j] * brace[j] + aim[j + 1] * brace[j + 1] + aim[j + 2] * brace[j + 2] + aim[j + 3] * brace[j + 3] < 0 ? -1 : 1;
      let l = 0;
      for (let k = j; k < j + 4; k++) {
        aim[k] += (brace[k] * s - aim[k]) * t;
        l += aim[k] * aim[k];
      }
      l = 1 / Math.sqrt(l);
      for (let k = j; k < j + 4; k++) aim[k] *= l;
    }
  }

  /** Snow plane and friction under every contact point. */
  private sense(terrain: TerrainSampler): void {
    const { x, q, cb, cl, plane, mu, surf } = this;
    terrain.snow(x[0], x[2], this.snow);
    const soft = 1 - this.snow.groomed;
    this.centreVelocity();
    const v = Math.hypot(res[0], res[1], res[2]);
    /* After a while the skier digs in heels, elbows and edges to stop. */
    const arrest = Math.min(0.55, 0.2 * Math.max(0, this.age - 1.7)) + (this.age > 0.6 ? 0.25 * clamp(1.6 - v, 0, 1) : 0);
    for (let i = 0; i < NC; i++) {
      const b = cb[i];
      rot(q, b, cl[i * 3], cl[i * 3 + 1], cl[i * 3 + 2]);
      const px = x[b * 3] + res[0], pz = x[b * 3 + 2] + res[2];
      const s = terrain.surface(px, pz, surf);
      plane[i * 4] = s.nx;
      plane[i * 4 + 1] = s.ny;
      plane[i * 4 + 2] = s.nz;
      plane[i * 4 + 3] = s.nx * px + s.ny * s.h + s.nz * pz;
      mu[i] = (b === HEAD ? MU_HELMET : MU_CLOTH) + soft * MU_SOFT + arrest;
    }
  }

  /** Turns body b by the rotation vector in `res`. */
  private spin(b: number): void {
    const { q } = this, dx = res[0], dy = res[1], dz = res[2], k = b * 4, x = q[k], y = q[k + 1], z = q[k + 2], w = q[k + 3];
    const a = x + 0.5 * (dx * w + dy * z - dz * y), c = y + 0.5 * (dy * w + dz * x - dx * z);
    const d = z + 0.5 * (dz * w + dx * y - dy * x), e = w - 0.5 * (dx * x + dy * y + dz * z);
    const l = 1 / Math.sqrt(a * a + c * c + d * d + e * e);
    q[k] = a * l;
    q[k + 1] = c * l;
    q[k + 2] = d * l;
    q[k + 3] = e * l;
  }

  /** Inverse inertia of body b times the world vector in `res`. */
  private invI(b: number): void {
    const { q, ii } = this;
    turned(q, b, -1);
    for (let k = 0; k < 3; k++) res[k] *= ii[b * 3 + k];
    turned(q, b, 1);
  }

  /** Applies the positional impulse `size` along `dir` (against it with s = -1) at the lever o of `arm` to body b. */
  private push(b: number, o: number, s: number): void {
    const m = this.im[b], p = this.x, l = size[0] * s, rx = arm[o], ry = arm[o + 1], rz = arm[o + 2], x = dir[0] * l, y = dir[1] * l, z = dir[2] * l;
    p[b * 3] += x * m;
    p[b * 3 + 1] += y * m;
    p[b * 3 + 2] += z * m;
    res[0] = ry * z - rz * y;
    res[1] = rz * x - rx * z;
    res[2] = rx * y - ry * x;
    this.invI(b);
    this.spin(b);
  }

  /** The same for the velocities. */
  private kick(b: number, rx: number, ry: number, rz: number, x: number, y: number, z: number): void {
    const m = this.im[b], { v, w } = this;
    v[b * 3] += x * m;
    v[b * 3 + 1] += y * m;
    v[b * 3 + 2] += z * m;
    res[0] = ry * z - rz * y;
    res[1] = rz * x - rx * z;
    res[2] = rx * y - ry * x;
    this.invI(b);
    w[b * 3] += res[0];
    w[b * 3 + 1] += res[1];
    w[b * 3 + 2] += res[2];
  }

  /** Inverse mass that a force along `dir` at the lever o of `arm` feels. */
  private heft(b: number, o: number): number {
    const { ii } = this, rx = arm[o], ry = arm[o + 1], rz = arm[o + 2], nx = dir[0], ny = dir[1], nz = dir[2];
    res[0] = ry * nz - rz * ny;
    res[1] = rz * nx - rx * nz;
    res[2] = rx * ny - ry * nx;
    turned(this.q, b, -1);
    return this.im[b] + res[0] * res[0] * ii[b * 3] + res[1] * res[1] * ii[b * 3 + 1] + res[2] * res[2] * ii[b * 3 + 2];
  }

  /** Inverse mass that a force along n at r feels. */
  private give(b: number, rx: number, ry: number, rz: number, nx: number, ny: number, nz: number): number {
    const ax = ry * nz - rz * ny, ay = rz * nx - rx * nz, az = rx * ny - ry * nx;
    rot(this.q, b, ax, ay, az, -1);
    const { ii } = this;
    return this.im[b] + res[0] * res[0] * ii[b * 3] + res[1] * res[1] * ii[b * 3 + 1] + res[2] * res[2] * ii[b * 3 + 2];
  }

  private giveTurn(b: number, nx: number, ny: number, nz: number): number {
    rot(this.q, b, nx, ny, nz, -1);
    const { ii } = this;
    return res[0] * res[0] * ii[b * 3] + res[1] * res[1] * ii[b * 3 + 1] + res[2] * res[2] * ii[b * 3 + 2];
  }

  /** Pulls two points of two bodies together. */
  private pin(a: number, la: Float64Array, i: number, b: number, lb: Float64Array, j: number): void {
    const { x, q } = this;
    rot(q, a, la[i], la[i + 1], la[i + 2]);
    for (let k = 0; k < 3; k++) arm[k] = res[k];
    rot(q, b, lb[j], lb[j + 1], lb[j + 2]);
    for (let k = 0; k < 3; k++) {
      arm[3 + k] = res[k];
      dir[k] = x[b * 3 + k] + res[k] - x[a * 3 + k] - arm[k];
    }
    const c = Math.sqrt(dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]);
    if (c < 1e-9) return;
    for (let k = 0; k < 3; k++) dir[k] /= c;
    size[0] = c / (this.heft(a, 0) + this.heft(b, 3));
    this.push(a, 0, 1);
    this.push(b, 3, -1);
  }

  /** Turns body b against body a by the rotation vector in `res`; `soft` is the compliance over h^2. Returns the multiplier. */
  private turnBy(a: number, b: number, soft: number): number {
    let rx = res[0], ry = res[1], rz = res[2];
    const c = Math.sqrt(rx * rx + ry * ry + rz * rz);
    if (c < 1e-9) return 0;
    rx /= c;
    ry /= c;
    rz /= c;
    const l = c / (this.giveTurn(a, rx, ry, rz) + this.giveTurn(b, rx, ry, rz) + soft);
    res[0] = rx * l;
    res[1] = ry * l;
    res[2] = rz * l;
    this.invI(b);
    this.spin(b);
    res[0] = -rx * l;
    res[1] = -ry * l;
    res[2] = -rz * l;
    this.invI(a);
    this.spin(a);
    return l;
  }

  private sub(): void {
    const { x, q, v, w, px, pq, press } = this;
    const age = this.age;
    this.biteLeft -= H;
    px.set(x);
    pq.set(q);
    this.centreVelocity();
    const air = Math.max(0, 1 - ((AIR * Math.hypot(res[0], res[1], res[2])) / this.mass) * H);
    for (let b = 0; b < NB; b++) {
      const o = b * 3;
      v[o] *= air;
      v[o + 1] = v[o + 1] * air - G * H;
      v[o + 2] *= air;
      x[o] += v[o] * H;
      x[o + 1] += v[o + 1] * H;
      x[o + 2] += v[o + 2] * H;
      res[0] = w[o] * H;
      res[1] = w[o + 1] * H;
      res[2] = w[o + 2] * H;
      this.spin(b);
    }
    const tense = Math.exp(-((age / this.fight) ** 2));
    for (let j = 0; j < NJ; j++) this.muscle(j, 1 / ((LOOSE[j] + (TENSE[j] - LOOSE[j]) * tense * (j === this.weak ? 0.25 : 1)) * H * H));
    this.flatten();
    /* What was under the snow at the start comes out within a tenth of a second. */
    const { deep } = this;
    if (age < 1) for (let i = 0; i < NC; i++) if (deep[i] < 0) deep[i] = Math.min(0, deep[i] + (0.8 - 22 * deep[i]) * H);
    press.fill(0);
    this.hold.fill(0);
    for (let i = 0; i < 2; i++) if (this.on[i]) this.cuff(i);
    for (let n = 0; n < ITER; n++) {
      for (let i = 0; i < 2; i++) if (this.on[i]) this.pin(SHANK + i, this.ba, i * 3, SKI + i, this.bb, i * 3);
      for (let i = 0; i < NP; i++) this.keepApart(i);
      for (let j = NJ - 1; j >= 0; j--) this.limit(j);
      for (let j = NJ - 1; j >= 0; j--) this.pin(PARENT[j], this.la, j * 3, CHILD[j], this.lb, j * 3);
      this.touch();
      if (this.solid.on) this.bump();
      for (let j = 0; j < NJ; j++) if (HINGE[j]) this.limit(j);
      for (let j = 0; j < NJ; j++) this.pin(PARENT[j], this.la, j * 3, CHILD[j], this.lb, j * 3);
    }

    const r = 1 / H;
    for (let b = 0; b < NB; b++) {
      const o = b * 3;
      v[o] = (x[o] - px[o]) * r;
      v[o + 1] = (x[o + 1] - px[o + 1]) * r;
      v[o + 2] = (x[o + 2] - px[o + 2]) * r;
      /* q * conj(pq) */
      const i = b * 4, a = q[i], c = q[i + 1], d = q[i + 2], e = q[i + 3], A = -pq[i], C = -pq[i + 1], D = -pq[i + 2], E = pq[i + 3];
      const s = (e * E - a * A - c * C - d * D < 0 ? -2 : 2) * r;
      w[o] = (e * A + a * E + c * D - d * C) * s;
      w[o + 1] = (e * C - a * D + c * E + d * A) * s;
      w[o + 2] = (e * D + a * C - c * A + d * E) * s;
    }
    this.slide();
    this.damp();
  }

  private muscle(j: number, soft: number): void {
    const { q } = this, a = PARENT[j], b = CHILD[j];
    mul(q, a, this.aim, j, 1);
    qa[0] = res[0];
    qa[1] = res[1];
    qa[2] = res[2];
    qa[3] = res[3];
    mul(qa, 0, q, b, -1);
    const s = res[3] < 0 ? -1 : 1, l = Math.sqrt(res[0] * res[0] + res[1] * res[1] + res[2] * res[2]);
    if (l < 1e-6) return;
    /* Muscles have a largest torque: the pull stops growing at 0.7 rad. */
    const t = (-s * Math.min(0.7, 2 * Math.atan2(l, res[3] * s))) / l;
    rot(qa, 0, res[0] * t, res[1] * t, res[2] * t);
    this.turnBy(a, b, soft);
  }

  private limit(j: number): void {
    const { q, range } = this, a = PARENT[j], b = CHILD[j];
    if (HINGE[j]) {
      mul(q, a, q, b, -1);
      const s = res[3] < 0 ? -1 : 1, x = res[0] * s, y = res[1] * s, z = res[2] * s, w = res[3] * s;
      /* Everything but the turn about X is not allowed: swing = q * conj(twist). */
      const l = 1 / Math.sqrt(x * x + w * w), tx = x * l, tw = w * l;
      const sy = y * tw - z * tx, sz = z * tw + y * tx, n = Math.sqrt(sy * sy + sz * sz);
      if (n > 1e-6) {
        const k = (-2 * Math.atan2(n, w * tw + x * tx)) / n;
        rot(q, a, 0, sy * k, sz * k);
        this.turnBy(a, b, 0);
      }
      const phi = 2 * Math.atan2(tx, tw), e = phi < range[j * 2] ? range[j * 2] - phi : phi > range[j * 2 + 1] ? range[j * 2 + 1] - phi : 0;
      if (e !== 0) {
        rot(q, a, e, 0, 0);
        this.turnBy(a, b, 0);
      }
      return;
    }
    mul(q, a, this.mid, j, 1);
    qa[0] = res[0];
    qa[1] = res[1];
    qa[2] = res[2];
    qa[3] = res[3];
    mul(qa, 0, q, b, -1);
    const s = res[3] < 0 ? -1 : 1, x = res[0] * s, y = res[1] * s, z = res[2] * s, w = res[3] * s;
    const l = 1 / Math.max(1e-6, Math.sqrt(y * y + w * w)), ty = y * l, tw = w * l;
    /* swing = q * conj(twist), axis in the XZ plane of the middle frame */
    const sx = x * tw + z * ty, sz = z * tw - x * ty, n = Math.sqrt(sx * sx + sz * sz);
    const swing = 2 * Math.atan2(n, w * tw + y * ty);
    if (swing > range[j * 2] && n > 1e-6) {
      const k = (range[j * 2] - swing) / n;
      rot(qa, 0, sx * k, 0, sz * k);
      this.turnBy(a, b, 0);
    }
    const twist = 2 * Math.atan2(ty, tw), m = range[j * 2 + 1];
    if (Math.abs(twist) > m) {
      rot(q, b, 0, Math.sign(twist) * m - twist, 0);
      this.turnBy(a, b, 0);
    }
  }

  /** Keeps ski i in line with its boot and opens the binding when the torque stays too high. */
  private cuff(i: number): void {
    const { q, bend, turn } = this, a = SHANK + i, b = SKI + i;
    mul(q, a, this.bq, i, 1);
    qa[0] = res[0];
    qa[1] = res[1];
    qa[2] = res[2];
    qa[3] = res[3];
    mul(qa, 0, q, b, -1);
    const t = res[3] < 0 ? 2 : -2, x = res[0] * t, y = res[1] * t, z = res[2] * t, c = Math.sqrt(x * x + y * y + z * z);
    rot(qa, 0, x, y, z);
    const l = this.turnBy(a, b, 1 / (CUFF * H * H)) / ((c || 1) * H * H);
    bend[i] += (x * l - bend[i]) * (H / KNOCK);
    turn[i] += (y * l - turn[i]) * (H / KNOCK);
    if (bend[i] > -RELEASE_BEND && bend[i] < RELEASE_BACK && Math.abs(turn[i]) < RELEASE_TWIST * (this.hook !== 0 && this.biteLeft > 0 ? 2 : 1)) return;
    this.on[i] = false;
    this.skiPower[i] = this.moving(b) + (G * this.x[b * 3 + 1]) / this.im[b];
    this.power -= this.skiPower[i];
    /* The spring of the heel piece is spent in the binding, so the ski is not flung about. */
    const w = this.w, o = b * 3, f = Math.min(1, 2 / (Math.hypot(w[o], w[o + 1], w[o + 2]) || 1));
    for (let k = o; k < o + 3; k++) w[k] *= f;
    mul(q, a, q, b, -1);
    this.bootQ.set([res[0], res[1], res[2], res[3]], i * 4);
  }

  /**
   * A leg on the ground turns so that its ski lies flat: hip and ankle give way to the long lever, and the skier
   * gets the skis under control before standing up.
   */
  private flatten(): void {
    this.centreVelocity();
    const calm = clamp((3.5 - Math.hypot(res[0], res[1], res[2])) / 2.5, 0, 1);
    for (let i = 0; i < 2; i++) {
      const b = SKI + i, n = (FIRST_SKI + i * EDGES + 4) * 4, p = this.plane;
      if (!this.on[i]) continue;
      rot(this.q, b, 0, 0, -1);
      const fx = res[0], fy = res[1], fz = res[2], nx = p[n], ny = p[n + 1], nz = p[n + 2];
      const d = fx * nx + fy * ny + fz * nz, a = Math.abs(d);
      if (a < 0.1) continue;
      const k = Math.min(0.6, a - 0.1) * -Math.sign(d) * (0.25 + 0.75 * calm);
      /* f x n turns the tip away from the snow */
      const rx = fy * nz - fz * ny, ry = fz * nx - fx * nz, rz = fx * ny - fy * nx;
      const l = k / Math.max(0.2, Math.sqrt(rx * rx + ry * ry + rz * rz));
      res[0] = rx * l;
      res[1] = ry * l;
      res[2] = rz * l;
      this.turnBy(PELVIS, b, 1 / (110 * H * H));
    }
  }

  private aimAt(rx: number, ry: number, rz: number, nx: number, ny: number, nz: number): void {
    arm[0] = rx;
    arm[1] = ry;
    arm[2] = rz;
    dir[0] = nx;
    dir[1] = ny;
    dir[2] = nz;
  }

  private touch(): void {
    const { x, q, cb, cl, cr, plane, deep, press } = this;
    for (let i = 0; i < NC; i++) {
      const b = cb[i], n = i * 4, nx = plane[n], ny = plane[n + 1], nz = plane[n + 2];
      const far = nx * x[b * 3] + ny * x[b * 3 + 1] + nz * x[b * 3 + 2] - plane[n + 3];
      if (far > 1) continue;
      rot(q, b, cl[i * 3], cl[i * 3 + 1], cl[i * 3 + 2]);
      const rx = res[0] - nx * cr[i], ry = res[1] - ny * cr[i], rz = res[2] - nz * cr[i];
      const d = far + nx * rx + ny * ry + nz * rz;
      if (d >= deep[i]) {
        if (deep[i] < 0) deep[i] = Math.min(0, d);
        continue;
      }
      this.aimAt(rx, ry, rz, nx, ny, nz);
      size[0] = (deep[i] - d) / this.heft(b, 0);
      press[i] += size[0];
      this.push(b, 0, 1);
    }
  }

  /** Contact with the tree, wall or person. The body gives by a few centimetres. */
  private bump(): void {
    const { x, q, v, w, cb, cl, cr, solid: o, hold, inside } = this;
    const soft = 1 / (5.5e4 * H * H);
    for (let i = 0; i < FIRST_SKI; i++) {
      const b = cb[i];
      rot(q, b, cl[i * 3], cl[i * 3 + 1], cl[i * 3 + 2]);
      const rx = res[0], ry = res[1], rz = res[2];
      let nx = x[b * 3] + rx - o.x, nz = x[b * 3 + 2] + rz - o.z;
      const l = Math.sqrt(nx * nx + nz * nz) || 1, d = l - o.r - cr[i];
      if (d >= inside[i]) {
        if (inside[i] < 0) inside[i] = Math.min(0, d);
        continue;
      }
      nx /= l;
      nz /= l;
      /* Whatever was squeezed does not spring back. */
      const c = b * 3, out = (v[c] + w[c + 1] * rz - w[c + 2] * ry - o.vx) * nx + (v[c + 2] + w[c] * ry - w[c + 1] * rx - o.vz) * nz;
      if (out > 0 && d > -0.2) {
        inside[i] = d;
        continue;
      }
      this.aimAt(rx, ry, rz, nx, 0, nz);
      const g = this.heft(b, 0) + o.im;
      const k = Math.max(-hold[i], (inside[i] - d - soft * hold[i]) / (g + soft));
      hold[i] += k;
      size[0] = k;
      this.push(b, 0, 1);
      if (o.im > 0) {
        o.vx -= (nx * k * o.im) / H;
        o.vz -= (nz * k * o.im) / H;
      }
    }
  }

  private readonly seg = new Float64Array(12);
  /** Ends of a capsule in the world frame. */
  private ends(b: number, o: number): void {
    const { x, q, seg } = this, z0 = b >= SKI ? -this.skiEnds[0] : 0, z1 = b >= SKI ? -this.skiEnds[1] : 0;
    rot(q, b, this.near[b * 3], this.near[b * 3 + 1] + CAPSULE[b * 4 + 1], this.near[b * 3 + 2] + z0);
    seg[o] = x[b * 3] + res[0];
    seg[o + 1] = x[b * 3 + 1] + res[1];
    seg[o + 2] = x[b * 3 + 2] + res[2];
    rot(q, b, this.near[b * 3], this.near[b * 3 + 1] + CAPSULE[b * 4 + 2], this.near[b * 3 + 2] + z1);
    seg[o + 3] = x[b * 3] + res[0];
    seg[o + 4] = x[b * 3 + 1] + res[1];
    seg[o + 5] = x[b * 3 + 2] + res[2];
  }
  /** Reference joints of the capsules in their body frames. */
  private readonly near = new Float64Array(NB * 3);

  /** Free distance that pair i has to keep: its radii, or less when it started closer. */
  private apart(i: number): number {
    const a = PAIRS[i * 2], b = PAIRS[i * 2 + 1], p = this.from.p;
    if (i === 0) {
      const from = [2, 1, 0, 3, 6, 4, 7, 9, 12, 10, 13];
      for (let k = 0; k < SKI; k++) this.toLocal(k, p, from[k] * 3, this.near, k * 3);
      this.near[CHEST * 3 + 1] -= NECK[1];
      this.near[CHEST * 3 + 2] -= NECK[2];
      this.near[HEAD * 3 + 1] -= CROWN;
      for (let k = SKI * 3; k < NB * 3; k++) this.near[k] = 0;
    }
    return Math.min(CAPSULE[a * 4 + 3] + CAPSULE[b * 4 + 3], this.closest(a, b));
  }

  private cs = 0;
  private ct = 0;
  /** Distance of two capsule axes; leaves b - a in `res` and the places in (cs, ct). */
  private closest(a: number, b: number): number {
    this.ends(a, 0);
    this.ends(b, 6);
    const g = this.seg;
    const dx = g[3] - g[0], dy = g[4] - g[1], dz = g[5] - g[2], ex = g[9] - g[6], ey = g[10] - g[7], ez = g[11] - g[8];
    const rx = g[0] - g[6], ry = g[1] - g[7], rz = g[2] - g[8];
    const A = dx * dx + dy * dy + dz * dz + 1e-9, E = ex * ex + ey * ey + ez * ez + 1e-9;
    const F = ex * rx + ey * ry + ez * rz, C = dx * rx + dy * ry + dz * rz, B2 = dx * ex + dy * ey + dz * ez;
    const den = A * E - B2 * B2;
    let s = den > 1e-7 * A * E ? clamp((B2 * F - C * E) / den, 0, 1) : 0.5;
    let t = (B2 * s + F) / E;
    if (t < 0) {
      t = 0;
      s = clamp(-C / A, 0, 1);
    } else if (t > 1) {
      t = 1;
      s = clamp((B2 - C) / A, 0, 1);
    }
    this.cs = s;
    this.ct = t;
    res[0] = ex * t - rx - dx * s;
    res[1] = ey * t - ry - dy * s;
    res[2] = ez * t - rz - dz * s;
    return Math.sqrt(res[0] * res[0] + res[1] * res[1] + res[2] * res[2]);
  }

  private keepApart(i: number): void {
    if (i >= OWN_BOOT && this.on[i - OWN_BOOT]) return;
    const { x, gap } = this, a = PAIRS[i * 2], b = PAIRS[i * 2 + 1];
    const reach = (a >= SKI ? 1.15 : 0.5) + (b >= SKI ? 1.15 : 0.5);
    const ex = x[a * 3] - x[b * 3], ey = x[a * 3 + 1] - x[b * 3 + 1], ez = x[a * 3 + 2] - x[b * 3 + 2];
    if (ex * ex + ey * ey + ez * ez > reach * reach) return;
    const full = CAPSULE[a * 4 + 3] + CAPSULE[b * 4 + 3], d = this.closest(a, b);
    if (d >= gap[i]) {
      if (gap[i] < full) gap[i] = Math.min(full, d);
      return;
    }
    if (d < 1e-6) return;
    const nx = res[0] / d, ny = res[1] / d, nz = res[2] / d, g = this.seg, s = this.cs, t = this.ct;
    const ax = g[0] + (g[3] - g[0]) * s - x[a * 3], ay = g[1] + (g[4] - g[1]) * s - x[a * 3 + 1], az = g[2] + (g[5] - g[2]) * s - x[a * 3 + 2];
    const bx = g[6] + (g[9] - g[6]) * t - x[b * 3], by = g[7] + (g[10] - g[7]) * t - x[b * 3 + 1], bz = g[8] + (g[11] - g[8]) * t - x[b * 3 + 2];
    /* Cloth, flesh and a hand that gives way: soft enough not to fight the joints. */
    this.aimAt(ax, ay, az, nx, ny, nz);
    arm[3] = bx;
    arm[4] = by;
    arm[5] = bz;
    size[0] = (gap[i] - d) / (this.heft(a, 0) + this.heft(b, 3) + 1 / (3e4 * H * H));
    this.push(a, 0, -1);
    this.push(b, 3, 1);
  }

  /** Friction and the end of the normal motion at the contacts: snow does not throw anything back. */
  private slide(): void {
    const { v, w, q, cb, cl, cr, plane, press, mu } = this;
    for (let i = 0; i < NC; i++) {
      if (press[i] <= 0) continue;
      const b = cb[i], n = i * 4, o = b * 3, nx = plane[n], ny = plane[n + 1], nz = plane[n + 2];
      rot(q, b, cl[i * 3], cl[i * 3 + 1], cl[i * 3 + 2]);
      const rx = res[0] - nx * cr[i], ry = res[1] - ny * cr[i], rz = res[2] - nz * cr[i];
      let vx = v[o] + w[o + 1] * rz - w[o + 2] * ry, vy = v[o + 1] + w[o + 2] * rx - w[o] * rz, vz = v[o + 2] + w[o] * ry - w[o + 1] * rx;
      const vn = vx * nx + vy * ny + vz * nz;
      if (vn > 0) {
        const p = -vn / this.give(b, rx, ry, rz, nx, ny, nz);
        this.kick(b, rx, ry, rz, nx * p, ny * p, nz * p);
        vx = v[o] + w[o + 1] * rz - w[o + 2] * ry;
        vy = v[o + 1] + w[o + 2] * rx - w[o] * rz;
        vz = v[o + 2] + w[o] * ry - w[o + 1] * rx;
      }
      const load = press[i] / H;
      if (b >= SKI) this.edge(i, b, rx, ry, rz, load);
      else {
        const k = vx * nx + vy * ny + vz * nz;
        this.rub(b, rx, ry, rz, vx - k * nx, vy - k * ny, vz - k * nz, load * mu[i]);
      }
    }
    const s = this.solid;
    if (!s.on) return;
    for (let i = 0; i < FIRST_SKI; i++) {
      if (this.hold[i] <= 0) continue;
      const b = cb[i], o = b * 3;
      rot(q, b, cl[i * 3], cl[i * 3 + 1], cl[i * 3 + 2]);
      const rx = res[0], ry = res[1], rz = res[2];
      this.rub(b, rx, ry, rz, v[o] + w[o + 1] * rz - w[o + 2] * ry - s.vx, v[o + 1] + w[o + 2] * rx - w[o] * rz, v[o + 2] + w[o] * ry - w[o + 1] * rx - s.vz, (0.35 * this.hold[i]) / H);
    }
    s.x += s.vx * H;
    s.z += s.vz * H;
    s.left -= H;
    if (s.left < 0) s.on = false;
  }

  /** Friction impulse against the velocity (vx, vy, vz), at most `most`. */
  private rub(b: number, rx: number, ry: number, rz: number, vx: number, vy: number, vz: number, most: number): void {
    const l = Math.sqrt(vx * vx + vy * vy + vz * vz);
    if (l < 1e-6) return;
    vx /= l;
    vy /= l;
    vz /= l;
    const p = -Math.min(most, l / this.give(b, rx, ry, rz, vx, vy, vz));
    this.kick(b, rx, ry, rz, vx * p, vy * p, vz * p);
  }

  /** A ski glides along its axis and scrapes across it; a tip or tail that points into the snow digs in. */
  private edge(i: number, b: number, rx: number, ry: number, rz: number, load: number): void {
    const { v, w, q, plane } = this, n = i * 4, o = b * 3, nx = plane[n], ny = plane[n + 1], nz = plane[n + 2];
    rot(q, b, 0, 0, -1);
    const dig = res[0] * nx + res[1] * ny + res[2] * nz;
    let fx = res[0] - dig * nx, fy = res[1] - dig * ny, fz = res[2] - dig * nz;
    const l = Math.sqrt(fx * fx + fy * fy + fz * fz);
    if (l < 1e-3) return;
    fx /= l;
    fy /= l;
    fz /= l;
    const sx = fy * nz - fz * ny, sy = fz * nx - fx * nz, sz = fx * ny - fy * nx;
    const free = !this.on[b - SKI], steep = clamp((Math.abs(dig) - 0.2) * 1.6, 0, 0.8);
    const along = free ? MU_BRAKE : MU_GLIDE + steep + SKEW * clamp((this.age - 0.4) * 2, 0, 1);
    const across = free ? MU_BRAKE : MU_EDGE * (this.biteLeft > 0 ? this.bite : 1) + this.mu[0] - MU_CLOTH;
    const vx = v[o] + w[o + 1] * rz - w[o + 2] * ry, vy = v[o + 1] + w[o + 2] * rx - w[o] * rz, vz = v[o + 2] + w[o] * ry - w[o + 1] * rx;
    const a = vx * fx + vy * fy + vz * fz;
    let c = vx * sx + vy * sy + vz * sz;
    if (this.hook !== 0 && this.biteLeft > 0 && !free && (i - FIRST_SKI) % EDGES < 4) c -= this.hook * 0.6 * a;
    this.rub(b, rx, ry, rz, fx * a, fy * a, fz * a, load * along);
    this.rub(b, rx, ry, rz, sx * c, sy * c, sz * c, load * across);
  }

  private damp(): void {
    const { w } = this;
    for (let i = 0; i < 2; i++) if (!this.on[i]) this.topple(SKI + i);
    this.centreVelocity();
    const calm = 1 + 1.5 * clamp((2.5 - Math.hypot(res[0], res[1], res[2])) / 2.5, 0, 1);
    for (let j = 0; j < NJ; j++) {
      const a = PARENT[j] * 3, b = CHILD[j] * 3;
      let x = w[b] - w[a], y = w[b + 1] - w[a + 1], z = w[b + 2] - w[a + 2];
      const l = Math.sqrt(x * x + y * y + z * z);
      if (l < 1e-6) continue;
      x /= l;
      y /= l;
      z /= l;
      const p = (l * Math.min(0.5, DAMP[j] * calm * H)) / (this.giveTurn(PARENT[j], x, y, z) + this.giveTurn(CHILD[j], x, y, z));
      res[0] = x * p;
      res[1] = y * p;
      res[2] = z * p;
      this.invI(CHILD[j]);
      w[b] -= res[0];
      w[b + 1] -= res[1];
      w[b + 2] -= res[2];
      res[0] = x * p;
      res[1] = y * p;
      res[2] = z * p;
      this.invI(PARENT[j]);
      w[a] += res[0];
      w[a + 1] += res[1];
      w[a + 2] += res[2];
    }
  }

  /** A lost ski that stands or leans on something falls over; its brake and the snow take the spin out. */
  private topple(b: number): void {
    const { q, w, plane } = this, o = b * 3, n = (FIRST_SKI + (b - SKI) * EDGES + 4) * 4, nx = plane[n], ny = plane[n + 1], nz = plane[n + 2];
    rot(q, b, 0, 0, -1);
    const d = res[0] * nx + res[1] * ny + res[2] * nz, l = Math.abs(d) < 0.15 ? 0 : -Math.sign(d) * 14 * H;
    w[o] = w[o] * (1 - 5 * H) + (res[1] * nz - res[2] * ny) * l;
    w[o + 1] = w[o + 1] * (1 - 5 * H) + (res[2] * nx - res[0] * nz) * l;
    w[o + 2] = w[o + 2] * (1 - 5 * H) + (res[0] * ny - res[1] * nx) * l;

    /* It does not ride along on the skier but slides off to the side. */
    const { x, v } = this, high = nx * x[o] + ny * x[o + 1] + nz * x[o + 2] - plane[n + 3];
    const dx = x[o] - x[PELVIS * 3], dz = x[o + 2] - x[PELVIS * 3 + 2], far = Math.sqrt(dx * dx + dz * dz) || 1;
    if (high < 0.08 || far > 1.1) return;
    v[o] += (dx / far) * 9 * H;
    v[o + 2] += (dz / far) * 9 * H;
  }

  /** Kinetic energy of body b, J. */
  private moving(b: number): number {
    const { v, w, im, ii } = this, o = b * 3;
    rot(this.q, b, w[o], w[o + 1], w[o + 2], -1);
    return 0.5 * ((v[o] * v[o] + v[o + 1] * v[o + 1] + v[o + 2] * v[o + 2]) / im[b] + (res[0] * res[0]) / ii[o] + (res[1] * res[1]) / ii[o + 1] + (res[2] * res[2]) / ii[o + 2]);
  }

  /** Kinetic energy, J, and the height of the centre of mass, m. */
  energy(): { kinetic: number; height: number; mass: number } {
    let e = 0;
    for (let b = 0; b < NB; b++) e += this.moving(b);
    this.centre();
    return { kinetic: e, height: res[1], mass: this.mass };
  }

  /** Angles of joint j out of its range, rad; 0 inside. For checks. */
  excess(j: number): number {
    const [a, b] = this.angles(j), lo = this.range[j * 2], hi = this.range[j * 2 + 1];
    return HINGE[j] ? Math.max(0, lo - a, a - hi) : Math.max(0, a - lo, Math.abs(b) - hi);
  }

  attached(i: number): boolean {
    return this.on[i];
  }

  /* ------------------------------------------------------------------ output */

  private put(s: SkierState, g: Shape): void {
    const f = (s.ragdollFrames ??= new Float32Array(45));
    for (let i = 0; i < 45; i++) {
      s.ragdoll[i] = g.p[i];
      f[i] = g.f[i];
    }
    for (let i = 0; i < 2; i++) {
      const k = s.skis[i], o = i * 9, m = g.kf;
      k.pos.x = g.k[i * 3];
      k.pos.y = g.k[i * 3 + 1];
      k.pos.z = g.k[i * 3 + 2];
      k.right.x = m[o];
      k.right.y = m[o + 1];
      k.right.z = m[o + 2];
      k.up.x = m[o + 3];
      k.up.y = m[o + 4];
      k.up.z = m[o + 5];
      k.fwd.x = -m[o + 6];
      k.fwd.y = -m[o + 7];
      k.fwd.z = -m[o + 8];
      k.load = k.slip = k.flex = 0;
      k.contact = false;
    }
    s.speed = Math.hypot(s.vel.x, s.vel.y, s.vel.z);
    s.g = s.curvature = s.airTime = 0;
  }

  /** Reads the pose of the bodies at the present moment into g. */
  private read(g: Shape): void {
    const { x, q, v, w } = this, a = this.stopped ? 0 : this.acc;
    for (let i = 0; i < RAGDOLL_POINTS; i++) {
      const b = this.pb[i], o = b * 3;
      rot(q, b, this.pl[i * 3], this.pl[i * 3 + 1], this.pl[i * 3 + 2]);
      g.p[i * 3] = x[o] + res[0] + (v[o] + w[o + 1] * res[2] - w[o + 2] * res[1]) * a;
      g.p[i * 3 + 1] = x[o + 1] + res[1] + (v[o + 1] + w[o + 2] * res[0] - w[o] * res[2]) * a;
      g.p[i * 3 + 2] = x[o + 2] + res[2] + (v[o + 2] + w[o] * res[1] - w[o + 1] * res[0]) * a;
    }
    toMatrix(q, PELVIS, g.f, 0);
    toMatrix(q, CHEST, g.f, 9);
    toMatrix(q, HEAD, g.f, 18);
    for (let i = 0; i < 2; i++) {
      const b = SKI + i, o = b * 3;
      if (this.on[i]) toMatrix(q, b, g.f, 27 + i * 9);
      else {
        mul(q, SHANK + i, this.bootQ, i, 1);
        qa[0] = res[0];
        qa[1] = res[1];
        qa[2] = res[2];
        qa[3] = res[3];
        toMatrix(qa, 0, g.f, 27 + i * 9);
      }
      toMatrix(q, b, g.kf, i * 9);
      for (let k = 0; k < 3; k++) g.k[i * 3 + k] = x[o + k] - g.kf[i * 9 + 3 + k] * 0.015 + v[o + k] * a;
    }
  }

  write(s: SkierState): void {
    if (this.rising) return this.writeRise(s);
    this.read(this.now);
    this.centreVelocity();
    s.vel.x = res[0];
    s.vel.y = res[1];
    s.vel.z = res[2];
    this.centre();
    const a = this.acc, d = this.drift, l = Math.exp(-((this.age / 0.25) ** 2));
    s.com.x = res[0] + s.vel.x * a + d[0] * l;
    s.com.y = res[1] + s.vel.y * a + d[1] * l;
    s.com.z = res[2] + s.vel.z * a + d[2] * l;
    this.put(s, this.now);
  }

  /* ------------------------------------------------------------------ getting up */

  /** Plans the way from lying to the stance of `s`, which already stands where the skier will ski on. */
  rise(s: SkierState, terrain: TerrainSampler): void {
    const { from, via, to } = this;
    this.read(from);
    this.centre();
    for (let k = 0; k < 3; k++) this.riseCom[k] = (k === 0 ? res[0] : k === 1 ? res[1] : res[2]) - from.p[6 + k];
    this.stance(to, s, 22 * DEG, false);
    this.riseCom[3] = s.com.x - to.p[6];
    this.riseCom[4] = s.com.y - to.p[7];
    this.riseCom[5] = s.com.z - to.p[8];

    /* Crouched over the skis, one hand still on the snow uphill. */
    via.k.set(to.k);
    via.kf.set(to.kf);
    const n = terrain.surface(s.com.x, s.com.z, this.surf);
    const nx = n.nx, ny = n.ny, nz = n.nz;
    const m = this.frame, fx = -to.kf[6], fy = -to.kf[7], fz = -to.kf[8];
    /* Up the slope, across the skis; on the flat to the side on which the body lies. */
    let ux = -nx, uz = -nz;
    if (Math.hypot(ux, uz) < 0.08) {
      ux = from.p[6] - s.com.x;
      uz = from.p[8] - s.com.z;
    }
    const uphill = ux * to.kf[0] + uz * to.kf[2] >= 0 ? 1 : -1;
    const rx = to.kf[0] * uphill, ry = to.kf[1] * uphill, rz = to.kf[2] * uphill;
    basis(m, 0, nx + rx * 0.22, ny + ry * 0.22, nz + rz * 0.22, to.kf[0], to.kf[1], to.kf[2]);
    this.pitched(via.f, 0, 34 * DEG);
    this.pitched(via.f, 9, 62 * DEG);
    this.pitched(via.f, 18, 20 * DEG);
    for (let j = 0; j < 18; j++) via.f[27 + j] = via.kf[j];
    const cx = (to.k[0] + to.k[3]) / 2, cy = (to.k[1] + to.k[4]) / 2, cz = (to.k[2] + to.k[5]) / 2;
    via.p[6] = cx + nx * 0.46 - fx * 0.2 + rx * 0.1;
    via.p[7] = cy + ny * 0.46 - fy * 0.2 + ry * 0.1;
    via.p[8] = cz + nz * 0.46 - fz * 0.2 + rz * 0.1;
    this.limitLegs(via);
    this.trunk(via);
    for (let i = 0; i < 2; i++) {
      const h = (3 + i * 3) * 3, sd = i ? 1 : -1, low = sd === uphill;
      for (let k = 0; k < 3; k++) {
        const r = to.kf[k] * sd, up = via.p[h + k];
        via.p[h + 6 + k] = low ? up + r * 0.18 - (k === 0 ? nx : k === 1 ? ny : nz) * 0.42 : up + r * 0.1 - to.kf[6 + k] * 0.32 - to.kf[3 + k] * 0.26;
      }
      this.arm(via, i);
      this.leg(via, i);
    }

    /*
     * Way of the skis; via.kf is free from here on and holds their direction before the last turn. A ski rolls about its
     * own length until it lies on its base. One that stayed far up the slope comes gliding down to the skier, the lower first.
     */
    this.riseTime = 1.15;
    for (let i = 0; i < 2; i++) {
      const o = i * 3, j = i * 9, dx = to.k[o] - from.k[o], dz = to.k[o + 2] - from.k[o + 2], d = Math.hypot(dx, dz);
      const far = !this.on[i] && d > GLIDE;
      this.arrive[i] = 0;
      if (far) {
        this.riseTime = 1.6;
        this.arrive[i] = to.k[o + 1] <= to.k[4 - o] ? 0.6 : 0.76;
        const side = i ? 0.35 : -0.35;
        from.k[o] = to.k[o] - (dx / d) * GLIDE - to.kf[j + 6] * side;
        from.k[o + 2] = to.k[o + 2] - (dz / d) * GLIDE - to.kf[j + 8] * side;
      }
      const q = terrain.surface(from.k[o], from.k[o + 2], this.surf);
      let ax = far ? dx : -from.kf[j + 6], ay = far ? 0 : -from.kf[j + 7], az = far ? dz : -from.kf[j + 8];
      if (far) {
        from.k[o + 1] = q.h + 0.01;
        const tip = ax * to.kf[j + 6] + az * to.kf[j + 8] <= 0 ? 1 : -1;
        ax *= tip;
        az *= tip;
        ay = -(ax * q.nx + az * q.nz) / q.ny;
      }
      const x = ay * q.nz - az * q.ny, y = az * q.nx - ax * q.nz, z = ax * q.ny - ay * q.nx;
      if (Math.hypot(x, y, z) > 0.2) basis(via.kf, j, q.nx, q.ny, q.nz, x, y, z);
      if (far) for (let k = 0; k < 9; k++) from.kf[j + k] = via.kf[j + k];
    }
    this.rising = 1e-6;
  }

  /** True when the skier stands. */
  riseStep(dt: number, terrain: TerrainSampler): boolean {
    this.rising += dt;
    const g = this.now, { from, via, to } = this, t = this.rising / this.riseTime;
    /* Gather over the skis, then push up; the two halves overlap. */
    const a = smooth(t / 0.58), b = smooth((t - 0.42) / 0.58), ski = smooth(t / 0.5);
    const mix = (x: number, y: number, z: number) => (x + (y - x) * a) + (z - y) * b;
    for (let k = 6; k < 9; k++) g.p[k] = mix(from.p[k], via.p[k], to.p[k]);
    for (let j = 0; j < 27; j += 9) {
      slerp(g.f, from.f, via.f, j, a);
      slerp(g.f, g.f, to.f, j, b);
    }
    const s = terrain.surface(g.p[6], g.p[8], this.surf);
    const nx = s.nx, ny = s.ny, nz = s.nz, h = s.h;
    const lift = Math.max(0, 0.125 - (g.p[7] - h) * ny);
    g.p[6] += nx * lift;
    g.p[7] += ny * lift;
    g.p[8] += nz * lift;
    this.trunk(g);
    for (let i = 0; i < 2; i++) {
      const o = i * 3, f = 27 + i * 9;
      const u = this.arrive[i] ? Math.min(1, t / this.arrive[i]) : 0, way = u ? 1 - (1 - u) ** 2.2 : ski;
      if (this.on[i] && from.kf[i * 9 + 3] * nx + from.kf[i * 9 + 4] * ny + from.kf[i * 9 + 5] * nz > 0.3) slerp(g.kf, from.kf, to.kf, i * 9, ski);
      else {
        slerp(g.kf, from.kf, via.kf, i * 9, smooth(t / 0.3));
        slerp(g.kf, g.kf, to.kf, i * 9, u ? smooth(u * 2 - 1) : smooth((t - 0.14) / 0.36));
      }
      if (this.on[i]) for (let k = 0; k < 9; k++) g.f[f + k] = g.kf[i * 9 + k];
      else slerp(g.f, from.f, to.f, f, ski);
      for (let k = 0; k < 3; k++) g.k[o + k] = from.k[o + k] + (to.k[o + k] - from.k[o + k]) * way;
      this.above(g, i, terrain);
      /* The boot of a released ski comes along the hip and steps into the binding. */
      const an = (11 + i * 3) * 3, hp = (9 + i * 3) * 3;
      if (this.on[i]) this.ankle(g, i);
      else
        for (let k = 0; k < 3; k++) {
          const e = to.k[o + k] + to.kf[i * 9 + 3 + k] * ANKLE_UP + to.kf[i * 9 + 6 + k] * ANKLE_BACK;
          g.p[an + k] = from.p[an + k] + (e - from.p[an + k]) * ski;
        }
      const dx = g.p[an] - g.p[hp], dy = g.p[an + 1] - g.p[hp + 1], dz = g.p[an + 2] - g.p[hp + 2], d = Math.hypot(dx, dy, dz) || 1;
      const c = clamp(d, 0.22, REACH) / d - 1;
      g.p[an] += dx * c;
      g.p[an + 1] += dy * c;
      g.p[an + 2] += dz * c;
      if (this.on[i]) {
        g.k[o] += dx * c;
        g.k[o + 1] += dy * c;
        g.k[o + 2] += dz * c;
        this.above(g, i, terrain);
        this.ankle(g, i);
      }
      this.bendClear(g.p, hp, an, L_THIGH, L_SHANK, -g.f[f + 6], -g.f[f + 7], -g.f[f + 8], h, 0.06);
      const w = (5 + i * 3) * 3;
      for (let k = 0; k < 3; k++) {
        /* Hands move with the shoulders. */
        const q = w - 6 + k;
        g.p[w + k] = g.p[q] + mix(from.p[w + k] - from.p[q], via.p[w + k] - via.p[q], to.p[w + k] - to.p[q]);
      }
      const low = Math.max(0, 0.05 - ((g.p[w] - g.p[6]) * nx + (g.p[w + 1] - h) * ny + (g.p[w + 2] - g.p[8]) * nz));
      g.p[w] += nx * low;
      g.p[w + 1] += ny * low;
      g.p[w + 2] += nz * low;
      const sd = i ? 1 : -1, c9 = g.f;
      this.bendClear(g.p, w - 6, w, L_UPPER, L_FORE, c9[9] * sd * 0.7 - c9[12] * 0.7 + c9[15] * 0.25, c9[10] * sd * 0.7 - c9[13] * 0.7 + c9[16] * 0.25,
        c9[11] * sd * 0.7 - c9[14] * 0.7 + c9[17] * 0.25, h, 0.04);
    }
    return t >= 1;
  }

  /** Lifts ski i until neither end is under the snow. */
  private above(g: Shape, i: number, terrain: TerrainSampler): void {
    const o = i * 3, f = i * 9, k = g.k, m = g.kf;
    for (let n = 0; n < 2; n++) {
      let low = 0;
      for (let e = 0; e < 3; e++) {
        const l = e === 2 ? 0 : -this.skiEnds[e];
        const s = terrain.surface(k[o] + m[f + 6] * l, k[o + 2] + m[f + 8] * l, this.rim);
        low = Math.max(low, (s.h - k[o + 1] - m[f + 7] * l) * s.ny + 0.005);
      }
      k[o + 1] += low;
    }
  }
  private readonly rim: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };

  /** Middle joint of a limb, turned up out of the snow where its usual side lies below it. */
  private bendClear(p: Float64Array, a: number, b: number, l1: number, l2: number, hx: number, hy: number, hz: number, h: number, r: number): void {
    const { surf } = this;
    for (let n = 0; n < 5; n++) {
      this.bendAt(p, a, b, l1, l2, hx, hy, hz);
      const c = (p[a + 3] - p[6]) * surf.nx + (p[a + 4] - h) * surf.ny + (p[a + 5] - p[8]) * surf.nz;
      if (c > r) return;
      hx += surf.nx * 0.6;
      hy += surf.ny * 0.6;
      hz += surf.nz * 0.6;
    }
  }

  private writeRise(s: SkierState): void {
    const g = this.now, c = this.riseCom, b = smooth(this.rising / this.riseTime);
    s.com.x = g.p[6] + c[0] + (c[3] - c[0]) * b;
    s.com.y = g.p[7] + c[1] + (c[4] - c[1]) * b;
    s.com.z = g.p[8] + c[2] + (c[5] - c[2]) * b;
    s.vel.x = s.vel.y = s.vel.z = 0;
    this.put(s, g);
  }
}
