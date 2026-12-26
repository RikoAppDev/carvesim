import type { BodyPose, V3 } from '../core/types';

/**
 * Turns 33 MediaPipe landmarks of a person facing the camera into a BodyPose.
 * Image points: x right, y down, 0..1. World points: metres, x right, y down, z away from the camera, hip centre at 0.
 * The person's own frame is right = -x, up = -y, back = +z, which is right-handed.
 */

const L = {
  nose: 0,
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
  toeL: 31,
  toeR: 32,
} as const;

export const LANDMARKS = 33;
/** Stride of the landmark array: image x, y, visibility, world x, y, z. */
export const LM_STRIDE = 6;

/** People can lean 12-15 degrees on the spot without falling; on skis the same intent means 35-45 degrees. */
const LEAN_GAIN = 2.8;
const MAX_LEAN = 0.9;

export interface Neutral {
  /** Whole-body and torso lean while standing still, rad. */
  lean: number;
  torso: number;
  pitch: number;
  twist: number;
  /** Height of the hips above the ankles and of the shoulders above the hips, image units (height = 1). */
  legs: number;
  trunk: number;
  /** Shoulder centre, for people whose legs are out of view. */
  x: number;
  y: number;
  /** Ankle distance over hip width. */
  stance: number;
}

export interface Measure extends Neutral {
  confidence: number;
  fullBody: boolean;
  hipY: number;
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
  };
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
  const anx = (ix(L.anL) + ix(L.anR)) / 2;
  const any = (iy(L.anL) + iy(L.anR)) / 2;

  const upper = Math.min(vis(L.shL), vis(L.shR));
  const hips = Math.min(vis(L.hipL), vis(L.hipR));
  const feet = Math.min(vis(L.anL), vis(L.anR));
  out.fullBody = feet > 0.45 && hips > 0.5;
  out.confidence = out.fullBody ? Math.min(upper, hips, feet + 0.25) : Math.min(upper, 0.4 + 0.6 * hips);

  out.torso = Math.atan2(-(shx - hpx), Math.max(0.02, hpy - shy));
  if (out.fullBody) {
    // Centre of mass of a standing person sits a little above the hips.
    const cx = hpx * 0.62 + shx * 0.38;
    const cy = hpy * 0.62 + shy * 0.38;
    out.lean = Math.atan2(-(cx - anx), Math.max(0.05, any - cy));
  } else {
    out.lean = out.torso;
  }
  out.legs = any - hpy;
  out.trunk = Math.hypot(shx - hpx, shy - hpy);
  out.x = shx;
  out.y = shy;
  out.hipY = hpy;

  const wsx = (wx(L.shL) + wx(L.shR)) / 2;
  const wsy = (wy(L.shL) + wy(L.shR)) / 2;
  const wsz = (wz(L.shL) + wz(L.shR)) / 2;
  const whx = (wx(L.hipL) + wx(L.hipR)) / 2;
  const why = (wy(L.hipL) + wy(L.hipR)) / 2;
  const whz = (wz(L.hipL) + wz(L.hipR)) / 2;
  out.pitch = Math.atan2(whz - wsz, Math.max(0.05, wsy - why));
  const yaw = (a: number, b: number) => Math.atan2(wz(b) - wz(a), wx(b) - wx(a));
  out.twist = yaw(L.shL, L.shR) - yaw(L.hipL, L.hipR);
  const hipWidth = Math.max(0.03, Math.abs(ix(L.hipL) - ix(L.hipR)));
  out.stance = Math.abs(ix(L.anL) - ix(L.anR)) / hipWidth;

  // Torso frame for the arms.
  let rx = wx(L.shR) - wx(L.shL);
  let ry = wy(L.shR) - wy(L.shL);
  let rz = wz(L.shR) - wz(L.shL);
  let n = Math.hypot(rx, ry, rz) || 1;
  rx /= n;
  ry /= n;
  rz /= n;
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
  return {
    lean: 0,
    torso: 0,
    pitch: 0,
    twist: 0,
    legs: 0,
    trunk: 0,
    x: 0,
    y: 0,
    stance: 1,
    confidence: 0,
    fullBody: false,
    hipY: 0,
    arms: emptyPose().arms,
  };
}

