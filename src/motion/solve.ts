import type { BodyPose, V3 } from '../core/types';

/**
 * Turns 33 MediaPipe landmarks of a person facing the camera into a BodyPose.
 * Image points: x right, y down, 0..1. World points: metres, x right, y down, z away from the camera, hip centre at 0.
 * The person's own frame is right = -x, up = -y, back = +z, which is right-handed.
 */

const L = {
  nose: 0,
  earL: 7,
  earR: 8,
  shL: 11,
  shR: 12,
  elL: 13,
  elR: 14,
  wrL: 15,
  wrR: 16,
  hipL: 23,
  hipR: 24,
  knL: 25,
  knR: 26,
  anL: 27,
  anR: 28,
  heL: 29,
  heR: 30,
  toL: 31,
  toR: 32,
} as const;

export const LANDMARKS = 33;
/** Stride of the landmark array: image x, y, visibility, world x, y, z. */
export const LM_STRIDE = 6;

export const RAD = Math.PI / 180;

/**
 * Nobody leans more than 8 degrees on the spot with ease; on skis the same intent means 35-45 degrees.
 * Sway below `EASE` hardly counts: 2 degrees give 4, 5 give 16, 8 give 29, 11 give 41.
 */
const LEAN_GAIN = 4.3;
const EASE = 1.5 * RAD;
const MAX_LEAN = 0.9;
/** A bend of the trunk alone reaches further than a lean of the whole body. */
const TRUNK_GAIN = 0.85;

/** Lean at which a standing skier starts and stops turning. Shifting the weight from foot to foot stays below. */
const TURN_ON = 6 * RAD;
const TURN_OFF = 3.8 * RAD;
/** It has to last this long, s. */
const TURN_SURE = 0.06;

/** The tracker sees about three quarters of the real rotation: 33 degrees are a body turned by 45. */
const STOP_ON = 33 * RAD;
const STOP_FULL = 42 * RAD;
const STOP_OFF = 23 * RAD;

/** Distance of the ankles in trunk lengths: 0.45 hip-wide, 0.7 shoulder-wide, 0.95 half a metre, 1.35 three quarters. */
const PLOUGH_FROM = 0.86;
const PLOUGH_FULL = 1.34;

export interface Neutral {
  /** Lean of the whole body above the ankles and of the trunk alone while standing still, rad. */
  lean: number;
  torso: number;
  /** Lean of the trunk with the head: calmer than the trunk alone. */
  tip: number;
  pitch: number;
  twist: number;
  yaw: number;
  /** Height of the hips above the ankles and length of the trunk, image units (height = 1). */
  legs: number;
  trunk: number;
  /** Shoulder centre, for people whose legs are out of view. */
  x: number;
  y: number;
  /** Ankle distance in trunk lengths. */
  stance: number;
}

/** One hand from its shoulder in trunk lengths: up, and away from the body. */
export interface Hand {
  up: number;
  out: number;
  /** Elbow above the shoulder. */
  elbow: number;
  seen: number;
}

export interface Measure extends Neutral {
  confidence: number;
  /** Both ankles are seen inside the picture. */
  fullBody: boolean;
  /** How sure the tracker is about ankles and toes, 0..1: hidden feet are guessed at the edge of what hides them. */
  feet: number;
  hipY: number;
  noseY: number;
  ankleY: number;
  /** Shoulder width in the picture, image units. */
  shoulders: number;
  /** Knee angle, 180 degrees = straight, rad. */
  knee: number;
  /** The tracker took the person for somebody who shows the back. */
  reversed: boolean;
  left: Hand;
  right: Hand;
  arms: BodyPose['arms'];
}

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export function emptyPose(): BodyPose {
  const v = (x: number, y: number, z: number): V3 => ({ x, y, z });
  return {
    confidence: 0,
    lean: 0,
    angulation: 0,
    flexion: 0,
    torsoPitch: 0,
    twist: 0,
    wedge: 0,
    arms: { upperL: v(-0.3, -0.9, -0.3), foreL: v(-0.1, -0.3, -0.95), upperR: v(0.3, -0.9, -0.3), foreR: v(0.1, -0.3, -0.95) },
    hop: false,
    turn: 0,
    stop: 0,
    brake: 0,
    push: false,
  };
}

