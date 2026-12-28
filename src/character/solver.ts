/**
 * Pose solver: turns a SkierState into joint frames. Everything is relative to the centre of mass, so that
 * single-precision bone matrices stay exact far from the world origin.
 *
 * Order: boots are fixed by the skis -> the pelvis is placed so that the segment masses put the body CoM on the
 * physics CoM -> torso pitch is the free variable that keeps the shanks inside the stiff boot cuffs (that is how a
 * real skier balances fore and aft) -> legs by two-bone IK with the shank kept in the plane of its boot -> spine,
 * head, arms, poles.
 */
import type { BodyPose, BodyShape, LiftStance, LiftType, SkiState, SkierState } from '../core/types';
import { ANKLE_Y, ANKLE_Z, L_FORE, L_SHANK, L_THIGH, L_UPPER, POLE_LEN, SOLE_H } from './dims';
import { RIG } from './rigdata';
import {
  Lag, Spring, at, basisYX, clamp, copy, copyMat, cross, dot, lag, len, lerp, mad, mat, mix, mixMat, norm, ortho, perp,
  rotate, scale, set, smooth, sub, swing, vec, type Mat, type Vec,
} from './math3';
import { Poling } from './poling';
import { Posture, carryPole } from './posture';
import { Riding } from './riding';
import { Walking } from './walking';

export const B = {
  pelvis: 0, spine1: 1, spine2: 2, chest: 3, neck: 4, head: 5,
  /** Per side: + 9 * side (0 = left, 1 = right). */
  clav: 6, armRoot: 7, arm0: 8, arm1: 9, elbow: 10, fore0: 11, fore1: 12, hand: 13, pole: 14,
  /** Per side: + 11 * side. */
  hip: 24, thigh0: 25, thigh1: 26, knee: 27, shank: 28, foot: 29, ski0: 30,
  hem: 46,
  /** Loop around the wrist, + side. */
  strap: 52,
} as const;
export const SKI_BONES = 5;
export const HEM_BONES = 6;
export const BONES = 54;
/** Bone positions along the ski as a fraction of the half length, tail to tip. */
export const SKI_S = [-0.86, -0.45, 0, 0.45, 0.86] as const;

const R = RIG.rest;
const J = RIG.bind;

/** Segment masses as fractions of the 79.6 kg body (de Leva 1996, men); 1.8 kg of boot added to each foot. */
const BODY = 79.6;
const BOOT = 1.8 / BODY;
const M = { head: 0.0694, upper: 0.1596, mid: 0.1633, lower: 0.1117, arm: 0.0271, fore: 0.0162, hand: 0.0061,
  thigh: 0.1416, shank: 0.0433, foot: 0.0137 + BOOT };
const M_SUM = M.head + M.upper + M.mid + M.lower + 2 * (M.arm + M.fore + M.hand + M.thigh + M.shank + M.foot);
/** Body with skis. */
const M_ALL = M_SUM + (2 * 3.4) / BODY;
/** Mass that moves rigidly with the pelvis when only the pelvis is shifted. */
const M_PELVIS = M.head + M.upper + M.mid + M.lower + 2 * (M.arm + M.fore + M.hand) + 2 * M.thigh * 0.62;

const DEG = Math.PI / 180;
const REACH = (L_THIGH + L_SHANK) * 0.9965;
/** Sideways give of the boot shaft, rad. */
const BOOT_GIVE = 0.07;
/** Share of the lean that is taken back by bending sideways at the hips; at rest and in a plough it is more. */
const BEND = 0.32;
/** Side bend for each radian the boots are tipped further than the body leans. */
const BEND_TIP = 1.6;
/** Hand at this distance from the shoulder, m: the elbow is bent by 55 degrees. Farther out the arm gives way softly. */
const EASY = 0.47;
/** Trunk ahead of shins that run parallel to it, and its pitch in a downhill tuck (rad and degrees). */
const SPINE = 0.05;
const TUCK_PITCH = 68;
/** Sudden change of the acceleration that throws the arms out, and that throws them out fully, m/s2. A hard turn stays below. */
const KNOCK = [10, 20] as const;
/** Share of the bend that the shins still take once the cuffs press. */
const FLEX = 0.24;
/** Stiffness of the thigh against turning in the hip, as a share of the one of the boot against tipping sideways. */
const HIP_GIVE = 0.25;
const KNEE_MIN = Math.sqrt(L_THIGH ** 2 + L_SHANK ** 2 - 2 * L_THIGH * L_SHANK * Math.cos(42 * DEG));