/** Component-wise median of the calibration frames. */
export function neutralFrom(frames: readonly Neutral[]): Neutral {
  const med = (k: keyof Neutral) => {
    const a = frames.map((f) => f[k]).sort((p, q) => p - q);
    return a[a.length >> 1];
  };
  return {
    lean: med('lean'),
    torso: med('torso'),
    pitch: med('pitch'),
    twist: med('twist'),
    legs: med('legs'),
    trunk: med('trunk'),
    x: med('x'),
    y: med('y'),
    stance: med('stance'),
  };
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

/** Calibrated, filtered pose. Call once per camera frame. */
export class PoseSolver {
  readonly pose: BodyPose = emptyPose();
  neutral: Neutral | null = null;
  private readonly f = {
    lean: new OneEuro(1.6, 5),
    ang: new OneEuro(1.2, 3),
    flex: new OneEuro(1.6, 4),
    pitch: new OneEuro(1.2, 3),
    twist: new OneEuro(1, 2),
    wedge: new OneEuro(1.2, 2),
  };
  private readonly armFilters = Array.from({ length: 12 }, () => new OneEuro(2, 1.5));
  private hipPrev = NaN;
  private hipVel = 0;
  private hopHold = 0;

  update(m: Measure, dt: number, latency: number): BodyPose {
    const p = this.pose;
    const n = this.neutral;
    p.confidence += (m.confidence - p.confidence) * Math.min(1, dt * 12);
    if (!n || m.confidence < 0.3) {
      p.hop = false;
      return p;
    }
    const ahead = Math.min(0.07, latency);
    const lean = (m.lean - n.lean) * LEAN_GAIN;
    p.lean = clamp(this.f.lean.next(lean, dt, ahead), -MAX_LEAN, MAX_LEAN);
    const ang = m.fullBody ? m.torso - n.torso - (m.lean - n.lean) : 0;
    p.angulation = clamp(this.f.ang.next(ang, dt), -0.6, 0.6);

    // Crouching shortens the hip height; without visible legs the shoulders drop by the same real distance.
    const drop = m.fullBody ? 1 - m.legs / n.legs : (m.y - n.y) / (n.trunk * 1.75);
    p.flexion = clamp(this.f.flex.next(smooth(0.03, 0.42, drop), dt, ahead * 0.5), 0, 1);
    p.torsoPitch = clamp(this.f.pitch.next(m.pitch - n.pitch, dt), -0.4, 1.5);
    p.twist = clamp(this.f.twist.next(m.twist - n.twist, dt), -1, 1);
    const wide = m.fullBody ? smooth(Math.max(1.9, n.stance * 1.45), Math.max(3.1, n.stance * 2.2), m.stance) : 0;
    p.wedge = clamp(this.f.wedge.next(wide, dt), 0, 1);

    // Take-off: hips rise faster than about 1.1 m/s. A trunk is roughly 0.5 m long, which gives the scale.
    const scale = 0.5 / n.trunk;
    if (!Number.isNaN(this.hipPrev)) {
      const v = ((this.hipPrev - m.hipY) * scale) / dt;
      this.hipVel += (v - this.hipVel) * Math.min(1, dt * 22);
    }
    this.hipPrev = m.hipY;
    this.hopHold -= dt;
    p.hop = false;
    if (m.fullBody && this.hipVel > 1.1 && this.hopHold <= 0) {
      p.hop = true;
      this.hopHold = 0.6;
    }

    const src = [m.arms.upperL, m.arms.foreL, m.arms.upperR, m.arms.foreR];
    const dst = [p.arms.upperL, p.arms.foreL, p.arms.upperR, p.arms.foreR];
    for (let i = 0; i < 4; i++) {
      const o = dst[i];
      o.x = this.armFilters[i * 3].next(src[i].x, dt, ahead);
      o.y = this.armFilters[i * 3 + 1].next(src[i].y, dt, ahead);
      o.z = this.armFilters[i * 3 + 2].next(src[i].z, dt, ahead);
      const l = Math.hypot(o.x, o.y, o.z) || 1;
      o.x /= l;
      o.y /= l;
      o.z /= l;
    }
    return p;
  }

  /** Nobody in the picture: fade the influence out instead of freezing the last pose. */
  lost(dt: number): void {
    this.pose.confidence = Math.max(0, this.pose.confidence - dt * 2.5);
    this.pose.hop = false;
    this.hipPrev = NaN;
  }
}