/** Exchanges front and back: the picture stays the same, left becomes right and near becomes far. */
export function turnRound(lm: Float32Array): void {
  for (let i = 0; i < LANDMARKS; i++) {
    // The points of the face come in threes per eye, all others in pairs.
    const j = i === 0 ? 0 : i < 7 ? ((i + 2) % 6) + 1 : i % 2 ? i + 1 : i - 1;
    if (j > i)
      for (let k = 0; k < LM_STRIDE; k++) {
        const a = i * LM_STRIDE + k, b = j * LM_STRIDE + k, v = lm[a];
        lm[a] = lm[b];
        lm[b] = v;
      }
    lm[i * LM_STRIDE + 5] *= -1;
  }
}

/** Geometry of one frame, without calibration. `aspect` = image width / height. */
export function measure(lm: Float32Array, aspect: number, out: Measure): Measure {
  const ix = (i: number) => lm[i * LM_STRIDE] * aspect;
  const iy = (i: number) => lm[i * LM_STRIDE + 1];
  const vis = (i: number) => lm[i * LM_STRIDE + 2];
  // World coordinates in the person's frame.
  const wx = (i: number) => -lm[i * LM_STRIDE + 3];
  const wy = (i: number) => -lm[i * LM_STRIDE + 4];
  const wz = (i: number) => lm[i * LM_STRIDE + 5];

  const shx = (ix(L.shL) + ix(L.shR)) / 2;
  const shy = (iy(L.shL) + iy(L.shR)) / 2;
  const hpx = (ix(L.hipL) + ix(L.hipR)) / 2;
  const hpy = (iy(L.hipL) + iy(L.hipR)) / 2;
  // Heels and toes steady the middle of the feet.
  const anx = (ix(L.anL) + ix(L.anR)) / 4 + (ix(L.heL) + ix(L.heR) + ix(L.toL) + ix(L.toR)) / 8;
  const any = (iy(L.anL) + iy(L.anR)) / 2;

  const upper = Math.min(vis(L.shL), vis(L.shR));
  const hips = Math.min(vis(L.hipL), vis(L.hipR));
  const feet = Math.min(vis(L.anL), vis(L.anR));
  // Feet below the edge of the picture are guessed, and still reported as seen.
  out.fullBody = feet > (out.fullBody ? 0.35 : 0.5) && hips > 0.5 && Math.max(iy(L.anL), iy(L.anR)) < 1;
  out.feet = (feet + Math.min(vis(L.toL), vis(L.toR))) / 2;
  out.confidence = out.fullBody ? Math.min(upper, hips, feet + 0.25) : Math.min(upper, 0.4 + 0.6 * hips);

  out.torso = Math.atan2(-(shx - hpx), Math.max(0.02, hpy - shy));
  const top = (ix(L.nose) + ix(L.earL) + ix(L.earR)) / 3;
  out.tip = Math.atan2(-((shx + top) / 2 - hpx), Math.max(0.02, hpy - (shy + iy(L.nose)) / 2));
  // Centre of mass of a standing person sits a little above the hips.
  const cx = hpx * 0.62 + shx * 0.38;
  const cy = hpy * 0.62 + shy * 0.38;
  out.lean = out.fullBody ? Math.atan2(-(cx - anx), Math.max(0.05, any - cy)) : out.torso;
  out.legs = any - hpy;
  const trunk = Math.max(0.02, Math.hypot(shx - hpx, shy - hpy));
  out.trunk = trunk;
  out.x = shx;
  out.y = shy;
  out.hipY = hpy;
  out.noseY = iy(L.nose);
  out.ankleY = any;
  out.shoulders = Math.abs(ix(L.shL) - ix(L.shR));

  const wsx = (wx(L.shL) + wx(L.shR)) / 2;
  const wsy = (wy(L.shL) + wy(L.shR)) / 2;
  const wsz = (wz(L.shL) + wz(L.shR)) / 2;
  const whx = (wx(L.hipL) + wx(L.hipR)) / 2;
  const why = (wy(L.hipL) + wy(L.hipR)) / 2;
  const whz = (wz(L.hipL) + wz(L.hipR)) / 2;
  out.pitch = Math.atan2(whz - wsz, Math.max(0.05, wsy - why));
  const sr = wx(L.shR) - wx(L.shL);
  const sb = wz(L.shR) - wz(L.shL);
  const hr = wx(L.hipR) - wx(L.hipL);
  const hb = wz(L.hipR) - wz(L.hipL);
  out.reversed = sr < -0.05 && hr < 0;
  const ys = Math.atan2(sb, sr);
  const yh = Math.atan2(hb, hr);
  out.twist = Math.atan2(Math.sin(ys - yh), Math.cos(ys - yh));
  // Hips and shoulders together: turning only the shoulders is part of skiing.
  out.yaw = Math.atan2(sb + hb * 1.5, sr + hr * 1.5);
  out.stance = Math.abs(ix(L.anL) - ix(L.anR)) / trunk;

  const knee = (h: number, k: number, a: number) => {
    const ax = wx(h) - wx(k), ay = wy(h) - wy(k), az = wz(h) - wz(k);
    const bx = wx(a) - wx(k), by = wy(a) - wy(k), bz = wz(a) - wz(k);
    return Math.acos(clamp((ax * bx + ay * by + az * bz) / (Math.hypot(ax, ay, az) * Math.hypot(bx, by, bz) || 1), -1, 1));
  };
  out.knee = (knee(L.hipL, L.knL, L.anL) + knee(L.hipR, L.knR, L.anR)) / 2;

  const hand = (sh: number, el: number, wr: number, side: number, o: Hand) => {
    o.up = (iy(sh) - iy(wr)) / trunk;
    o.out = ((ix(wr) - ix(sh)) * side) / trunk;
    o.elbow = (iy(sh) - iy(el)) / trunk;
    o.seen = Math.min(vis(sh), vis(el));
  };
  hand(L.shL, L.elL, L.wrL, 1, out.left);
  hand(L.shR, L.elR, L.wrR, -1, out.right);

  // Torso frame for the arms.
  let n = Math.hypot(sr, wy(L.shR) - wy(L.shL), sb) || 1;
  const rx = sr / n;
  const ry = (wy(L.shR) - wy(L.shL)) / n;
  const rz = sb / n;
  let ux = wsx - whx;
  let uy = wsy - why;
  let uz = wsz - whz;
  const d = ux * rx + uy * ry + uz * rz;
  ux -= d * rx;
  uy -= d * ry;
  uz -= d * rz;
  n = Math.hypot(ux, uy, uz) || 1;
  ux /= n;
  uy /= n;
  uz /= n;
  const bx = ry * uz - rz * uy;
  const by = rz * ux - rx * uz;
  const bz = rx * uy - ry * ux;
  const dir = (a: number, b: number, o: V3) => {
    const x = wx(b) - wx(a);
    const y = wy(b) - wy(a);
    const z = wz(b) - wz(a);
    const l = Math.hypot(x, y, z) || 1;
    o.x = (x * rx + y * ry + z * rz) / l;
    o.y = (x * ux + y * uy + z * uz) / l;
    o.z = (x * bx + y * by + z * bz) / l;
  };
  dir(L.shL, L.elL, out.arms.upperL);
  dir(L.elL, L.wrL, out.arms.foreL);
  dir(L.shR, L.elR, out.arms.upperR);
  dir(L.elR, L.wrR, out.arms.foreR);
  return out;
}

