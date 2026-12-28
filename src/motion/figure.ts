import { LANDMARKS, LM_STRIDE } from './solve';

/**
 * A person made of the 33 points the tracker reports: shows the moves on the screen and stands in for a player in checks.
 * Room: x to the right of the picture, y up from the floor, z away from the camera, metres. The person faces the camera.
 */

export interface Arm {
  /** Upper arm: away from the side of the body and forward up, rad from hanging. */
  out: number;
  front: number;
  /** Elbow, rad from straight. */
  bend: number;
}

/** How somebody stands. Angles in rad, sides seen by the person, positive to the own right. */
export interface Stand {
  /** Whole body about the ankles, and the trunk on top of that. */
  lean: number;
  side: number;
  /** Trunk forward from the hips. */
  pitch: number;
  /** Share of the hip height lost by bending the knees. */
  crouch: number;
  /** Hips over one foot with the trunk upright, m. */
  shift: number;
  /** Distance of the ankles, m, and how far each heel is turned out. */
  feet: number;
  heels: number;
  /** Whole body turned about the vertical axis, and the shoulders over the hips. */
  yaw: number;
  twist: number;
  /** Feet above the floor, m. */
  lift: number;
  /** Place on the floor: to the right of the picture and from the camera, m. */
  x: number;
  z: number;
  left: Arm;
  right: Arm;
}

export interface Build {
  /** m */
  height: number;
  /** Hip width against the average. */
  hips: number;
  /** Hip joint above the floor as a share of the height: 0.53 for adults, 0.48 for a small child. */
  legs: number;
}

export const ADULT: Build = { height: 1.8, hips: 1, legs: 0.53 };

export interface Lens {
  /** Height above the floor, m. */
  height: number;
  /** Optical axis above the horizon, rad. */
  tilt: number;
  /** Vertical angle of view, rad. */
  view: number;
  /** Width over height of the picture. */
  aspect: number;
  roll?: number;
}

const arm = (out: number, front: number, bend: number): Arm => ({ out, front, bend });

/** Upright, feet hip-wide, hands a little in front: the neutral stance of a skier. */
export const stand = (o: Partial<Stand> = {}): Stand => ({
  lean: 0, side: 0, pitch: 0, crouch: 0, shift: 0, feet: 0.26, heels: 0, yaw: 0, twist: 0, lift: 0, x: 0, z: 2.5,
  left: arm(0.28, 0.25, 0.9), right: arm(0.28, 0.25, 0.9),
  ...o,
});