function off(a: readonly number[], b: readonly number[]): Vec {
  return vec(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
const O = {
  spine1: off(R.spine1, R.pelvis), spine2: off(R.spine2, R.spine1), chest: off(R.chest, R.spine2),
  neck: off(R.neck, R.chest), head: off(R.head, R.neck),
  hip: [off(R.hip0, R.pelvis), off(R.hip1, R.pelvis)],
  clav: [off(R.clav0, R.chest), off(R.clav1, R.chest)],
  sh: [off(R.shoulder0, R.clav0), off(R.shoulder1, R.clav1)],
};
/** Fastest turn of a wrist that lifts a pole out of the snow, rad/s. */
const WRIST_RATE = 7;
/** Pull to the outside on a pole that points against the way it wants to hang. */
const ROUND = 0.8;
const UP = vec(0, 1, 0);

export interface ArmPose {
  /** Where the pole of this side is held: in its own hand unless the other one carries it. */
  held: Vec; clav: Vec; clavB: Mat; shoulder: Vec; elbow: Vec; wrist: Vec; hinge: Vec; handB: Mat; grip: Vec; pole: Vec; poleB: Mat;
}
export interface LegPose { hip: Vec; knee: Vec; ankle: Vec; foot: Vec; footB: Mat }
export interface SkiPose { pos: Vec; B: Mat; flex: number; half: number }

const newArm = (): ArmPose => ({ held: vec(), clav: vec(), clavB: mat(), shoulder: vec(), elbow: vec(), wrist: vec(), hinge: vec(1),
  handB: mat(), grip: vec(), pole: vec(0, -1, 0), poleB: mat() });
const newLeg = (): LegPose => ({ hip: vec(), knee: vec(), ankle: vec(), foot: vec(), footB: mat() });
const newSki = (): SkiPose => ({ pos: vec(), B: mat(), flex: 0, half: 0.85 });

export interface SolverMetrics {
  /** Distance between the body CoM and the physics CoM, m. */
  comError: number;
  /** Distance of the ankle from its place in the boot, m. */
  footError: number;
  /** Knee flexion, degrees, left and right. */
  knee: [number, number];
  /** Forward lean of the shanks relative to the ski normal, degrees. */
  shank: [number, number];
  /** Sideways lean of the shanks out of the boot plane, degrees. */
  shankSide: [number, number];
  torsoPitch: number;
  /** Lowest pole tip above the snow plane, m. */
  poleClear: number;
}

const a1 = vec(), a2 = vec(), a3 = vec(), a4 = vec(), a5 = vec(), a6 = vec(), a7 = vec(), a8 = vec();
const m1 = mat(), m2 = mat(), m3 = mat();

/** Two-bone IK. Returns the middle joint; `hinge` gets the unit normal of the bending plane. */
function twoBone(root: Vec, end: Vec, l1: number, l2: number, pole: Vec, mid: Vec, hinge: Vec): void {
  sub(a1, end, root);
  let d = len(a1);
  scale(a1, a1, 1 / (d || 1));
  d = clamp(d, Math.abs(l1 - l2) + 0.03, (l1 + l2) * 0.9985);
  mad(end, root, a1, d);
  const c = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const s = Math.sqrt(1 - c * c);
  perp(a2, pole, a1);
  mad(mid, root, a1, l1 * c);
  mad(mid, mid, a2, l1 * s);
  // upper limb x lower limb: +X for an arm hanging down with the forearm forward
  cross(hinge, a2, a1);
  norm(hinge, hinge);
}

/** Pushes point p out of the capsule a-b; keeps it unchanged outside. Returns whether it moved. */
function pushOut(p: Vec, a: Vec, b: Vec, r: number, soft = 0.02): boolean {
  sub(a5, b, a);
  const t = clamp(((p[0] - a[0]) * a5[0] + (p[1] - a[1]) * a5[1] + (p[2] - a[2]) * a5[2]) / (dot(a5, a5) || 1), 0, 1);
  mad(a6, a, a5, t);
  sub(a7, p, a6);
  const d = len(a7);
  if (d >= r + soft || d < 1e-5) return false;
  // C1 smooth maximum of d and r
  const x = d - r + soft;
  mad(p, a6, a7, (x < 0 ? r : r + (x * x) / (4 * soft)) / d);
  return true;
}

/** Roll of the forearm that is left of one that is asked for, rad: all of it up to 55 degrees, 65 at most, none at 180. */
const rolled = (x: number): number => {
  if (x < 0.96) return x;
  const u = (x - 0.96) / (Math.PI - 0.96);
  return 0.96 * (1 - u) * (1 - u) * (1 + 2 * u) + (Math.PI - 0.96) * u * (1 - u) * (1 - u);
};

export class PoseSolver {
  readonly pelvis = vec();
  readonly spine1 = vec();
  readonly spine2 = vec();
  readonly chest = vec();
  readonly neck = vec();
  readonly head = vec();
  readonly BP = mat();
  readonly B1 = mat();
  readonly B2 = mat();
  readonly BC = mat();
  readonly BN = mat();
  readonly BH = mat();
  readonly arms = [newArm(), newArm()] as const;
  readonly legs = [newLeg(), newLeg()] as const;
  readonly skis = [newSki(), newSki()] as const;
  /** Where the skis or, on foot, the boots of the state stand. */
  readonly floor = [vec(), vec()] as const;
  /** Bend of the chest over the pelvis: to the right and forward, sine of the angle. */
  readonly bend = { side: 0, front: 0 };
  private readonly hemLift = new Float64Array(HEM_BONES);
  readonly hem: Vec[] = Array.from({ length: HEM_BONES }, () => vec(0, -1, 0));

  /** World frames of all bones: position (3) and column-major basis (9). */
  readonly pos = new Float64Array(BONES * 3);
  readonly rot = new Float64Array(BONES * 9);
  readonly metrics: SolverMetrics = { comError: 0, footError: 0, knee: [0, 0], shank: [0, 0], shankSide: [0, 0],
    torsoPitch: 0, poleClear: 1 };
  /** Optional ground height for exact pole contact; the plane through the skis is used otherwise. */
  ground: ((x: number, z: number) => number) | null = null;
  /** Poles are drawn and simulated; false keeps the hands free. */
  polesHeld = true;
  time = 0;
  /** Mass of one ski with plate and binding, kg. The physics CoM includes the skis. */
  skiMass = 3.4;

  seed: number;
  /** Snow frame: normal, along the skis, to the right. */
  readonly N = vec(0, 1, 0);
  readonly F = vec(0, 0, -1);
  readonly RT = vec(1, 0, 0);
  mid = vec();
  readonly vel = vec();
  private prevVel = vec();
  acc = vec();
  private steady = vec();
  /** Balance reaction after a knock, 0..1, and the side from which it came, -1 left .. 1 right. */
  private alarm = 0;
  private hitSide = 0;
  /** What a beginner has not learned yet, 0..1: shins into the cuffs, eyes ahead, quiet arms, hips and shoulders apart. */
  private raw = 0;
  /** How this person carries the arms (width, height) and the trunk, -1..1. */
  private readonly own: readonly number[];
  /** World position of the root, normally the physics CoM. */
  readonly origin = vec();
  private prevOrigin = vec();
  theta = 0.5;
  rho = 0;
  psi = 0;
  /** Converged pitch and lateral trim before smoothing: warm start of the next solve. */
  private thetaS = 0.5;
  private trimS = 0;
  private lagTheta = new Lag();
  private lagTrim = new Lag();
  private lagRho = new Lag();
  private lagBend = new Lag();
  private lagPsi = new Lag();
  private lagLook = [new Lag(), new Lag()];
  private side = 0;
  /** Leg length left before the straighter leg reaches its limit, m. */
  private slack = 1;
  iters = 0;
  /** Estimated change of the balance residual per radian of torso pitch. */
  private slope = -0.8;
  private wAir = 0;
  private wTuck = 0;
  wIdle = 0;
  private wPose = 0;
  private look = new Float64Array(2);
  private armCom = vec();
  private armLag = 1;
  started = false;
  private lastMode = '';
  private fade = 0;
  private fadeLen = 0;
  /** Boots and skis stand in the snow on both sides of the change. */
  private keepFeet = true;
  private sinks = false;
  private fadePos = new Float64Array(BONES * 3);
  private fadeRot = new Float64Array(BONES * 9);
  private handS = [new Spring(3, 26, 0.9), new Spring(3, 26, 0.9)];
  private poleS = [new Spring(3, 13, 0.62), new Spring(3, 13, 0.62)];
  private hemS = Array.from({ length: HEM_BONES }, () => new Spring(3, 17, 0.45));
  private bob = new Spring(2, 15, 0.5);
  private bobT = new Float64Array(2);
  private planted = [false, false];
  private plantPt = [vec(), vec()];
  private poseArms = Array.from({ length: 4 }, () => vec(0, -1, 0));
  seatM: ArrayLike<number> | null = null;
  private seatKind: LiftType = 'chair_lift';
  full = true;

  private readonly poling: Poling;
  private readonly posture: Posture;
  private readonly walking: Walking;
  private readonly riding: Riding;

  constructor(seed = 1) {
    this.seed = ((Math.sin(seed * 127.1) * 43758.5453) % 1 + 1) % 1;
    this.own = [37.7, 71.3, 113.9].map((k) => ((this.seed * k) % 1) * 2 - 1);
    this.poling = new Poling(this, this.seed);
    this.posture = new Posture(this, this.seed);
    this.walking = new Walking(this, this.seed);
    this.riding = new Riding(this, this.seed);
  }

  /** `phase` other than 'ride' puts the skier on the snow under the seat point. */
  setSeat(m: ArrayLike<number> | null, kind: LiftType = 'chair_lift', phase: 'board' | 'ride' | 'exit' = 'ride'): void {
    this.seatM = m;
    this.seatKind = kind;
    this.onSnow = kind === 'drag_lift' || kind === 'magic_carpet' || phase !== 'ride';
    this.towing = kind === 'drag_lift' && phase === 'ride';
  }
  /** Takes the place from the state that a lift writes for the people who use it. */
  follow(l: LiftStance): void {
    const cabin = l.kind !== 'chair_lift' && l.kind !== 'drag_lift' && l.kind !== 'magic_carpet';
    this.setSeat(l.seat, l.kind, cabin ? 'ride' : l.phase === 'queue' ? 'board' : l.phase);
  }
  private onSnow = false;
  private towing = false;
  private towed: SkierState | null = null;
  private towSlope = 0;
  private readonly behind = new Lag();

  /** Skis and CoM for a skier standing on the snow below a lift's seat point; the physics does not run there. */
  private stand(state: SkierState, dt: number): SkierState {
    const m = this.seatM as ArrayLike<number>, v = state.vel;
    if (!this.towed) {
      const ski = (): SkiState => ({ pos: { x: 0, y: 0, z: 0 }, fwd: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 0, z: 0 }, right: { x: 0, y: 0, z: 0 },
        edge: 0, load: 400, slip: 0, flex: 0, contact: true, segments: new Float32Array(0) });
      this.towed = { ...state, com: { x: 0, y: 0, z: 0 }, skis: [ski(), ski()], flexion: [0.3, 0.3], polePlant: [0, 0], mode: 'ski', carry: 0,
        gait: { kind: 'none', phase: 0, side: 0, speed: 0 }, stroke: -1, spring: 0, lean: 0, angulation: 0, foreAft: 0, counter: 0, tuck: 0, wedge: 0, g: 1, airTime: 0, curvature: 0, skid: 0 };
    }
    const t = this.towed, h = Math.sqrt(v.x * v.x + v.z * v.z);
    t.vel = v;
    t.time = state.time;
    t.lift = state.lift;
    /* in the line and on a belt people stand, behind a bar they glide */
    const waits = !!state.lift && (state.lift.phase !== 'ride' || this.seatKind === 'magic_carpet');
    t.speed = t.gait.speed = waits ? state.speed : Math.max(1, state.speed);
    t.gait.phase = (t.gait.phase + (state.speed * dt) / 0.7) % 1;
    const slope = h > 0.4 ? clamp(v.y / h, -0.7, 0.7) : 0;
    this.towSlope += (slope - this.towSlope) * lag(dt, 0.25);
    const l = Math.sqrt(m[8] * m[8] + m[10] * m[10]) || 1, hx = -m[8] / l, hz = -m[10] / l;
    const c = 1 / Math.sqrt(1 + this.towSlope * this.towSlope), n = this.towSlope * c;
    const k = this.seatKind, drop = k === 'chair_lift' ? 0.48 : k === 'drag_lift' ? 0.9 : 0;
    // the bar pulls from between the legs: the body stays behind it
    const back = this.behind.step(this.towing ? 0.17 : 0, dt, 0.16);
    const x = m[12] - hx * back, y = m[13] - drop - this.towSlope * back, z = m[14] - hz * back;
    for (let i = 0; i < 2; i++) {
      const s = t.skis[i], q = i ? 1 : -1, a = 0.115 * q, b = 0.03 * q;
      s.fwd.x = hx * c; s.fwd.y = n; s.fwd.z = hz * c;
      s.up.x = -hx * n; s.up.y = c; s.up.z = -hz * n;
      s.right.x = -hz; s.right.y = 0; s.right.z = hx;
      s.pos.x = x - hz * a + s.fwd.x * b;
      s.pos.y = y + s.fwd.y * b;
      s.pos.z = z + hx * a + s.fwd.z * b;
    }
    // upright against gravity rather than against the slope
    t.com.x = x - hx * n * 0.35 + hx * 0.045;
    t.com.y = y + 0.975;
    t.com.z = z - hz * n * 0.35 + hz * 0.045;
    return t;
  }

  reset(): void {
    this.started = false;
    this.fade = this.raised[0] = this.raised[1] = this.alarm = 0;
    this.poling.reset();
    this.posture.reset();
    this.walking.reset();
    this.riding.reset();
    for (const s of [...this.handS, ...this.poleS, ...this.hemS, this.behind, this.pulled, this.bob, this.lagTheta, this.lagTrim, this.lagRho, this.lagBend, this.lagPsi, ...this.lagLook]) s.reset();
  }

  /** `full` = false skips look, hem and pole detail for far crowd members. */
  update(state: SkierState, dt: number, pose: BodyPose | null = null, full = true): void {
    dt = clamp(dt, 0, 0.25);
    const seated = this.seatM !== null && (!this.onSnow || (this.seatKind === 'chair_lift' && !!state.lift && state.lift.sit > 0));
    if (this.seatM && !seated) state = this.stand(state, dt);
    this.full = full;
    this.armLag = lag(dt, 0.015);
    const c = state.com;
    copy(this.prevOrigin, this.origin);
    set(this.origin, c.x, c.y, c.z);
    const jump = Math.sqrt((c.x - this.prevOrigin[0]) ** 2 + (c.y - this.prevOrigin[1]) ** 2 + (c.z - this.prevOrigin[2]) ** 2);
    if (this.started && jump > 4 + state.speed * dt * 3) this.reset();
    const first = !this.started;
    if (first) dt = 1;
    this.time += first ? 0 : dt;
    const key = state.mode === 'crash' ? 'crash' : seated ? 'lift' : this.seatM ? 'tow' : state.mode === 'walk' || state.carry > 0 ? 'foot' : 'ski';
    if (!first && key !== this.lastMode) {
      /* the old pose goes on in the world, also when a lift hands over a centre of mass that lies elsewhere in the body */
      set(a1, this.prevOrigin[0] + state.vel.x * dt - c.x, this.prevOrigin[1] + state.vel.y * dt - c.y, this.prevOrigin[2] + state.vel.z * dt - c.z);
      const near = len(a1) < 0.8 ? 1 : 0;
      for (let i = 0; i < this.pos.length; i++) this.fadePos[i] = this.pos[i] + a1[i % 3] * near;
      this.fadeRot.set(this.rot);
      this.fade = this.fadeLen = key === 'crash' ? (this.lastMode === 'ski' && this.continues(state) ? 0 : 0.12) : 0.45;
      if (this.lastMode === 'foot') this.walking.reset();
      if (key === 'lift') this.riding.reset(this.lastMode === 'foot');
      const lifted = this.lastMode === 'lift' || this.lastMode === 'tow';
      this.keepFeet = !lifted && (key === 'ski' || (key === 'foot' && this.lastMode === 'ski'));
      this.sinks = key === 'lift' && this.lastMode === 'ski';
    } else if (this.fade > 0 && this.sinks) {
      /* the centre of mass goes down into the seat, the pose that stood on the snow does not */
      const up = this.prevOrigin[1] - c.y;
      for (let i = 1; i < this.pos.length; i += 3) this.fadePos[i] += up;
    }
    this.lastMode = key;
    set(this.vel, state.vel.x, state.vel.y, state.vel.z);
    if (first) copy(this.prevVel, this.vel);
    if (dt > 1e-4 && !first) {
      const k = lag(dt, 0.05);
      for (let i = 0; i < 3; i++) this.acc[i] += (clamp((this.vel[i] - this.prevVel[i]) / dt, -60, 60) - this.acc[i]) * k;
      this.feel(state, dt);
    }
    copy(this.prevVel, this.vel);

    const kp = pose && pose.confidence > 0.35 && key === 'ski' ? smooth(0.35, 0.7, pose.confidence) : 0;
    this.wPose += (kp - this.wPose) * lag(dt, 0.18);
    if (key === 'crash') this.crash(state, dt);
    else {
      this.readSkis(state, dt);
      if (seated) this.ride(state, dt);
      else if (key === 'foot') this.foot(state, dt);
      else this.ski(state, dt, pose);
    }
    this.hemUpdate(dt);
    this.emit();
    if (this.fade > 0) {
      this.fade -= dt;
      const t = smooth(0, 1, 1 - this.fade / this.fadeLen);
      if (this.fade > 0) this.crossfade(t, this.keepFeet);
    }
    this.started = true;
    this.shape.live = key === 'ski' || key === 'foot';
    if (this.shape.live) this.report();
  }

  /** A knock, a hard landing: whoever is thrown off balance spreads the arms and takes them back slowly. */
  private feel(state: SkierState, dt: number): void {
    const { acc, steady, RT } = this, k = lag(dt, 0.08);
    let d = 0;
    for (let i = 0; i < 3; i++) {
      steady[i] += (acc[i] - steady[i]) * k;
      d += (acc[i] - steady[i]) ** 2;
    }
    d = Math.sqrt(d);
    const on = state.mode === 'ski' || state.mode === 'air' ? smooth(KNOCK[0], KNOCK[1], d) * (1 - this.wTuck) : 0;
    if (on > this.alarm) this.hitSide = clamp((-(acc[0] - steady[0]) * RT[0] - (acc[1] - steady[1]) * RT[1] - (acc[2] - steady[2]) * RT[2]) / d, -1, 1);
    this.alarm += (on - this.alarm) * lag(dt, on > this.alarm ? 0.05 : 0.45);
    this.raw = 1 - smooth(0.12, 0.5, state.skill ?? 1);
  }

  /** The drawn pose, for the physics of a fall. */
  readonly shape: BodyShape = { live: false, points: new Float64Array(45), frames: new Float64Array(45), poles: new Float64Array(6), skis: new Float64Array(24) };
  private report(): void {
    const { points: p, frames: f } = this.shape;
    mad(a1, this.head, set(a2, this.BH[3], this.BH[4], this.BH[5]), 0.1);
    p.set(a1, 0);
    p.set(this.neck, 3);
    p.set(this.pelvis, 6);
    f.set(this.BP, 0);
    f.set(this.BC, 9);
    f.set(this.BH, 18);
    for (let i = 0; i < 2; i++) {
      const a = this.arms[i], g = this.legs[i], o = 9 + i * 9, q = 27 + i * 9;
      p.set(a.shoulder, o);
      p.set(a.elbow, o + 3);
      p.set(a.wrist, o + 6);
      this.shape.poles!.set(a.pole, i * 3);
      p.set(g.hip, q);
      p.set(g.knee, q + 3);
      p.set(g.ankle, q + 6);
      f.set(g.footB, q);
      this.shape.skis!.set(this.skis[i].pos, i * 12);
      this.shape.skis!.set(this.skis[i].B, i * 12 + 3);
    }
  }

  /** The fall starts from the pose drawn last, so nothing has to be blended. */
  private continues(state: SkierState): boolean {
    const p = this.shape.points, r = state.ragdoll, c = state.com;
    if (!this.shape.live) return false;
    let d = 0;
    for (let i = 0; i < 45; i += 3) d = Math.max(d, Math.abs(r[i] - c.x - p[i]), Math.abs(r[i + 1] - c.y - p[i + 1]), Math.abs(r[i + 2] - c.z - p[i + 2]));
    return d < 0.12;
  }

  /* ---------------------------------------------------------------- frames */

  private readSkis(state: SkierState, dt: number): void {
    const o = this.origin;
    set(a1, 0, 0, 0);
    set(a2, 0, 0, 0);
    set(a3, 0, 0, 0);
    set(this.mid, 0, 0, 0);
    let contact = 0;
    for (let i = 0; i < 2; i++) {
      const s = state.skis[i], k = this.skis[i], g = this.legs[i];
      copy(this.floor[i], set(k.pos, s.pos.x - o[0], s.pos.y - o[1], s.pos.z - o[2]));
      const m = k.B;
      m[0] = s.right.x; m[1] = s.right.y; m[2] = s.right.z;
      m[3] = s.up.x; m[4] = s.up.y; m[5] = s.up.z;
      m[6] = -s.fwd.x; m[7] = -s.fwd.y; m[8] = -s.fwd.z;
      k.flex = s.contact ? s.flex : 0;
      const n = s.segments.length;
      if (n >= 14) {
        const l = Math.hypot(s.segments[n - 7] - s.segments[0], s.segments[n - 6] - s.segments[1], s.segments[n - 5] - s.segments[2]);
        if (l > 1.2 && l < 2.6) k.half = l / 2;
      }
      copyMat(g.footB, m);
      at(g.foot, k.pos, m, 0, SOLE_H, 0);
      at(g.ankle, k.pos, m, 0, SOLE_H + ANKLE_Y, ANKLE_Z);
      const ce = Math.cos(s.edge), se = Math.sin(s.edge);
      a1[0] += s.up.x * ce - s.right.x * se;
      a1[1] += s.up.y * ce - s.right.y * se;
      a1[2] += s.up.z * ce - s.right.z * se;
      a2[0] += s.fwd.x; a2[1] += s.fwd.y; a2[2] += s.fwd.z;
      a3[0] += s.up.x; a3[1] += s.up.y; a3[2] += s.up.z;
      mad(this.mid, this.mid, g.foot, 0.5);
      if (s.contact) contact++;
    }
    const k = lag(dt, 0.09);
    this.wAir += ((contact === 0 || state.mode === 'air' ? 1 : 0) - this.wAir) * k;
    norm(a1, a1);
    norm(a3, a3);
    // in the air the body has its own up: skis and the feet-to-CoM axis
    scale(a4, this.mid, -1);
    norm(a4, a4);
    mix(a3, a3, a4, 0.5);
    mix(this.N, a1, a3, this.wAir);
    norm(this.N, this.N);
    perp(this.F, a2, this.N);
    cross(this.RT, this.F, this.N);
  }

  /** Moves ski and boot of side i in the picture: along the skis and off the snow, m. */
  slide(i: number, along: number, up: number): void {
    const { F, N } = this;
    for (const p of [this.skis[i].pos, this.legs[i].foot, this.legs[i].ankle]) {
      for (let k = 0; k < 3; k++) p[k] += F[k] * along + N[k] * up;
    }
  }

  /** Trunk basis: lateral roll rho about F, yaw psi (right), pitch th (forward). */
  trunk(o: Mat, rho: number, psi: number, th: number): Mat {
    const t = this.turns;
    t[0] = rho;
    t[1] = psi;
    t[2] = th;
    return this.turned(o, 0);
  }
  /** Roll, yaw and pitch of the parts of the trunk; numbers in an array are not boxed on the way into a call. */
  private readonly turns = new Float64Array(12);
  private turned(o: Mat, n: number): Mat {
    const { F, N, RT, turns } = this, rho = turns[n], psi = turns[n + 1], th = turns[n + 2];
    const cr = Math.cos(rho), sr = Math.sin(rho), cp = Math.cos(psi), sp = Math.sin(psi), ct = Math.cos(th), st = Math.sin(th);
    for (let i = 0; i < 3; i++) {
      const u0 = N[i] * cr + RT[i] * sr, r0 = RT[i] * cr - N[i] * sr;
      const f1 = F[i] * cp + r0 * sp;
      o[i] = r0 * cp - F[i] * sp;
      o[3 + i] = u0 * ct + f1 * st;
      o[6 + i] = -(f1 * ct - u0 * st);
    }
    return o;
  }

  /** Everything above the hips from the pelvis position; sums the trunk mass into `sum`. */
  spineChain(leanAxis: number, sum: Vec): void {
    const { rho, psi, theta: th } = this;
    const flat = this.wTuck;
    const rp = lerp(leanAxis, rho, 0.62) + this.hipRoll, rc = rho + (rho - leanAxis) * 0.12;
    const yp = psi * 0.5 + this.hipYaw;
    const tp = th * lerp(0.80, 0.74, flat) - 0.02, tc = th * lerp(1.08, 1.12, flat) + 0.05;
    const t = this.turns;
    t[0] = rp; t[1] = yp; t[2] = tp;
    t[3] = lerp(rp, rc, 0.3); t[4] = lerp(yp, psi, 0.25); t[5] = lerp(tp, tc, 0.32);
    t[6] = lerp(rp, rc, 0.65); t[7] = lerp(yp, psi, 0.6); t[8] = lerp(tp, tc, 0.68);
    t[9] = rc; t[10] = psi; t[11] = tc;
    this.turned(this.BP, 0);
    this.turned(this.B1, 3);
    this.turned(this.B2, 6);
    this.turned(this.BC, 9);
    at(this.spine1, this.pelvis, this.BP, O.spine1[0], O.spine1[1], O.spine1[2]);
    at(this.spine2, this.spine1, this.B1, O.spine2[0], O.spine2[1], O.spine2[2]);
    at(this.chest, this.spine2, this.B2, O.chest[0], O.chest[1], O.chest[2]);
    at(this.neck, this.chest, this.BC, O.neck[0], O.neck[1], O.neck[2]);
    at(a1, this.pelvis, this.BP, 0, 0.015, 0);
    at(a2, this.spine2, this.B2, 0, 0, -0.015);
    at(a3, this.chest, this.BC, 0, 0.15, -0.01);
    // the head stays close to level: approximate its CoM above and in front of the neck
    at(a4, this.neck, this.BC, 0, 0.13, -0.02);
    for (let i = 0; i < 3; i++) {
      sum[i] += a1[i] * M.lower + a2[i] * M.mid + a3[i] * M.upper + a4[i] * M.head
        + (this.chest[i] + this.armCom[i]) * 2 * (M.arm + M.fore + M.hand);
    }
    for (let i = 0; i < 2; i++) at(this.legs[i].hip, this.pelvis, this.BP, O.hip[i][0], O.hip[i][1], O.hip[i][2]);
  }

  /** Knee from hip and ankle. The shank stays in the boot's plane as far as the knee can swivel. */
  leg(i: number): number {
    const g = this.legs[i], m = g.footB;
    sub(a1, g.hip, g.ankle);
    const d0 = len(a1), d = clamp(d0, KNEE_MIN, REACH);
    scale(a1, a1, 1 / d0);
    const ca = clamp((L_SHANK * L_SHANK + d * d - L_THIGH * L_THIGH) / (2 * L_SHANK * d), -1, 1);
    const sa = Math.sqrt(1 - ca * ca);
    set(a4, -m[6], -m[7], -m[8]);
    set(a5, m[0], m[1], m[2]);
    perp(a2, a4, a1);
    cross(a3, a1, a2);
    // Sideways the boot is a stiff spring and the thigh turning in the hip a soft one: the knee rests where they balance.
    const A = ca * dot(a1, a5), P = sa * dot(a2, a5), Q = sa * dot(a3, a5);
    let psi = 0;
    for (let k = 0; k < 3; k++) {
      const c = Math.cos(psi), s = Math.sin(psi), d1 = Q * c - P * s;
      psi -= ((A + P * c + Q * s) * d1 + HIP_GIVE * psi) / (d1 * d1 + HIP_GIVE);
    }
    const cp = Math.cos(psi) * sa, sp = Math.sin(psi) * sa;
    for (let k = 0; k < 3; k++) g.knee[k] = g.ankle[k] + L_SHANK * (a1[k] * ca + a2[k] * cp + a3[k] * sp);
    sub(a6, g.knee, g.ankle);
    return Math.atan2(dot(a6, a4), a6[0] * m[3] + a6[1] * m[4] + a6[2] * m[5]);
  }

  private legMass(sum: Vec): void {
    for (let i = 0; i < 2; i++) {
      const g = this.legs[i];
      for (let k = 0; k < 3; k++) {
        sum[k] += (g.hip[k] * 0.59 + g.knee[k] * 0.41) * M.thigh + (g.knee[k] * 0.554 + g.ankle[k] * 0.446) * M.shank
          + (g.foot[k] * 0.55 + g.ankle[k] * 0.45) * M.foot + this.skis[i].pos[k] * (this.skiMass / BODY);
      }
    }
  }

  private foot(state: SkierState, dt: number): void {
    this.wTuck = this.wAir = this.wIdle = 0;
    if (this.poling.w > 0) this.poling.reset();
    if (this.posture.w > 0) {
      if (this.posture.w > 0.9) this.walking.support.take(this.posture.support);
      this.posture.reset();
    }
    this.planted[0] = this.planted[1] = false;
    if (!this.started) {
      scale(this.pelvis, this.mid, 0.12);
      this.seedArmCom();
    }
    this.walking.update(state, dt);
  }

  /* ---------------------------------------------------------------- skiing */

  private ski(state: SkierState, dt: number, pose: BodyPose | null): void {
    const { N, F, RT } = this;
    const w = this.wPose;
    scale(a1, this.mid, -1);
    const lean = Math.atan2(dot(a1, RT), dot(a1, N));
    this.wTuck += (smooth(0.15, 0.85, state.tuck) * (1 - this.wAir * 0.4) - this.wTuck) * lag(dt, 0.12);
    const still = (state.speed < 0.6 || state.gait.kind !== 'none') && state.stroke < 0 && state.spring < 0.05 ? 1 : 0;
    this.wIdle += (still - this.wIdle) * lag(dt, 0.35);
    const posture = this.posture;
    posture.advance(state, dt);

    // The legs swing from side to side under a quiet trunk. The bend at the hips follows the lean late: a turn starts with
    // the whole body tipping in, the shoulders come level as it builds up, and at the change they already lead the way over.
    const raw = this.raw * (1 - this.wTuck);
    // in a plough the trunk goes over the outside ski
    const rides = smooth(0.8, 3.5, state.speed), tip = (state.angulation * lean > 0 ? 1 : 0.5) * state.angulation * (1 - this.wAir) * (1 - state.wedge) * rides;
    const bend = this.lagBend.step(((BEND + 0.2 * Math.max(state.wedge, 1 - rides)) * lean + BEND_TIP * tip) * (1 - 0.55 * raw) * (1 + 0.8 * state.wedge), dt, 0.12 - 0.06 * rides);
    let rhoT = lean - bend;
    // the chest looks to the outside of the turn
    let psiT = clamp(state.counter, -0.9, 0.9) * 0.3 - bend * 0.35 + raw * clamp(state.curvature * 3, -0.3, 0.3);
    // and to the valley when the skis run across the slope without turning
    const plumb = Math.atan2(RT[1], N[1]), side = Math.abs(state.curvature) * state.speed * state.speed;
    psiT -= Math.sign(plumb) * 0.34 * smooth(0.05, 0.4, Math.abs(plumb)) * (1 - smooth(0.5, 4, side)) * (1 - this.wAir) * (1 - this.wTuck);
    if (pose && w > 0.001) {
      psiT = lerp(psiT, clamp(state.counter * 0.5 + clamp(pose.twist, -0.8, 0.8), -1, 1), w);
      rhoT = lerp(rhoT, clamp(lean - clamp(pose.angulation, -0.6, 0.6), lean - 0.72, lean + 0.72), w * 0.6);
    }
    const stood = posture.w, rho0 = lerp(this.lagRho.step(rhoT, dt, 0.03), posture.roll, stood);
    const axis = lerp(lean, rho0, stood);
    this.psi = this.lagPsi.step(psiT, dt, 0.08) * (1 - stood) + posture.yaw;

    this.poling.advance(state, dt);
    const pole = this.poling.w * (1 - this.wTuck);
    // One CoM leaves one freedom: how far the trunk bends forward. In a balanced stance shin and spine run parallel, until
    // the cuffs of the boots stop the shins; from there on only hips and knees give way. Resting, poling and in a tuck the
    // trunk has a pitch of its own and the shins take what is left.
    // The faster it goes, the lower the trunk; without load the shins stand as the boots are built.
    const tuck = this.wTuck, cuff = lerp(lerp(26, 17, raw), 21, this.wAir) * DEG;
    const ahead = SPINE + 0.03 * this.own[2] + 0.14 * raw + 0.26 * smooth(15, 30, state.speed) + 0.36 * smooth(24, 29, state.speed);
    const own = lerp(lerp(posture.pitch, TUCK_PITCH, tuck), this.poling.pitch(), pole) * DEG;
    const stiff = lerp(lerp(2.6, 1, tuck), 1.1, pole), shin = lerp(10, 27, tuck) * DEG, held = Math.max(stood, tuck, pole);
    this.outside = 0.5 - 0.3 * clamp(lean / 0.35, -1, 1);
    // somebody who steps keeps the trunk plumb and lets hips and knees give way
    const most = lerp(0.25, 0.05, stood);
    let lo = lerp(lerp(3, -14, stood), 52, tuck) * DEG;
    const hi = lerp(70, 81, Math.max(tuck, pole)) * DEG;
    if (this.wAir > 0.5) lo = 10 * DEG;
    // start from the last pose; the pelvis is stored relative to the CoM, so it is a good guess
    let iter = this.full ? 12 : 4;
    if (!this.started) {
      scale(this.pelvis, this.mid, 0.12);
      this.seedArmCom();
      this.thetaS = 0.5;
      this.trimS = 0;
      this.slope = -0.8;
      iter = 40;
    }
    // Two unknowns: torso pitch (secant on the shank lean) and hip trim (weighted against its own size, so that the
    // solution depends on the state only and never on how it was reached).
    let th = clamp(this.thetaS, lo, hi), trim = this.trimS, e0 = 0, th0 = 0;
    for (let k = 0; k < iter; k++) {
      this.theta = th;
      this.rho = rho0 + trim;
      this.place(axis);
      const free = th - ahead, both = free + cuff, over1 = free - cuff;
      const e = this.place(axis) - lerp(lerp((both - Math.sqrt(over1 * over1 + 0.01)) / 2, free, FLEX), shin + stiff * (th - own), held);
      if (k > 0 && Math.abs(th - th0) > 0.004) this.slope += (clamp((e - e0) / (th - th0), -1.9, -0.25) - this.slope) * 0.5;
      e0 = e;
      th0 = th;
      // out of leg length: stand the torso up, which lowers the pelvis under the same CoM; in a push the trunk works and the hips give way
      const step = clamp(Math.min((e / -this.slope) * 0.8, (this.slack - 0.002 + Math.max(stood, pole)) * 4), -0.2, 0.2);
      th = clamp(th + step, lo, hi);
      const over = this.side - clamp(this.side, -BOOT_GIVE, BOOT_GIVE);
      const dt2 = clamp(over * 1.1 - trim * 0.2, -0.12, 0.12), t1 = clamp(trim + dt2, -most, most);
      const moved = Math.abs(th - th0) + Math.abs(t1 - trim);
      trim = t1;
      this.iters = k + 1;
      if (moved < 0.0015) break;
    }
    this.thetaS = th;
    this.trimS = trim;
    if (pose && w > 0.001) th = lerp(th, clamp(pose.torsoPitch + 0.2, -0.1, 1.35), w * 0.85);
    this.theta = this.lagTheta.step(th, dt, 0.055);
    this.rho = rho0 + this.lagTrim.step(trim, dt, 0.055);
    for (let k = 0; k < 3; k++) this.place(axis);
    // the pelvis is final: rebuild the chain on it so that every bone keeps its exact length
    this.spineChain(axis, set(this.sum, 0, 0, 0));
    this.leg(0);
    this.leg(1);
    this.metrics.torsoPitch = this.theta / DEG;

    this.shoulders(0.004 * Math.sin(this.breath()) * this.wIdle);
    this.headLook(state, dt);
    this.armsSki(state, dt, pose);
    this.finish();
  }

  breath(): number {
    return (this.time / 3.7 + this.seed) * Math.PI * 2;
  }

  private seedArmCom(): void {
    const { F, N } = this;
    for (let i = 0; i < 3; i++) this.armCom[i] = F[i] * 0.2 + N[i] * 0.06;
  }

  /** One fixed-point step: pelvis from the mass distribution; returns the mean forward lean of the shanks. */
  place(lean: number): number {
    const p = this.pelvis;
    set(this.sum, 0, 0, 0);
    this.spineChain(lean, this.sum);
    const f0 = this.leg(0), s0 = dot(a6, a5) / L_SHANK, f1 = this.leg(1), s1 = dot(a6, a5) / L_SHANK;
    this.legMass(this.sum);
    // legs that work out of their boot plane ask for more or less hip angulation
    this.side = (s0 + s1) * 0.5;
    // physics CoM is the origin, but a standing skier may shift the weight
    mad(this.sum, this.sum, this.shift, -M_ALL);
    mad(p, p, this.sum, -1 / M_PELVIS);
    this.limitLegs();
    return f0 + (f1 - f0) * this.outside;
  }
  /** Share of the right leg in the balance: the outside leg of a turn counts more. */
  private outside = 0.5;
  private sum = vec();
  /** Wanted place of the body's centre of mass relative to the one of the physics, m. */
  readonly shift = vec();
  /** Turn and roll of the hips against the trunk, rad. */
  hipYaw = 0;
  hipRoll = 0;

  /** Hip joint of side i from the pelvis. */
  hipOf(i: number): void {
    at(this.legs[i].hip, this.pelvis, this.BP, O.hip[i][0], O.hip[i][1], O.hip[i][2]);
  }

  /** Pelvis shift that keeps both hips inside the reach of the legs. */
  limitLegs(): void {
    this.slack = 1;
    for (let k = 0; k < 2; k++) {
      for (let i = 0; i < 2; i++) {
        const g = this.legs[i];
        at(g.hip, this.pelvis, this.BP, O.hip[i][0], O.hip[i][1], O.hip[i][2]);
        sub(a1, g.hip, g.ankle);
        const d = len(a1);
        if (k === 0) this.slack = Math.min(this.slack, REACH - d);
        if (d > REACH) {
          mad(this.pelvis, this.pelvis, a1, (REACH - d) / d);
        }
        else if (d < KNEE_MIN) mad(this.pelvis, this.pelvis, a1, (KNEE_MIN - d) / d);
      }
    }
  }

  /** Shoulder blades: forward turn, rad. */
  reach = 0.1745;
  shoulders(raise: number): void {
    // they glide forward when the arms reach forward
    this.reach = 0.1745 + 0.16 * this.wTuck;
    for (let i = 0; i < 2; i++) this.blade(i, this.reach, raise + 0.012 * this.wTuck);
  }

  /** One shoulder from the turn of its blade (forward, rad) and its lift, m. */
  blade(i: number, pro: number, raise: number): void {
    const a = this.arms[i], s = i ? 1 : -1;
    at(a.clav, this.chest, this.BC, O.clav[i][0], O.clav[i][1], O.clav[i][2]);
    const c = Math.cos(pro), q = Math.sin(pro);
    const x = O.sh[i][0], y = O.sh[i][1] + raise, z = O.sh[i][2];
    const nx = x * c + z * q * s, nz = z * c - Math.abs(x) * q;
    at(a.shoulder, a.clav, this.BC, nx, y, nz);
    // clavicle basis: chest basis turned with the shoulder
    sub(a1, a.shoulder, a.clav);
    norm(a1, a1);
    set(a2, 0, 0, 0);
    at(a2, a2, this.BC, O.sh[i][0], O.sh[i][1], O.sh[i][2]);
    norm(a2, a2);
    swing(a.clavB, this.BC, a2, a1);
  }

  headLook(state: SkierState, dt: number): void {
    const { N, F, RT, BC } = this;
    const v = state.speed;
    // travel direction on the surface, skis when slow or in the air
    perp(a1, this.vel, N);
    mix(a1, F, a1, smooth(1.5, 5, v) * (1 - this.wAir * 0.3));
    const turn = clamp(state.curvature * Math.max(5, v * 1.1) * 0.55, -0.7, 0.7);
    const c = Math.cos(turn), s = Math.sin(turn);
    for (let i = 0; i < 3; i++) a2[i] = a1[i] * c + RT[i] * s - N[i] * lerp(0.13, 0.06, this.wTuck);
    norm(a2, a2);
    const x = a2[0] * BC[0] + a2[1] * BC[1] + a2[2] * BC[2];
    const y = a2[0] * BC[3] + a2[1] * BC[4] + a2[2] * BC[5];
    const z = -(a2[0] * BC[6] + a2[1] * BC[7] + a2[2] * BC[8]);
    const gaze = this.lastMode === 'foot' ? this.walking.gaze : this.posture.gaze, yaw = clamp(Math.atan2(x, Math.max(0.05, z)) + gaze[0], -1.15, 1.15), pit = clamp(Math.asin(clamp(y, -1, 1)) + gaze[1] - 0.2 * this.raw * (1 - this.posture.w), -0.6, 1.2);
    this.look[0] = this.lagLook[0].step(yaw, dt, 0.09);
    this.look[1] = this.lagLook[1].step(pit, dt, 0.09);
    // nod under changing load
    this.bobT[0] = -clamp((state.g - 1) * 0.035, -0.05, 0.1);
    this.bobT[1] = clamp((state.g - 1) * 0.012, -0.012, 0.03);
    const nod = this.bob.step(this.bobT, dt)[0];
    const cy = Math.cos(this.look[0]), sy = Math.sin(this.look[0]), cx = Math.cos(this.look[1] + nod), sx = Math.sin(this.look[1] + nod);
    set(a3, 0, 0, 0);
    at(a3, a3, BC, sy * cx, sx, -cy * cx);
    // level the eyes: mostly gravity, a little of the chest
    for (let i = 0; i < 3; i++) a4[i] = UP[i] * 0.62 + BC[3 + i] * 0.25 + N[i] * 0.13;
    this.headFrom(a3, a4);
  }

  headFrom(gaze: Vec, up: Vec): void {
    perp(a5, up, gaze);
    cross(a6, gaze, a5);
    // limit the sideways tilt against the chest to 35 degrees
    basisYX(this.BH, a5, a6);
    mixMat(this.BN, this.BC, this.BH, 0.45);
    at(this.head, this.neck, this.BN, O.head[0], O.head[1], O.head[2]);
  }

  /* ---------------------------------------------------------------- arms and poles */

  private armsSki(state: SkierState, dt: number, pose: BodyPose | null): void {
    const { N, F, RT, BC } = this;
    const w = this.wPose, tuck = this.wTuck, air = this.wAir;
    // quiet frame: chest yaw, half of the torso roll, no pitch
    const level = this.rho * 0.55;
    const cr = Math.cos(level), sr = Math.sin(level), cp = Math.cos(this.psi), sp = Math.sin(this.psi);
    for (let i = 0; i < 3; i++) {
      const u = N[i] * cr + RT[i] * sr, r = RT[i] * cr - N[i] * sr;
      this.qU[i] = u;
      this.qF[i] = F[i] * cp + r * sp;
      this.qR[i] = r * cp - F[i] * sp;
    }
    const { qU, qF, qR } = this;
    this.turnPlant(state, dt);
    const push = this.poling.w;
    // jumping: the arms go back in the crouch and swing up with the take-off
    if (state.spring < 0.02 && this.springWas > 0.15) {
      this.swingT = 0;
      this.swingAmp = Math.min(1, this.springWas * 1.4);
    }
    this.springWas = state.spring;
    this.swingT += dt;
    const back = this.lagSpring.step(smooth(0.1, 0.8, state.spring), dt, 0.06);
    const swing = this.swingT < 0.6 ? Math.sin((Math.PI * this.swingT) / 0.6) * this.swingAmp : 0;
    const crouch = smooth(25 * DEG, 70 * DEG, this.theta) * (1 - tuck);
    const sag = this.bob.x[1];
    this.metrics.poleClear = 1;
    const stem = state.lift?.stem ?? 0, rod = stem ? (stem < 0 ? 0 : 1) : (this.seed * 7) % 1 > 0.35 ? 0 : 1, pulled = this.pulled.step(this.towing ? 1 : 0, dt, 0.1);

    for (let i = 0; i < 2; i++) {
      const a = this.arms[i], s = i ? 1 : -1;
      const p = state.stroke >= 0 ? 0 : Math.max(state.polePlant[i], this.touch[i]);
      const asym = Math.sin(this.time * 1.3 + i * 2.1 + this.seed * 6) * 0.006;
      // --- free skiing: hands ahead of the hips, a forearm's length in front, wider in the air
      const calm = this.wIdle;
      const slow = (1 - smooth(1, 4.5, state.speed)) * (1 - air) * (1 - tuck);
      let f = 0.285 - 0.02 * Math.max(calm, slow) + asym, o = 0.17 - 0.05 * calm + 0.09 * air;
      let u = -0.25 - Math.max(0.03 * calm, 0.05 * slow) + 0.05 * crouch + 0.09 * air - sag;
      f += -0.62 * back + 0.07 * swing; u += -0.17 * back + 0.2 * swing; o += 0.05 * swing - 0.02 * back;
      f += 0.08 * p; u += -0.02 * p; o += 0.01 * p;
      const raw = this.raw * (1 - air), loud = this.alarm;
      f += 0.02 * loud - 0.03 * raw;
      o += 0.02 * this.own[0] + 0.07 * raw + 0.19 * loud;
      u += 0.02 * this.own[1] - 0.02 * raw + 0.2 * loud * (1 + 0.5 * s * this.hitSide);
      for (let k = 0; k < 3; k++) this.tgt[k] = a.shoulder[k] + qF[k] * f + qR[k] * o * s + qU[k] * u;
      if (this.wIdle > 0.01 && !this.towing) {
        // at rest the hands lean on the upright poles
        const over = clamp(this.above(this.tgt) - 1.05, 0, 0.3) * this.wIdle;
        for (let k = 0; k < 3; k++) this.tgt[k] -= UP[k] * over;
      }
      if (tuck > 0.001) {
        // --- downhill tuck: fists in front of the chin, elbows ahead of the knees
        at(a1, this.head, BC, 0, 0, 0);
        for (let k = 0; k < 3; k++) a1[k] += qF[k] * 0.275 + qR[k] * s * 0.060 - qU[k] * 0.15;
        mix(this.tgt, this.tgt, a1, tuck);
      }
      if (this.towing && i === rod && this.seatM) {
        /* the stem of the bar goes up and ahead to the rope */
        const m = this.seatM, og = this.origin, l = Math.sqrt(m[8] * m[8] + m[10] * m[10]) || 1, up = 0.34 + 0.1 * this.seed;
        set(this.tgt, m[12] - og[0] - (m[8] / l) * 0.3 + (m[10] / l) * stem, m[13] - og[1] + up, m[14] - og[2] - (m[10] / l) * 0.3 - (m[8] / l) * stem);
      }
      // spring in the moving frame
      for (let k = 0; k < 3; k++) this.loc[k] = this.tgt[k] - this.chest[k];
      const sprung = this.handS[i].step(this.loc, dt);
      // the hands feel every knock a little later than the body; the elbow never locks
      const loose = 0.0024 * (1 - tuck);
      for (let k = 0; k < 3; k++) a.wrist[k] = this.chest[k] + sprung[k] - clamp(this.acc[k], -20, 20) * loose;
      sub(a1, a.wrist, a.shoulder);
      const far = len(a1), most = lerp(0.505, 0.518, p);
      if (far > EASY) mad(a.wrist, a.shoulder, a1, (EASY + (most - EASY) * (1 - Math.exp((EASY - far) / (most - EASY)))) / far);
      this.clear(i, a.wrist);
      // elbow: out and back in the free stance, down and in when tucked
      this.swivel = lerp(44, 18, tuck);
      this.elbow(i, this.swivel);
      if (pose && w > 0.001) this.userArm(i, pose, w);
      this.pole(i, state, dt, p);
      if (this.posture.w > 0) this.posture.arm(i, dt);
      if (push > 0) this.poling.arm(i, dt);
    }
    if (this.posture.w > 0) this.posture.poles();
    if (pulled > 0.002) carryPole(this, rod, pulled);
  }
  private pulled = new Lag();
  /** Outward turn of the elbow about the line from shoulder to hand in the resting carriage, degrees. */
  swivel = 44;

  /** Brings a point within `most` of the shoulder of side i. */
  near(i: number, p: Vec, most: number): void {
    sub(a5, p, this.arms[i].shoulder);
    const d = len(a5);
    if (d > most) mad(p, this.arms[i].shoulder, a5, most / d);
  }

  /** Hands stay outside the trunk and clear of the thighs. Returns whether the wrist had to move. */
  clear(i: number, wrist: Vec): boolean {
    const g = this.legs[i], RT = this.RT, s = i ? 1 : -1;
    const t = pushOut(wrist, this.pelvis, this.chest, lerp(0.235, 0.2, this.wTuck));
    // past the outside of the leg, never between the legs
    sub(a5, g.knee, g.hip);
    const u = clamp(((wrist[0] - g.hip[0]) * a5[0] + (wrist[1] - g.hip[1]) * a5[1] + (wrist[2] - g.hip[2]) * a5[2]) / dot(a5, a5), 0, 1);
    mad(a6, g.hip, a5, u);
    sub(a6, wrist, a6);
    const r = 0.145, lat = dot(a6, RT) * s, rest = dot(a6, a6) - lat * lat;
    if (rest >= r * r) return t;
    const x = Math.sqrt(r * r - rest) - lat + 0.02;
    if (x <= 0) return t;
    mad(wrist, wrist, RT, s * (x < 0.04 ? (x * x) / 0.08 : x - 0.02) * smooth(0, 0.05, r - Math.sqrt(rest)));
    return true;
  }

  /**
   * Elbow for a given wrist. It bends in the plane of the forward swing, below or behind the line to the hand, turned
   * outwards by `out` degrees; the plane never flips on the way from the front past the hip to the back.
   */
  elbow(i: number, out: number): void {
    const a = this.arms[i], s = i ? 1 : -1, c = Math.cos(out * DEG), q = Math.sin(out * DEG);
    sub(a1, a.wrist, a.shoulder);
    norm(a1, a1);
    cross(a4, a1, this.qR);
    norm(a4, a4);
    perp(a3, this.qR, a1);
    for (let k = 0; k < 3; k++) a7[k] = a4[k] * c + a3[k] * s * q;
    twoBone(a.shoulder, a.wrist, L_UPPER, L_FORE, a7, a.elbow, a.hinge);
    this.elbowClear(a, s);
    sub(this.fd, a.wrist, a.elbow);
    norm(this.fd, this.fd);
  }

  /** Pole touch at the edge change, on the inside of a coming turn to the valley, when the physics gives no plant of its own. */
  private turnPlant(state: SkierState, dt: number): void {
    const a = state.lean, v = state.speed;
    if (Math.abs(a) > 0.14 && (a > 0) !== (this.leanPeak > 0)) this.leanPeak = a;
    else if (Math.abs(a) > Math.abs(this.leanPeak)) this.leanPeak = a;
    const rel = this.leanPeak ? a / this.leanPeak : 1;
    const ok = v > 2.5 && v < 24 && state.tuck < 0.3 && state.wedge < 0.35 && this.wAir < 0.3 && state.stroke < 0;
    const uphill = (state.skis[0].right.y + state.skis[1].right.y) * (this.leanPeak > 0 ? -1 : 1);
    if (ok && uphill < 0.32 && Math.abs(this.leanPeak) > 0.2 && rel < 0.42 && this.relPrev >= 0.42) {
      this.touchSide = this.leanPeak > 0 ? 0 : 1;
      // start inside the step, so that the moment does not depend on the frame rate
      this.touchT = dt * clamp((0.42 - rel) / Math.max(1e-4, this.relPrev - rel), 0, 1) - dt;
      this.touchAmp = 1 - 0.45 * smooth(14, 24, v);
    }
    this.relPrev = rel;
    this.touchT += dt;
    const t = this.touchT, p = t < 0.42 ? smooth(0, 0.17, t) * (1 - smooth(0.24, 0.42, t)) * this.touchAmp : 0;
    this.touch[this.touchSide] = p;
    this.touch[1 - this.touchSide] = 0;
  }
  private springWas = 0;
  private lagSpring = new Lag();
  private swingT = 9;
  private swingAmp = 0;
  private touch = [0, 0];
  private touchT = 9;
  private touchAmp = 1;
  private touchSide = 0;
  private leanPeak = 0;
  private relPrev = 1;
  /** Quiet frame of the arms: up, forward and right with the yaw of the chest but without its pitch. */
  readonly qU = vec();
  readonly qF = vec();
  readonly qR = vec();
  private tgt = vec();
  private loc = vec();

  /** Swivels the elbow outwards until the upper arm clears the rib cage. */
  private elbowClear(a: ArmPose, s: number): void {
    for (let n = 0; n < 3; n++) {
      copy(a1, a.elbow);
      pushOut(a1, this.pelvis, this.neck, 0.232, 0.015);
      const dx = a1[0] - a.elbow[0], dy = a1[1] - a.elbow[1], dz = a1[2] - a.elbow[2];
      const e = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (e < 1e-5) return;
      sub(a7, a1, a.shoulder);
      for (let k = 0; k < 3; k++) a7[k] += this.qR[k] * s * Math.min(e, 0.01);
      twoBone(a.shoulder, a.wrist, L_UPPER, L_FORE, copy(this.loc, a7), a.elbow, a.hinge);
    }
  }

  /** Arms copied from the webcam: directions in the torso frame, inside human joint ranges. */
  private userArm(i: number, pose: BodyPose, w: number): void {
    const a = this.arms[i], s = i ? 1 : -1, BC = this.BC;
    const up = i ? pose.arms.upperR : pose.arms.upperL, fo = i ? pose.arms.foreR : pose.arms.foreL;
    set(a1, up.x, up.y, up.z);
    norm(a1, a1);
    // no upper arm through the chest or far behind the back
    a1[0] = s * Math.max(s * a1[0], a1[2] < 0 ? -0.35 : 0.06);
    a1[2] = Math.min(a1[2], 0.62);
    norm(a1, a1);
    set(a2, fo.x, fo.y, fo.z);
    norm(a2, a2);
    const c = dot(a1, a2);
    if (c < -0.80) {
      perp(a3, a2, a1);
      for (let k = 0; k < 3; k++) a2[k] = a1[k] * -0.8 + a3[k] * 0.6;
    }
    set(a4, 0, 0, 0);
    set(a5, 0, 0, 0);
    at(a4, a4, BC, a1[0], a1[1], a1[2]);
    at(a5, a5, BC, a2[0], a2[1], a2[2]);
    mad(a3, a.shoulder, a4, L_UPPER);
    mix(a.elbow, a.elbow, a3, w);
    sub(a6, a.elbow, a.shoulder);
    norm(a6, a6);
    mad(a.elbow, a.shoulder, a6, L_UPPER);
    pushOut(a.elbow, this.pelvis, this.neck, 0.225, 0.01);
    sub(a6, a.elbow, a.shoulder);
    norm(a6, a6);
    mad(a.elbow, a.shoulder, a6, L_UPPER);
    sub(a3, a.wrist, a.elbow);
    norm(a3, a3);
    mix(a3, a3, a5, w);
    norm(a3, a3);
    mad(a.wrist, a.elbow, a3, L_FORE);
    pushOut(a.wrist, this.pelvis, this.neck, 0.2, 0.01);
    sub(a3, a.wrist, a.elbow);
    norm(a3, a3);
    mad(a.wrist, a.elbow, a3, L_FORE);
    cross(a7, a6, a3);
    if (len(a7) > 0.08) {
      norm(a7, a7);
      mix(a.hinge, a.hinge, a7, w);
      norm(a.hinge, a.hinge);
    }
  }

  private plantRel(i: number, o: Vec): Vec {
    return sub(o, this.plantPt[i], this.origin);
  }

  /** Height of a point (relative to the CoM) above the snow, square to it, m. */
  over(p: Vec): number {
    return this.ground ? this.above(p) * this.N[1] : this.above(p);
  }

  /** Height of a point (relative to the CoM) above the snow along world up. */
  above(p: Vec): number {
    const o = this.origin;
    if (this.ground) return p[1] + o[1] - this.ground(p[0] + o[0], p[2] + o[2]);
    // plane through the lower ski with the surface normal
    const { N } = this;
    let h = -1e9;
    for (let i = 0; i < 2; i++) {
      const q = this.floor[i];
      const d = (p[0] - q[0]) * N[0] + (p[1] - q[1]) * N[1] + (p[2] - q[2]) * N[2];
      if (d > h) h = d;
    }
    return h;
  }

  private pole(i: number, state: SkierState, dt: number, pulse: number): void {
    const a = this.arms[i], s = i ? 1 : -1, { N, F, RT, qF, qR, qU } = this;
    const tuck = this.wTuck;
    sub(a1, a.wrist, a.elbow);
    norm(a1, a1);
    copy(this.fd, a1);
    // grip position before the hand is oriented: a fist's length beyond the wrist
    mad(this.gp, a.wrist, a1, 0.075);
    const h = this.above(this.gp);

    // --- where the pole wants to hang: trailing behind, tip a hand's width above the snow
    const cg = clamp((h - lerp(0.10, 0, this.wIdle)) / POLE_LEN, 0.12, lerp(0.80, 0.985, this.wIdle));
    const sg = Math.sqrt(1 - cg * cg);
    const spread = lerp(0.24, 0.42, this.wIdle);
    const fwd = lerp(-1, 0.25, this.wIdle);
    const nl = Math.sqrt((fwd) ** 2 + (spread) ** 2);
    for (let k = 0; k < 3; k++) a2[k] = -N[k] * cg + (F[k] * fwd + RT[k] * s * spread) * (sg / nl);
    if (tuck > 0.001) {
      // poles along the forearms under the arms, baskets behind the back, following the body line
      for (let k = 0; k < 3; k++) a3[k] = -qF[k] * 0.96 + qR[k] * s * 0.20 - qU[k] * 0.16;
      norm(a3, a3);
      mix(a2, a2, a3, smooth(0.1, 0.9, tuck));
    }
    if (pulse > 0.001) {
      // --- plant: tip beside the shovel, downhill of the boot
      for (let k = 0; k < 3; k++) a3[k] = this.legs[i].foot[k] + F[k] * 0.62 + RT[k] * s * 0.30 - this.gp[k];
      norm(a3, a3);
      mix(a2, a2, a3, smooth(0.0, 0.55, pulse));
    }
    // inertia: the tip lags behind the hand
    for (let k = 0; k < 3; k++) a2[k] -= this.acc[k] * 0.010 * (1 - tuck);
    norm(a2, a2);
    /* from the front to the back the tip goes round on the outside of the ski, never between the legs */
    const x = this.poleS[i].x, xf = dot(x as Vec, F), xr = dot(x as Vec, RT), tf = dot(a2, F), tr = dot(a2, RT);
    const against = 0.5 - (0.5 * (xf * tf + xr * tr)) / Math.max(0.05, Math.sqrt((xf * xf + xr * xr) * (tf * tf + tr * tr)));
    mad(a2, a2, RT, s * ROUND * against * smooth(0.1, -0.2, tf) * (1 - tuck));
    norm(a2, a2);
    const q = this.poleS[i].step(a2, dt);
    const l = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2]) || 1;
    set(a.pole, q[0] / l, q[1] / l, q[2] / l);

    // --- contact: a planted tip stays where it went in until the skier has passed it
    if (pulse <= 0.35) {
      this.tipH[i] = 9;
      this.spent[i] = false;
    }
    if (pulse > 0.35 && !this.planted[i] && !this.spent[i]) {
      mad(a4, this.gp, a.pole, POLE_LEN);
      const o = this.origin, was = this.tipH[i], now = this.above(a4);
      this.tipH[i] = now;
      if (now < 0.09) {
        this.planted[i] = true;
        // the moment inside the time step at which the arm began to press and the tip was down
        const press = clamp((pulse - 0.35) / Math.max(1e-4, pulse - this.pulseWas[i]), 0, 1) * dt;
        const back = was > 0.09 && was < 0.6 ? Math.min(press, ((0.09 - now) / (was - now)) * dt) : was > 1 ? press : 0;
        a4[0] -= state.vel.x * back; a4[2] -= state.vel.z * back;
        const y = this.ground ? this.ground(a4[0] + o[0], a4[2] + o[2]) : a4[1] + o[1] - this.above(a4);
        set(this.plantPt[i], a4[0] + o[0], y - 0.015, a4[2] + o[2]);
      }
    }
    this.pulseWas[i] = pulse;
    if (this.planted[i]) {
      this.plantRel(i, a4);
      sub(a5, a4, this.legs[i].foot);
      const beside = dot(a5, RT) * s;
      sub(a4, a4, this.gp);
      const d = len(a4), back = -dot(a4, F);
      if (pulse < 0.05 || d > POLE_LEN * 1.22 || back > 0.55 || d < 0.5 || beside < 0.1) {
        this.planted[i] = false;
        this.spent[i] = true;
      } else {
        scale(a.pole, a4, 1 / d);
        copy(this.poleS[i].x as Vec, a.pole);
      }
    }

    // --- the tip never goes under the snow, a planted one only by its spike
    this.orientHand(i);
    if (!this.planted[i]) this.poleBody(i);
    this.poleUp(i, this.planted[i] ? -0.018 : 0.008);
    if (!this.planted[i]) {
      copy(this.poleS[i].x as Vec, a.pole);
      mad(a4, a.grip, a.pole, POLE_LEN);
      this.metrics.poleClear = Math.min(this.metrics.poleClear, this.above(a4));
    }
  }

  /**
   * Turns the pole up around the hand until its tip is at least `deep` above the snow. The heading stays, unless the snow
   * rises faster that way than the tip does.
   */
  poleUp(i: number, deep: number): void {
    const a = this.arms[i], { N } = this;
    let was = -1e9;
    for (let n = 0; n < 8; n++) {
      mad(a4, a.grip, a.pole, POLE_LEN);
      const c = this.above(a4);
      if (c >= deep - 1e-4) return;
      const nz = clamp(dot(a.pole, N) + (deep + 0.004 - c) / POLE_LEN, -1, 0.9);
      const flat = perp(a5, a.pole, N), sh = Math.sqrt(1 - nz * nz) * (c < was ? -1 : 1);
      was = c;
      for (let k = 0; k < 3; k++) a.pole[k] = N[k] * nz + flat[k] * sh;
      this.orientHand(i);
    }
  }
  /**
   * Lifts the tip of a pole that is swung close to the snow to `deep` above it. The heading always stays, so that the tip
   * never changes sides on a slope: with the rise m of the snow that way it touches where cos(a - atan m) = height / length.
   * An upright pole has to tilt far for a little height, so the tilt comes and goes no faster than a wrist turns.
   */
  poleOver(i: number, deep: number, dt: number): void {
    const a = this.arms[i], high = this.above(a.grip), q0 = Math.atan2(Math.hypot(a.pole[0], a.pole[2]), -a.pole[1]);
    const was = this.raised[i], most = Math.min(1.45, q0 + was + WRIST_RATE * dt), least = q0 + was - WRIST_RATE * dt;
    let q = q0;
    for (let n = 0; n < 3; n++) {
      mad(a4, a.grip, a.pole, POLE_LEN);
      const c = this.above(a4), flat = Math.hypot(a.pole[0], a.pole[2]);
      if (c >= deep - 1e-4 || flat < 1e-3 || q >= most) break;
      const m = (a4[1] - c - a.grip[1] + high) / (flat * POLE_LEN);
      q = Math.min(most, Math.atan(m) + Math.acos(clamp((high - deep) / (POLE_LEN * Math.sqrt(1 + m * m)), -1, 1)));
      const k = Math.sin(q) / flat;
      set(a.pole, a.pole[0] * k, -Math.cos(q), a.pole[2] * k);
      this.orientHand(i);
    }
    const flat = Math.hypot(a.pole[0], a.pole[2]);
    if (q < least && flat > 1e-3) {
      q = Math.min(1.45, least);
      set(a.pole, (a.pole[0] * Math.sin(q)) / flat, -Math.cos(q), (a.pole[2] * Math.sin(q)) / flat);
      this.orientHand(i);
    }
    this.raised[i] = Math.max(0, q - q0);
  }
  /** Tilt that keeps the tip of each pole out of the snow, rad. */
  readonly raised = [0, 0];
  /** Height of the pole tip above the snow in the last step of a coming plant, m. */
  private tipH = [9, 9];
  private pulseWas = [0, 0];
  /** This push already let go; the next plant needs a new one. */
  private spent = [false, false];
  private fd = vec();
  private gp = vec();

  /** Keeps the shaft outside the leg on its side, `w` 0..1 of the way. */
  poleBody(i: number, w = 1): void {
    const a = this.arms[i], s = i ? 1 : -1, g = this.legs[i], RT = this.RT;
    let need = 0;
    for (let t = 0.3; t <= 1.001; t += 0.175) {
      mad(a4, a.grip, a.pole, POLE_LEN * t);
      for (let seg = 0; seg < 2; seg++) {
        const p = seg ? g.knee : g.hip, q = seg ? g.ankle : g.knee, r = seg ? 0.115 : 0.12;
        sub(a5, q, p);
        const u = clamp(((a4[0] - p[0]) * a5[0] + (a4[1] - p[1]) * a5[1] + (a4[2] - p[2]) * a5[2]) / dot(a5, a5), 0, 1);
        mad(a6, p, a5, u);
        sub(a6, a4, a6);
        const lat = dot(a6, RT) * s;
        const rest = Math.sqrt(Math.max(0, dot(a6, a6) - lat * lat));
        if (rest < r) need = Math.max(need, ((Math.sqrt(r * r - rest * rest) - lat) / (POLE_LEN * t)) * smooth(0, 0.05, r - rest));
      }
    }
    if (need > 0) {
      mad(a.pole, a.pole, RT, s * Math.min(need, 0.6) * w);
      norm(a.pole, a.pole);
      this.orientHand(i);
    }
  }

  /** Fist around the pole: knuckles across the shaft, wrist bent by at most 38 degrees. */
  orientHand(i: number): void {
    const a = this.arms[i], s = i ? 1 : -1;
    scale(a5, a.pole, -1);
    perp(a6, this.fd, a5);
    const c = dot(a6, this.fd), lim = Math.cos(38 * DEG);
    if (c < lim) {
      const x = Math.acos(clamp(c, -1, 1));
      const t = 38 * DEG / x, sx = Math.sin(x) || 1;
      const k0 = Math.sin((1 - t) * x) / sx, k1 = Math.sin(t * x) / sx;
      for (let k = 0; k < 3; k++) a6[k] = this.fd[k] * k0 + a6[k] * k1;
      norm(a6, a6);
    }
    // Y = thumb side along the shaft, -Z = knuckles
    const m = a.handB, along = dot(a5, a6), w = smooth(0.08, 0.34, Math.sqrt(Math.max(0, 1 - along * along)));
    perp(a5, a5, a6);
    /*
     * The thumb lies on the side to which the elbow bends; the shaft turns it away from there as far as a forearm rolls.
     * Beyond that the turn goes back to nothing, so that it does not flip where the shaft points the other way, and a shaft in
     * line with the forearm has no say.
     */
    cross(a8, a.hinge, a6);
    perp(a8, a8, a6);
    cross(a7, a6, a8);
    const roll = Math.atan2(dot(a5, a7), dot(a5, a8)), turn = w * Math.sign(roll) * rolled(Math.abs(roll));
    for (let k = 0; k < 3; k++) a5[k] = a8[k] * Math.cos(turn) + a7[k] * Math.sin(turn);
    cross(a7, a6, a5);
    m[0] = a7[0]; m[1] = a7[1]; m[2] = a7[2];
    m[3] = a5[0]; m[4] = a5[1]; m[5] = a5[2];
    m[6] = -a6[0]; m[7] = -a6[1]; m[8] = -a6[2];
    this.fist(i);
    scale(a5, a.pole, -1);
    basisYX(a.poleB, a5, a7);
  }
  /** Middle of the closed hand from its frame. */
  fist(i: number): void {
    const a = this.arms[i];
    at(a.grip, a.wrist, a.handB, GRIP[0] * (i ? 1 : -1), GRIP[1], GRIP[2]);
    copy(a.held, a.grip);
  }

  /* ---------------------------------------------------------------- lifts */

  private ride(state: SkierState, dt: number): void {
    this.wTuck = this.wAir = this.wIdle = 0;
    if (this.poling.w > 0) this.poling.reset();
    if (this.posture.w > 0) this.posture.reset();
    this.planted[0] = this.planted[1] = false;
    this.riding.update(state, this.seatM as ArrayLike<number>, this.seatKind === 'chair_lift', dt);
  }

  /** Boot, ski and foot frames hanging from a shank with direction d (knee to ankle). */
  bootFromShank(i: number, d: Vec, toesUp: number, yaw: number): void {
    const g = this.legs[i], k = this.skis[i], m = g.footB, X = this.RT;
    // shaft leans 15 degrees forward in the boot
    scale(a2, d, -1);
    const x = perp(a3, X, a2);
    rotate(a4, a2, x, 15 * DEG + toesUp * 0.2);
    rotate(a5, x, a4, -yaw);
    basisYX(m, a4, a5);
    at(g.foot, g.ankle, m, 0, -ANKLE_Y, -ANKLE_Z);
    copyMat(k.B, m);
    at(k.pos, g.foot, m, 0, -SOLE_H, 0);
    k.flex = -0.012;
  }

  /* ---------------------------------------------------------------- crash */

  private crash(state: SkierState, dt: number): void {
    const r = state.ragdoll, o = this.origin, fr = state.ragdollFrames;
    const g = (i: number, v: Vec): Vec => set(v, r[i * 3] - o[0], r[i * 3 + 1] - o[1], r[i * 3 + 2] - o[2]);
    this.planted[0] = this.planted[1] = false;
    this.wTuck = this.wAir = this.wIdle = 0;
    if (this.poling.w > 0) this.poling.reset();
    set(this.N, 0, 1, 0);
    if (this.ground) {
      const x = o[0], z = o[2], d = 0.4, h = this.ground;
      norm(this.N, set(this.N, (h(x - d, z) - h(x + d, z)) / (2 * d), 1, (h(x, z - d) - h(x, z + d)) / (2 * d)));
    }
    const hl = g(9, this.k0), hr = g(12, this.k1), sl = g(3, this.k2), sr = g(6, this.k3), nk = g(1, this.k4);
    const pel = g(2, this.pelvis);
    if (fr) {
      for (let k = 0; k < 9; k++) {
        this.BP[k] = fr[k];
        this.BC[k] = fr[9 + k];
        this.BH[k] = fr[18 + k];
      }
      ortho(this.BP);
      ortho(this.BC);
      ortho(this.BH);
    } else {
      // pelvis: right = hips, up = spine
      sub(a1, hr, hl);
      sub(a2, nk, pel);
      norm(a2, a2);
      basisYX(this.BP, a2, a1);
      sub(a1, sr, sl);
      basisYX(this.BC, a2, a1);
    }
    mixMat(this.B1, this.BP, this.BC, 0.33);
    mixMat(this.B2, this.BP, this.BC, 0.66);
    at(this.spine1, pel, this.BP, O.spine1[0], O.spine1[1], O.spine1[2]);
    at(this.spine2, this.spine1, this.B1, O.spine2[0], O.spine2[1], O.spine2[2]);
    at(this.chest, this.spine2, this.B2, O.chest[0], O.chest[1], O.chest[2]);
    at(this.neck, this.chest, this.BC, O.neck[0], O.neck[1], O.neck[2]);
    if (!fr) {
      g(0, a1);
      sub(a1, a1, nk);
      norm(a1, a1);
      // the head point sits above and slightly in front of the neck; limit the tilt to 55 degrees
      set(a3, this.BC[3], this.BC[4], this.BC[5]);
      const c = clamp(dot(a1, a3), -1, 1);
      if (c < 0.57) { perp(a4, a1, a3); for (let k = 0; k < 3; k++) a1[k] = a3[k] * 0.57 + a4[k] * 0.82; }
      swing(this.BH, this.BC, a3, a1);
    }
    mixMat(this.BN, this.BC, this.BH, 0.45);
    at(this.head, this.neck, this.BN, O.head[0], O.head[1], O.head[2]);
    this.shoulders(0);
    const trail = lag(dt, 0.2), v = len(this.vel), drag = Math.min(1, v / 4) / (v || 1);
    for (let i = 0; i < 2; i++) {
      const a = this.arms[i], l = this.legs[i], s = i ? 1 : -1;
      const sh = g(3 + i * 3, this.k0), el = g(4 + i * 3, this.k1), ha = g(5 + i * 3, this.k2);
      sub(a1, el, sh); norm(a1, a1);
      sub(a2, ha, el); norm(a2, a2);
      mad(a.elbow, a.shoulder, a1, L_UPPER);
      // hinge from the bend itself; an almost straight arm keeps the hinge it had, so that it never flips
      cross(a4, a1, a2);
      mad(a4, a4, a.hinge, 0.15);
      perp(a.hinge, a4, a1);
      mad(a.wrist, a.elbow, a2, L_FORE);
      copy(this.fd, a2);
      const rod = state.ragdollPoles;
      if (rod) set(a.pole, rod[i * 3], rod[i * 3 + 1], rod[i * 3 + 2]);
      else {
        // poles trail from the straps
        for (let k = 0; k < 3; k++) a5[k] = -this.vel[k] * drag - UP[k] * 0.75 + this.BC[k] * s * 0.3;
        norm(a5, a5);
        mix(a.pole, a.pole, a5, trail);
        norm(a.pole, a.pole);
      }
      this.gripRoll(a, a2);
      this.poleDown(a);
      this.orientHand(i);
      this.poleUp(i, 0.008);

      at(l.hip, pel, this.BP, O.hip[i][0], O.hip[i][1], O.hip[i][2]);
      const h = g(9 + i * 3, this.k0), kn = g(10 + i * 3, this.k1), an = g(11 + i * 3, this.k2);
      sub(a1, kn, h); norm(a1, a1);
      sub(a2, an, kn); norm(a2, a2);
      mad(l.knee, l.hip, a1, L_THIGH);
      mad(l.ankle, l.knee, a2, L_SHANK);
      const sk = state.skis[i], q = this.skis[i];
      set(a6, sk.pos.x - o[0], sk.pos.y - o[1], sk.pos.z - o[2]);
      if (fr) {
        const m = l.footB;
        for (let k = 0; k < 9; k++) m[k] = fr[27 + i * 9 + k];
        ortho(m);
        at(l.foot, l.ankle, m, 0, -ANKLE_Y, -ANKLE_Z);
        at(a7, l.foot, m, 0, -SOLE_H, 0);
        set(a5, m[3], m[4], m[5]);
        this.shaft(m, a2);
        at(l.foot, l.ankle, m, 0, -ANKLE_Y, -ANKLE_Z);
      } else {
        // boot follows the shank; the ski stays on it while the binding holds
        set(a3, this.BP[0], this.BP[1], this.BP[2]);
        cross(a4, a2, a1);
        if (len(a4) > 0.15) { norm(a4, a4); if (dot(a4, a3) < -0.3) scale(a4, a4, -1); mix(a3, a3, a4, 0.7); }
        copy(this.RT, a3);
        this.bootFromShank(i, copy(a5, a2), 0, 0);
        copy(a7, an);
      }
      sub(a7, a7, a6);
      const m = q.B;
      const on = fr ? len(a7) < 0.05 && dot(set(a4, sk.up.x, sk.up.y, sk.up.z), a5) > 0.99 : len(a7) < 0.32;
      q.flex = 0;
      if (on) {
        copyMat(m, l.footB);
        at(q.pos, l.foot, m, 0, -SOLE_H, 0);
      } else {
        copy(q.pos, a6);
        m[0] = sk.right.x; m[1] = sk.right.y; m[2] = sk.right.z;
        m[3] = sk.up.x; m[4] = sk.up.y; m[5] = sk.up.z;
        m[6] = -sk.fwd.x; m[7] = -sk.fwd.y; m[8] = -sk.fwd.z;
      }
    }
    this.finish();
    this.metrics.comError = 0;
  }

  /** Rolls a boot about its length until the shank, which points down along d, leans to the side by no more than the shaft gives way. */
  private shaft(m: Mat, d: Vec): void {
    const x = -(d[0] * m[0] + d[1] * m[1] + d[2] * m[2]), y = -(d[0] * m[3] + d[1] * m[4] + d[2] * m[5]), l = Math.hypot(x, y);
    /* a shank folded over the toe lies along the boot: a roll no longer helps */
    if (Math.abs(x) <= SHAFT || y <= 0) return;
    const e = Math.sign(x) * smooth(0, 0.3, y) * (Math.atan2(Math.abs(x), y) - Math.asin(SHAFT / l)), c = Math.cos(e), s = Math.sin(e);
    for (let k = 0; k < 3; k++) {
      const r = m[k], u = m[3 + k];
      m[k] = r * c - u * s;
      m[3 + k] = u * c + r * s;
    }
  }
  /** Turns the pole about the forearm f until the wrist is rolled by no more than 70 degrees. */
  private gripRoll(a: ArmPose, f: Vec): void {
    const c = dot(a.pole, f);
    cross(a3, f, a.hinge);
    norm(a3, a3);
    cross(a4, f, a3);
    const w = clamp(Math.atan2(dot(a.pole, a4), dot(a.pole, a3)), -70 * DEG, 70 * DEG), r = Math.sqrt(Math.max(0, 1 - c * c));
    for (let k = 0; k < 3; k++) a.pole[k] = f[k] * c + (a3[k] * Math.cos(w) + a4[k] * Math.sin(w)) * r;
  }
  /** A pole hangs from the strap when the hand is flung about: its tip hardly rises over the hand. */
  private poleDown(a: ArmPose): void {
    const { N } = this, up = dot(a.pole, N);
    if (up <= STRAP) return;
    const to = STRAP + (up - STRAP) * 0.25, flat = perp(a5, a.pole, N), l = Math.sqrt(1 - to * to);
    for (let k = 0; k < 3; k++) a.pole[k] = N[k] * to + flat[k] * l;
  }
  private k0 = vec();
  private k1 = vec();
  private k2 = vec();
  private k3 = vec();
  private k4 = vec();

  /* ---------------------------------------------------------------- output */

  finish(): void {
    const sum = set(this.sum, 0, 0, 0), arm = set(this.loc, 0, 0, 0);
    let ma = 0;
    for (const a of this.arms) {
      for (let k = 0; k < 3; k++) {
        arm[k] += (a.shoulder[k] * 0.423 + a.elbow[k] * 0.577) * M.arm + (a.elbow[k] * 0.543 + a.wrist[k] * 0.457) * M.fore
          + a.grip[k] * M.hand;
      }
      ma += M.arm + M.fore + M.hand;
    }
    for (let k = 0; k < 3; k++) {
      const w = arm[k] / ma - this.chest[k];
      this.armCom[k] = this.started ? this.armCom[k] + (w - this.armCom[k]) * this.armLag : w;
      sum[k] += arm[k];
    }
    at(a1, this.pelvis, this.BP, 0, 0.015, 0);
    at(a2, this.spine2, this.B2, 0, 0, -0.015);
    at(a3, this.chest, this.BC, 0, 0.15, -0.01);
    at(a4, this.head, this.BH, 0, 0.075, -0.01);
    for (let k = 0; k < 3; k++) sum[k] += a1[k] * M.lower + a2[k] * M.mid + a3[k] * M.upper + a4[k] * M.head;
    this.legMass(sum);
    scale(sum, sum, 1 / (M_SUM + (2 * this.skiMass) / BODY));
    const q = this.metrics;
    q.comError = len(sub(a1, sum, this.shift));
    copy(this.bodyCom, sum);
    q.footError = 0;
    for (let i = 0; i < 2; i++) {
      const g = this.legs[i], m = g.footB;
      sub(a1, g.knee, g.ankle);
      const ls = len(a1);
      sub(a2, g.hip, g.knee);
      q.footError = Math.max(q.footError, Math.abs(ls - L_SHANK), Math.abs(len(a2) - L_THIGH));
      q.knee[i] = Math.acos(clamp(dot(a1, a2) / (ls * len(a2)), -1, 1)) / DEG;
      const f = -(a1[0] * m[6] + a1[1] * m[7] + a1[2] * m[8]), u = a1[0] * m[3] + a1[1] * m[4] + a1[2] * m[5];
      q.shank[i] = Math.atan2(f, u) / DEG;
      q.shankSide[i] = Math.asin(clamp((a1[0] * m[0] + a1[1] * m[1] + a1[2] * m[2]) / ls, -1, 1)) / DEG;
    }
  }
  /** Body CoM relative to the physics CoM. */
  readonly bodyCom = vec();

  /** Jacket hem: six flaps hanging from the waist, pushed out by the thighs, lagging behind the hips. */
  private hemUpdate(dt: number): void {
    const { BP, BC, pelvis, bend, hemLift } = this;
    bend.side = BC[3] * BP[0] + BC[4] * BP[1] + BC[5] * BP[2];
    bend.front = -(BC[3] * BP[6] + BC[4] * BP[7] + BC[5] * BP[8]);
    for (let i = 0; i < HEM_BONES; i++) {
      const h = HEM[i], g = this.legs[i & 1];
      // a bent hip and a round back pull the jacket up behind, a sideways bend on the long side
      sub(a1, g.knee, g.hip); norm(a1, a1);
      const flex = clamp(-(a1[0] * BP[6] + a1[1] * BP[7] + a1[2] * BP[8]), 0, 1), back = i > 3 ? 1 : i > 1 ? 0.45 : 0;
      hemLift[i] = this.binding ? 0 : back * (0.030 * flex + 0.045 * clamp(bend.front, 0, 0.7)) + 0.10 * clamp((i & 1 ? -1 : 1) * bend.side, 0, 0.4);
      at(a1, pelvis, BP, h[0], h[1] + hemLift[i], h[2]);
      set(a2, 0, 0, 0);
      at(a2, a2, BP, h[3], h[4], h[5]);
      // gravity pulls a little, air and inertia push back
      const wind = Math.min(1, len(this.vel) / 30);
      for (let k = 0; k < 3; k++) a2[k] += (k === 1 ? -0.10 : 0) - this.acc[k] * 0.006 * (this.full ? 1 : 0) - this.vel[k] * 0.0028 * wind;
      norm(a2, a2);
      for (let n = 0; n < 2; n++) {
        mad(a3, a1, a2, HEM_LEN);
        for (let l = 0; l < 2; l++) pushOut(a3, this.legs[l].hip, this.legs[l].knee, 0.118, 0.012);
        sub(a2, a3, a1);
        norm(a2, a2);
      }
      if (this.full && this.binding === false) {
        const s = this.hemS[i].step(a2, dt);
        set(a2, s[0], s[1], s[2]);
        norm(a2, a2);
      }
      copy(this.hem[i], a2);
    }
  }
  private binding = false;

  private put(b: number, p: Vec, m: Mat): void {
    const i = b * 3, j = b * 9, { pos, rot } = this;
    pos[i] = p[0]; pos[i + 1] = p[1]; pos[i + 2] = p[2];
    for (let k = 0; k < 9; k++) rot[j + k] = m[k];
  }

  /** Bones of a leg from its joints and the frame of the pelvis; the boot is fixed. */
  private legBones(i: number, hip: Vec, knee: Vec, ankle: Vec, BP: Mat): void {
    const q = i * 11, f = this.legs[i].footB;
    sub(a1, knee, hip); norm(a1, a1);
    sub(a2, ankle, knee); norm(a2, a2);
    set(a3, 0, 0, 0);
    at(a3, a3, BP, 0, -0.8, -0.6);
    swing(m1, BP, a3, a1);
    this.put(B.thigh0 + q, hip, m1);
    mixMat(m2, BP, m1, 0.5);
    this.put(B.hip + q, hip, m2);
    // tibia turns with the boot, the femur end follows its hinge
    set(a5, f[0], f[1], f[2]);
    scale(a4, a2, -1);
    basisYX(m2, a4, a5);
    this.put(B.shank + q, knee, m2);
    set(a5, m2[0], m2[1], m2[2]);
    scale(a4, a1, -1);
    basisYX(m1, a4, a5);
    this.put(B.thigh1 + q, hip, m1);
    mixMat(m3, m1, m2, 0.5);
    mad(a5, knee, set(a6, m3[6], m3[7], m3[8]), -0.026 * (1 - dot(a1, a2)));
    this.put(B.knee + q, a5, m3);
  }
  /** Bone frames from joints; the same construction defines the bind pose. */
  emit(): void {
    this.put(B.pelvis, this.pelvis, this.BP);
    this.put(B.spine1, this.spine1, this.B1);
    this.put(B.spine2, this.spine2, this.B2);
    this.put(B.chest, this.chest, this.BC);
    this.put(B.neck, this.neck, this.BN);
    this.put(B.head, this.head, this.BH);
    for (let i = 0; i < 2; i++) {
      const a = this.arms[i], o = i * 9, s = i ? 1 : -1;
      sub(a1, a.elbow, a.shoulder); norm(a1, a1);
      sub(a2, a.wrist, a.elbow); norm(a2, a2);
      this.put(B.clav + o, a.clav, a.clavB);
      // swing-only frame at the shoulder: no twist reaches the armhole
      set(a3, 0, 0, 0);
      at(a3, a3, a.clavB, 0.45 * s, -0.75, -0.485);
      swing(m1, a.clavB, a3, a1);
      this.put(B.arm0 + o, a.shoulder, m1);
      mixMat(m2, a.clavB, m1, 0.5);
      this.put(B.armRoot + o, a.shoulder, m2);
      scale(a4, a1, -1);
      basisYX(m1, a4, a.hinge);
      this.put(B.arm1 + o, a.shoulder, m1);
      scale(a4, a2, -1);
      basisYX(m2, a4, a.hinge);
      this.put(B.fore0 + o, a.elbow, m2);
      mixMat(m3, m1, m2, 0.5);
      // the olecranon keeps its volume when the arm folds
      mad(a5, a.elbow, set(a6, m3[6], m3[7], m3[8]), 0.030 * (1 - dot(a1, a2)));
      this.put(B.elbow + o, a5, m3);
      set(a5, a.handB[0], a.handB[1], a.handB[2]);
      set(a6, a.hinge[0], a.hinge[1], a.hinge[2]);
      const d = dot(a5, a2);
      for (let k = 0; k < 3; k++) a6[k] = a6[k] * 0.4 + (a5[k] - a2[k] * d) * 0.6;
      basisYX(m3, a4, a6);
      this.put(B.fore1 + o, a.elbow, m3);
      this.put(B.hand + o, a.wrist, a.handB);
      this.put(B.pole + o, a.held, a.poleB);
      // the loop of a pole in the other hand goes along with it
      mixMat(m3, a.handB, a.poleB, smooth(0.02, 0.12, len(sub(a5, a.held, a.grip))));
      this.put(B.strap + i, a.held, m3);

      const g = this.legs[i];
      this.legBones(i, g.hip, g.knee, g.ankle, this.BP);
      this.put(B.foot + i * 11, g.foot, g.footB);
      this.emitSki(i);
    }
    for (let i = 0; i < HEM_BONES; i++) {
      const h = HEM[i];
      at(a1, this.pelvis, this.BP, h[0], h[1] + this.hemLift[i], h[2]);
      scale(a2, this.hem[i], -1);
      set(a3, this.BP[0], this.BP[1], this.BP[2]);
      basisYX(m1, a2, a3);
      this.put(B.hem + i, a1, m1);
    }
  }

  /** Reverse camber: the shovel and tail rise by flex * s^2 above the boot centre. */
  private emitSki(i: number): void {
    const k = this.skis[i], m = k.B;
    for (let j = 0; j < SKI_BONES; j++) {
      const s = SKI_S[j], z = -s * k.half, y = k.flex * s * s;
      at(a1, k.pos, m, 0, y, z);
      const sl = (2 * k.flex * s) / k.half, c = 1 / Math.sqrt(1 + sl * sl), n = sl * c;
      // pitch the bone about the ski's right axis
      for (let q = 0; q < 3; q++) {
        m1[q] = m[q];
        m1[3 + q] = m[3 + q] * c + m[6 + q] * n;
        m1[6 + q] = m[6 + q] * c - m[3 + q] * n;
      }
      this.put(B.ski0 + i * 11 + j, a1, m1);
    }
  }

  private crossfade(t: number, keepFeet: boolean): void {
    const { pos, rot, fadePos, fadeRot } = this;
    const moved = this.fadeTmp;
    for (let b = 0; b < BONES; b++) {
      const leg = b >= B.foot && b < B.hem && (b - B.hip) % 11 >= 5;
      if (keepFeet && leg) continue;
      for (let k = 0; k < 3; k++) pos[b * 3 + k] = fadePos[b * 3 + k] * (1 - t) + pos[b * 3 + k] * t;
      for (let k = 0; k < 9; k++) moved[k] = fadeRot[b * 9 + k] * (1 - t) + rot[b * 9 + k] * t;
      ortho(moved);
      for (let k = 0; k < 9; k++) rot[b * 9 + k] = moved[k];
    }
    if (!keepFeet) return;
    /* the boots stand where the new pose has them: the legs reach from the hips of the blend into them */
    for (let k = 0; k < 9; k++) moved[k] = rot[B.pelvis * 9 + k];
    for (let i = 0; i < 2; i++) {
      const o = O.hip[i], hip = this.k0, knee = this.k1, ankle = copy(this.k2, this.legs[i].ankle), j = (B.shank + i * 11) * 3;
      at(hip, set(this.k3, pos[B.pelvis * 3], pos[B.pelvis * 3 + 1], pos[B.pelvis * 3 + 2]), moved, o[0], o[1], o[2]);
      sub(this.k4, hip, ankle);
      const d = len(this.k4);
      if (d > REACH) mad(hip, ankle, this.k4, REACH / d);
      sub(this.k3, set(this.k3, pos[j], pos[j + 1], pos[j + 2]), hip);
      twoBone(hip, ankle, L_THIGH, L_SHANK, this.k3, knee, this.k4);
      this.legBones(i, hip, knee, ankle, moved);
    }
  }
  private fadeTmp = mat();

  /** Joints of the modelled mesh; call emit() afterwards to get the bind frames. */
  static bind(half = 0.85): PoseSolver {
    const s = new PoseSolver(0);
    const rot = RIG.bindRot;
    copy(s.pelvis, J.pelvis); copy(s.spine1, J.spine1); copy(s.spine2, J.spine2);
    copy(s.chest, J.chest); copy(s.neck, J.neck); copy(s.head, J.head);
    copyMat(s.BP, rot.pelvis as unknown as Mat); copyMat(s.B1, rot.spine1 as unknown as Mat);
    copyMat(s.B2, rot.spine2 as unknown as Mat); copyMat(s.BC, rot.chest as unknown as Mat);
    copyMat(s.BN, rot.neck as unknown as Mat); copyMat(s.BH, rot.head as unknown as Mat);
    for (let i = 0; i < 2; i++) {
      const a = s.arms[i], g = s.legs[i], k = s.skis[i], sg = i ? 1 : -1;
      copy(a.clav, i ? J.clav1 : J.clav0);
      copy(a.shoulder, i ? J.shoulder1 : J.shoulder0);
      copy(a.elbow, i ? J.elbow1 : J.elbow0);
      copy(a.wrist, i ? J.wrist1 : J.wrist0);
      sub(a1, a.shoulder, a.clav); norm(a1, a1);
      set(a2, 0, 0, 0);
      at(a2, a2, s.BC, O.sh[i][0], O.sh[i][1], O.sh[i][2]); norm(a2, a2);
      swing(a.clavB, s.BC, a2, a1);
      sub(a1, a.elbow, a.shoulder); sub(a2, a.wrist, a.elbow);
      cross(a.hinge, a1, a2); norm(a.hinge, a.hinge);
      // hand frame used in stance.py: knuckles and thumb directions
      set(a3, sg * -0.10, -0.12, -0.98); norm(a3, a3);
      set(a4, sg * -0.10, 1.0, -0.30); perp(a4, a4, a3);
      cross(a5, a3, a4);
      a.handB.set([a5[0], a5[1], a5[2], a4[0], a4[1], a4[2], -a3[0], -a3[1], -a3[2]]);
      at(a.grip, a.wrist, a.handB, GRIP[0] * sg, GRIP[1], GRIP[2]);
      copy(a.held, a.grip);
      copyMat(a.poleB, a.handB);
      copy(g.hip, i ? J.hip1 : J.hip0); copy(g.knee, i ? J.knee1 : J.knee0); copy(g.ankle, i ? J.ankle1 : J.ankle0);
      at(g.foot, g.ankle, g.footB, 0, -ANKLE_Y, -ANKLE_Z);
      at(k.pos, g.foot, g.footB, 0, -SOLE_H, 0);
      k.half = half;
    }
    s.binding = true;
    s.full = false;
    set(s.vel, 0, 0, 0);
    s.hemUpdate(0);
    s.emit();
    return s;
  }
}

/** Sine of the angle by which the shaft of a boot lets the shank lean to the side in a fall. */
const SHAFT = 0.34;
/** Sine of the angle over the snow from which the strap pulls a pole down in a fall. */
const STRAP = 0.35;
/** Grip centre in the hand frame (X mirrored for the left hand). */
export const GRIP = [-0.028, -0.004, -0.083] as const;
/** Hem flap pivots at the waist (pelvis frame) and their rest directions. */
const HEM_LEN = 0.19;
const HEM: readonly (readonly number[])[] = [
  [-0.095, 0.075, -0.115, -0.16, -0.97, -0.10], [0.095, 0.075, -0.115, 0.16, -0.97, -0.10],
  [-0.170, 0.070, 0.010, -0.22, -0.97, 0.02], [0.170, 0.070, 0.010, 0.22, -0.97, 0.02],
  [-0.085, 0.070, 0.115, -0.10, -0.96, 0.22], [0.085, 0.070, 0.115, 0.10, -0.96, 0.22],
];