export function emptyMeasure(): Measure {
  const hand = (): Hand => ({ up: -0.7, out: 0.3, elbow: -0.5, seen: 0 });
  return {
    lean: 0,
    torso: 0,
    tip: 0,
    pitch: 0,
    twist: 0,
    yaw: 0,
    legs: 0,
    trunk: 0,
    x: 0,
    y: 0,
    stance: 0.5,
    confidence: 0,
    fullBody: false,
    feet: 0,
    hipY: 0,
    noseY: 0,
    ankleY: 0,
    shoulders: 0,
    knee: Math.PI,
    reversed: false,
    left: hand(),
    right: hand(),
    arms: emptyPose().arms,
  };
}

export const NEUTRAL_KEYS = ['lean', 'torso', 'tip', 'pitch', 'twist', 'yaw', 'legs', 'trunk', 'x', 'y', 'stance'] as const satisfies readonly (keyof Neutral)[];

/** Component-wise median of the calibration frames. */
export function neutralFrom(frames: readonly Neutral[]): Neutral {
  const out = {} as Neutral;
  for (const k of NEUTRAL_KEYS) {
    const a = frames.map((f) => f[k]).sort((p, q) => p - q);
    out[k] = a[a.length >> 1];
  }
  return out;
}

/** One-euro filter (Casiez et al. 2012): smooth at rest, fast in motion. Also predicts `ahead` seconds. */
export class OneEuro {
  private x = NaN;
  private dx = 0;
  constructor(
    private readonly minCutoff: number,
    private readonly beta: number,
  ) {}