type P = [number, number, number];
const mix = (a: P, ka: number, b: P, kb: number, c: P, kc: number): P => [a[0] * ka + b[0] * kb + c[0] * kc, a[1] * ka + b[1] * kb + c[1] * kc, a[2] * ka + b[2] * kb + c[2] * kc];
const unit = (a: P): P => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: P, b: P): P => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Joints in the room: 33 points as x, y, z. Lengths of the segments after Drillis and Contini (1966). */
export function joints(s: Stand, b: Build = ADULT, out = new Float64Array(LANDMARKS * 3)): Float64Array {
  const H = b.height;
  const put = (i: number, p: P): void => out.set(p, i * 3);
  const cy = Math.cos(s.yaw), sy = Math.sin(s.yaw);
  const U: P = [0, 1, 0];
  const F: P = [-sy, 0, -cy];
  const R: P = [-cy, 0, sy];
  const at = (o: P, r: number, u: number, f: number): P => [o[0] + R[0] * r + F[0] * f, o[1] + u, o[2] + R[2] * r + F[2] * f];
  const floor: P = [s.x, s.lift, s.z];

  const ankleY = 0.039 * H;
  const thigh = (b.legs - 0.285 * (b.legs / 0.53)) * H;
  const shank = 0.285 * (b.legs / 0.53) * H - ankleY;
  const reach = (thigh + shank) * 0.999;
  const half = 0.056 * H * b.hips;
  const low = (b.legs * H - ankleY) * (1 - s.crouch);
  /* The hips go back as the trunk comes forward, which keeps the weight over the feet. */
  const hipF = -0.3 * 0.288 * H * Math.sin(s.pitch) * (0.4 + s.crouch);
  let hipR = low * Math.sin(s.lean) + s.shift;
  let hipU = low * Math.cos(s.lean);
  const ankles = [-1, 1].map((k) => at(floor, k * s.feet * 0.5, ankleY, 0));
  for (let i = 0; i < 2; i++) {
    const k = i ? 1 : -1;
    const dx = hipR + k * half - k * s.feet * 0.5;
    hipU = Math.min(hipU, Math.sqrt(Math.max(0.04, reach * reach - dx * dx - hipF * hipF)));
  }
  const hip = at(floor, hipR, ankleY + hipU, hipF);

  const roll = s.lean + s.side;
  const up = unit(mix(R, Math.sin(roll), U, Math.cos(roll) * Math.cos(s.pitch), F, Math.cos(roll) * Math.sin(s.pitch)));
  const ct = Math.cos(s.twist), st = Math.sin(s.twist);
  const across: P = [R[0] * ct - F[0] * st, -Math.tan(roll) * 0.9, R[2] * ct - F[2] * st];
  const front = unit(cross(across, up));
  const right = unit(cross(up, front));
  const trunk = 0.288 * H * (b.legs < 0.53 ? 1 + (0.53 - b.legs) * 1.2 : 1);
  const neck = mix(hip, 1, up, trunk, up, 0);
  const on = (o: P, r: number, u: number, f: number): P => {
    const p = mix(right, r, up, u, front, f);
    return [o[0] + p[0], o[1] + p[1], o[2] + p[2]];
  };

  for (let i = 0; i < 2; i++) {
    const k = i ? 1 : -1;
    const h = at(hip, k * half, 0, 0);
    put(23 + i, h);
    const a = ankles[i];
    put(27 + i, a);
    /* Knee: two segments between hip and ankle, bent towards the toes. */
    const q = -k * s.heels;
    const cq = Math.cos(q), sq = Math.sin(q);
    const toe: P = [F[0] * cq + R[0] * sq, 0, F[2] * cq + R[2] * sq];
    const d: P = [a[0] - h[0], a[1] - h[1], a[2] - h[2]];
    const l = Math.min(Math.hypot(d[0], d[1], d[2]), thigh + shank - 1e-4);
    const du = unit(d);
    const c = (thigh * thigh + l * l - shank * shank) / (2 * l);
    const e = Math.sqrt(Math.max(0, thigh * thigh - c * c));
    const t = toe[0] * du[0] + toe[1] * du[1] + toe[2] * du[2];
    const bend = unit([toe[0] - du[0] * t, toe[1] - du[1] * t, toe[2] - du[2] * t]);
    put(25 + i, [h[0] + du[0] * c + bend[0] * e, h[1] + du[1] * c + bend[1] * e, h[2] + du[2] * c + bend[2] * e]);
    put(29 + i, [a[0] - toe[0] * 0.035 * H, a[1] - 0.028 * H, a[2] - toe[2] * 0.035 * H]);
    put(31 + i, [a[0] + toe[0] * 0.105 * H, a[1] - 0.03 * H, a[2] + toe[2] * 0.105 * H]);

    const m = i ? s.right : s.left;
    const sh = on(neck, k * 0.111 * H, 0, 0);
    put(11 + i, sh);
    const co = Math.cos(m.out), so = Math.sin(m.out), cf = Math.cos(m.front), sf = Math.sin(m.front);
    const el = on(sh, k * so * 0.172 * H, -co * cf * 0.172 * H, co * sf * 0.172 * H);
    put(13 + i, el);
    const cb = Math.cos(m.bend), sb = Math.sin(m.bend), fore = 0.146 * H;
    const fr = k * so * cb, fu = -co * cf * cb + sf * sb, ff = co * sf * cb + cf * sb;
    const wr = on(el, fr * fore, fu * fore, ff * fore);
    put(15 + i, wr);
    for (let j = 17 + i; j < 23; j += 2) put(j, on(wr, fr * 0.05 * H, fu * 0.05 * H, ff * 0.05 * H));
  }
  /* The face stays with the screen: the head turns back against the body, as far as a neck allows. */
  const back = Math.max(-1.2, Math.min(1.2, s.yaw + s.twist));
  const head = on(neck, 0, 0.115 * H, 0.012 * H);
  const ang = s.yaw + s.twist - back;
  const hf: P = [-Math.sin(ang), -0.12 * Math.sin(s.pitch), -Math.cos(ang)];
  const hr: P = [-Math.cos(ang), 0, Math.sin(ang)];
  const face = (r: number, u: number, f: number): P => {
    const p = mix(hr, r * H, up, u * H, hf, f * H);
    return [head[0] + p[0], head[1] + p[1], head[2] + p[2]];
  };
  put(0, face(0, 0, 0.06));
  for (let k = 0; k < 3; k++) {
    put(1 + k, face(-0.013 - 0.006 * k, 0.018, 0.048));
    put(4 + k, face(0.013 + 0.006 * k, 0.018, 0.048));
  }
  put(7, face(-0.043, 0.008, 0));
  put(8, face(0.043, 0.008, 0));
  put(9, face(-0.013, -0.018, 0.05));
  put(10, face(0.013, -0.018, 0.05));
  return out;
}

/** What a camera sees of the joints, laid out as the tracker delivers it. Points outside the picture are guessed, not seen. */
export function shoot(p: Float64Array, c: Lens, out = new Float32Array(LANDMARKS * LM_STRIDE)): Float32Array {
  const f = 0.5 / Math.tan(c.view / 2);
  const ct = Math.cos(c.tilt), st = Math.sin(c.tilt);
  const cr = Math.cos(c.roll ?? 0), sr = Math.sin(c.roll ?? 0);
  /* Room to camera axes: x right, y down, z away. */
  const view = (x: number, y: number, z: number, o: P): P => {
    const v = -(y * ct - z * st), d = z * ct + y * st;
    o[0] = x * cr + v * sr;
    o[1] = v * cr - x * sr;
    o[2] = d;
    return o;
  };
  const q: P = [0, 0, 0];
  const l = view((p[69] + p[72]) / 2, (p[70] + p[73]) / 2 - c.height, (p[71] + p[74]) / 2, [0, 0, 0]);
  for (let i = 0; i < LANDMARKS; i++) {
    view(p[i * 3], p[i * 3 + 1] - c.height, p[i * 3 + 2], q);
    const d = Math.max(0.05, q[2]);
    const u = 0.5 + (f * q[0]) / d / c.aspect, v = 0.5 + (f * q[1]) / d;
    const o = i * LM_STRIDE;
    out[o] = u;
    out[o + 1] = v;
    out[o + 2] = u > 0 && u < 1 && v > 0 && v < 1 ? 0.97 : 0.08;
    out[o + 3] = q[0] - l[0];
    out[o + 4] = q[1] - l[1];
    out[o + 5] = q[2] - l[2];
  }
  return out;
}