  next(v: number, dt: number, ahead = 0): number {
    if (Number.isNaN(this.x)) {
      this.x = v;
      return v;
    }
    const alpha = (fc: number) => 1 / (1 + 1 / (2 * Math.PI * fc * dt));
    const raw = (v - this.x) / dt;
    this.dx += alpha(3) * (raw - this.dx);
    this.x += alpha(this.minCutoff + this.beta * Math.abs(this.dx)) * (v - this.x);
    return this.x + this.dx * ahead;
  }

  reset(): void {
    this.x = NaN;
    this.dx = 0;
  }
}

/** Both hands go from the chest down past the hips in one swing. */
class PoleSwing {
  private readonly l: number[] = [];
  private readonly r: number[] = [];
  private readonly t: number[] = [];
  private hold = 0;

  /** Heights of the hands in trunk lengths of the neutral stance. */
  next(l: number, r: number, dt: number): boolean {
    this.hold -= dt;
    for (let i = 0; i < this.t.length; i++) this.t[i] += dt;
    while (this.t.length && this.t[0] > 0.6) {
      this.t.shift();
      this.l.shift();
      this.r.shift();
    }
    const top = (a: number[]) => a.reduce((m, v) => Math.max(m, v), -9);
    const was = Math.min(top(this.l), top(this.r));
    const swung = was > -0.42 && top(this.l) - l > 0.45 && top(this.r) - r > 0.45 && Math.max(l, r) < -0.74;
    this.l.push(l);
    this.r.push(r);
    this.t.push(0);
    if (swung) {
      this.hold = 0.3;
      this.t.length = this.l.length = this.r.length = 0;
    }
    return this.hold > 0;
  }

  reset(): void {
    this.hold = this.t.length = this.l.length = this.r.length = 0;
  }
}

/** Calibrated, filtered pose. Call once per camera frame. */
export class PoseSolver {
  readonly pose: BodyPose = emptyPose();
  neutral: Neutral | null = null;
  /** Somebody who leans only a little gets the same turns. */
  gain = 1;
  /** The tracker mixes up front and back of this player, so a turn of the body has to last longer to count. */
  wary = false;
  private readonly f = {
    lean: new OneEuro(1.5, 2.2),
    ang: new OneEuro(1.2, 3),
    flex: new OneEuro(1.6, 4),
    pitch: new OneEuro(1.2, 3),
    twist: new OneEuro(1, 2),
  };
  /** Signs with a threshold are smoothed without looking ahead: prediction would make them out of noise. */
  private yaw = 0;
  private wide = 0;
  private readonly armFilters = Array.from({ length: 12 }, () => new OneEuro(2, 1.5));
  private readonly swing = new PoleSwing();
  private hipPrev = NaN;
  private hipVel = 0;
  private hopHold = 0;
  private whole = 1;
  private spread = 0;
  private plough = false;
  private body = 0;
  private footless = 0;
  private both = 0;
  private sure = 0;

  update(m: Measure, dt: number, latency: number): BodyPose {
    const p = this.pose;
    const n = this.neutral;
    const trust = m.reversed ? 0 : m.confidence;
    p.confidence += (trust - p.confidence) * Math.min(1, dt * 12);
    if (!n || trust < 0.3) {
      p.hop = p.push = false;
      return p;
    }
    const ahead = Math.min(0.05, latency);

    const calm = 1 - Math.exp(-dt / 0.12);
    this.yaw += (Math.atan2(Math.sin(m.yaw - n.yaw), Math.cos(m.yaw - n.yaw)) - this.yaw) * (this.wary ? 1 - Math.exp(-dt / 0.22) : calm);
    const yaw = this.yaw;
    const turned = Math.abs(yaw);
    const stopping = turned > (p.stop ? STOP_OFF : STOP_ON) && !(m.left.up > 0.3 || m.right.up > 0.3);
    // Below 0.8 the skis only drift and the way doubles, so whoever turns far enough to be understood also stops.
    p.stop = stopping ? Math.sign(yaw) * Math.max(0.9, smooth(STOP_OFF, STOP_FULL, turned)) : 0;
    // Seen from the side the body tells nothing about a lean.
    const front = 1 - smooth(24 * RAD, 36 * RAD, turned);

    // Without feet the trunk alone steers; each way of measuring has its own neutral value.
    // Feet that are hidden for a moment keep their last word.
    this.footless = m.fullBody ? 0 : this.footless + dt;
    const feet = this.footless < 0.4;
    if (m.fullBody) this.body = m.lean - n.lean;
    const body = this.body;
    const torso = m.torso - n.torso;
    this.whole += ((feet ? 1 : 0) - this.whole) * Math.min(1, dt * 6);
    const lean = (torso * TRUNK_GAIN + (body - torso * TRUNK_GAIN) * this.whole) * this.gain;
    const eased = Math.sign(lean) * (Math.sqrt(lean * lean + EASE * EASE) - EASE);
    p.lean = clamp(this.f.lean.next(eased * LEAN_GAIN * front, dt, ahead), -MAX_LEAN, MAX_LEAN);
    // Weight on one foot moves the hips and leaves the trunk upright; who wants to turn leans with both.
    this.both += ((feet ? body * 0.6 + (m.tip - n.tip) * 0.4 : (m.tip - n.tip) * TRUNK_GAIN) * front * this.gain - this.both) * (1 - Math.exp(-dt / 0.13));
    const size = Math.abs(this.both);
    this.sure = size > TURN_ON ? this.sure + dt : 0;
    p.turn = this.sure > TURN_SURE || (p.turn * this.both > 0 && size > TURN_OFF) ? Math.sign(this.both) * clamp(size / (8 * RAD), 0.5, 1) : 0;
    p.angulation = clamp(this.f.ang.next(m.fullBody ? (torso - body) * front : 0, dt), -0.6, 0.6);

    // Crouching shortens the hip height; without visible legs the shoulders drop by the same real distance.
    const drop = m.fullBody ? 1 - m.legs / n.legs : (m.y - n.y) / (n.trunk * 1.6);
    p.flexion = clamp(this.f.flex.next(smooth(0.03, 0.42, drop), dt, ahead * 0.5), 0, 1);
    p.torsoPitch = clamp(this.f.pitch.next(m.pitch - n.pitch, dt), -0.4, 1.5);
    p.twist = clamp(this.f.twist.next(m.twist - n.twist, dt), -1, 1);

    // Trunk lengths of the neutral stance: a bent trunk is short in the picture.
    const scale = m.trunk / n.trunk;
    const from = Math.max(PLOUGH_FROM, n.stance + 0.22);
    if (m.fullBody || !feet) this.wide += ((feet && !stopping ? (m.stance * scale - from) / Math.max(PLOUGH_FULL - from, 0.4) : -0.5) - this.wide) * calm;
    this.plough = this.wide > (this.plough ? 0.02 : 0.12);
    p.wedge = this.plough ? clamp(0.3 + 0.75 * this.wide, 0, 1) : 0;

    // Arms spread at shoulder height.
    const open = (h: Hand) => smooth(0.66, 0.86, h.out * scale) * smooth(-0.62, -0.36, h.up * scale) * (1 - smooth(0.45, 0.65, h.up * scale));
    this.spread += ((stopping ? 0 : Math.min(open(m.left), open(m.right))) - this.spread) * calm;
    p.brake = this.spread > (p.brake ? 0.35 : 0.6) ? 1 : 0;
    p.push = this.swing.next(m.left.up * scale, m.right.up * scale, dt) && !stopping && !p.brake;

    // Take-off: hips rise faster than about 1.1 m/s and the body is stretched. A trunk of about 0.5 m gives the scale.
    if (!Number.isNaN(this.hipPrev)) {
      const v = ((this.hipPrev - m.hipY) * 0.5) / n.trunk / dt;
      this.hipVel += (v - this.hipVel) * (1 - Math.exp(-dt / 0.045));
    }
    this.hipPrev = m.hipY;
    this.hopHold -= dt;
    p.hop = false;
    if (m.fullBody && !stopping && this.hipVel > 1.1 && m.y < n.y + 0.15 * n.trunk && this.hopHold <= 0) {
      p.hop = true;
      this.hopHold = 0.6;
    }

    const a = m.arms;
    this.arm(a.upperL, p.arms.upperL, 0, dt, ahead);
    this.arm(a.foreL, p.arms.foreL, 3, dt, ahead);
    this.arm(a.upperR, p.arms.upperR, 6, dt, ahead);
    this.arm(a.foreR, p.arms.foreR, 9, dt, ahead);
    return p;
  }

  private arm(s: V3, o: V3, i: number, dt: number, ahead: number): void {
    o.x = this.armFilters[i].next(s.x, dt, ahead);
    o.y = this.armFilters[i + 1].next(s.y, dt, ahead);
    o.z = this.armFilters[i + 2].next(s.z, dt, ahead);
    const l = Math.hypot(o.x, o.y, o.z) || 1;
    o.x /= l;
    o.y /= l;
    o.z /= l;
  }

  /** Nobody in the picture: fade the influence out instead of freezing the last pose. */
  lost(dt: number): void {
    const p = this.pose;
    p.confidence = Math.max(0, p.confidence - dt * 2.5);
    p.hop = p.push = false;
    this.hipPrev = NaN;
  }

  /** A new neutral stance starts from rest. */
  begin(n: Neutral): void {
    this.neutral = n;
    for (const f of Object.values(this.f)) f.reset();
    this.swing.reset();
    this.hipPrev = NaN;
    this.wide = -0.5;
    this.hipVel = this.yaw = this.spread = this.body = this.footless = this.both = this.sure = 0;
    this.whole = 1;
    this.plough = false;
    const p = this.pose;
    p.lean = p.turn = p.stop = p.brake = p.wedge = p.flexion = p.twist = p.angulation = p.torsoPitch = 0;
    p.hop = p.push = false;
  }
}
