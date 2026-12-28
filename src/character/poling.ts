/**
 * Arms and trunk of double poling. While the poles press, the tip stays in the snow and the hand sits on the end of the pole:
 * the elbow angle is the free variable, and the hand follows from shoulder, elbow angle and tip. Between two pushes the arm
 * is a pendulum with an elbow: swing angle, elbow angle and pole angle run along keys. What is left of the difference
 * between the two at a change dies out as a critically damped movement, so hands never jump.
 */
import { POLE_RELEASE, type SkierState } from '../core/types';
import { L_FORE, L_UPPER, POLE_LEN } from './dims';
import { Fade, Lag, add, clamp, copy, curve, dot, len, lerp, mad, mix, norm, smooth, sub, vec, type Vec } from './math3';
import type { PoseSolver } from './solver';
import { holdPole } from './support';

const DEG = Math.PI / 180;

/* Over the whole cycle: trunk pitch, shoulder blade forward (rad) and up (m). */
const PHASE = [0, 0.1, 0.22, 0.33, 0.42, 0.52, 0.66, 0.8, 0.92, 1];
const PITCH = [31, 42, 54, 62, 66, 64, 50, 32, 25, 31];
const BLADE = [0.34, 0.33, 0.26, 0.12, -0.02, -0.06, 0.1, 0.29, 0.37, 0.34];
const SHRUG = [0.012, 0.014, 0.01, 0.0, -0.006, -0.004, 0.0, 0.012, 0.022, 0.012];
/** Degrees added to the pitch when the skier pushes off from standing. */
const HEAVE = [-3, 0, 3, 3, 1, 0, 0, -4, -6, -3];

/* Contact, 0 = plant, 1 = release: elbow angle of a long push and of one that hardly moves the body. */
const X = [0, 0.16, 0.34, 0.55, 0.78, 1];
const ELBOW = [103, 91, 84, 99, 136, 165];
const ELBOW_SLOW = [103, 90, 80, 82, 95, 112];

/* Swing, 0 = release, 1 = plant: arm angle from straight down (forward positive), elbow, pole from the vertical (tip behind positive). */
const Y = [0, 0.13, 0.3, 0.46, 0.6, 0.74, 0.86, 1];
const ARM = [-36, -56, -40, -6, 30, 63, 80, 60];
const BEND = [165, 168, 153, 136, 123, 112, 106, 103];
const POLE = [60, 63, 64, 59, 50, 30, 9, 12];
/** Outwards, past the thigh on the way forward. */
const WIDE = [6, 11, 13, 11, 5, 0, 0, 0];
/** Pole against the snow at the plant. */
const ANGLE = 78 * DEG;

/** The trunk answers this much later than asked, s. */
const LEAD = 0.07;

/** Distance from shoulder to wrist for an elbow angle in degrees, and back. */
const chord = (e: number): number => Math.sqrt(L_UPPER * L_UPPER + L_FORE * L_FORE - 2 * L_UPPER * L_FORE * Math.cos(e * DEG));
/** Straightest arm on the pole. */
const STRAIGHT = chord(171);
const angleOf = (d: number): number => Math.acos(clamp((L_UPPER * L_UPPER + L_FORE * L_FORE - d * d) / (2 * L_UPPER * L_FORE), -1, 1)) / DEG;

const t1 = vec(), t2 = vec(), t3 = vec(), t4 = vec(), t5 = vec(), t6 = vec();

/** Arm in the sagittal plane: swing angle, elbow, pole angle, sideways angle, all in degrees. */
const CHANNELS = 4;

export class Poling {
  /** Share of this movement in the pose, 0..1. */
  w = 0;
  /** The tips stand in the snow. */
  readonly planted = [false, false];
  readonly tip = [vec(), vec()];
  phase = 0.8;
  private ramp = 0;
  private rate = 1;
  /** 1 = the body travels far over the tips, 0 = it hardly moves. */
  private long = 1;
  private heave = 0;
  /** Seconds since the plant at the moment of the first drawn frame after it. */
  private since = 0;
  private strike = false;
  private count = 0;
  private readonly vary = [new Lag(), new Lag(), new Lag(), new Lag()];
  private readonly now = [new Float64Array(CHANNELS), new Float64Array(CHANNELS)];
  private readonly vel = [new Float64Array(CHANNELS), new Float64Array(CHANNELS)];
  private readonly fade = [0, 1].map(() => Array.from({ length: CHANNELS }, () => new Fade(15)));
  private readonly bend = [new Fade(18), new Fade(18)];

  constructor(private readonly s: PoseSolver, private readonly seed: number) {}

  reset(): void {
    this.w = this.ramp = 0;
    this.phase = 0.8;
    this.planted[0] = this.planted[1] = false;
    for (const f of this.fade) for (const c of f) c.clear();
    for (const b of this.bend) b.clear();
  }

  private random(k: number): number {
    const v = Math.sin((this.count + 1.7) * k + this.seed * 91.7) * 43758.5453;
    return (v - Math.floor(v)) * 2 - 1;
  }

  /** Follows the phase of the physics; to be called before the trunk is placed. */
  advance(state: SkierState, dt: number): void {
    const on = state.stroke >= 0;
    if (on && this.ramp <= 0) this.phase = state.stroke;
    this.ramp = clamp(this.ramp + (on ? dt / 0.28 : -dt / 0.45), 0, 1);
    this.w = smooth(0, 1, this.ramp);
    if (this.w <= 0) return;
    const was = this.phase;
    if (on) this.phase = state.stroke;
    else this.phase = Math.min(0.8, Math.max(was, POLE_RELEASE) + dt * 0.9);
    this.strike = on && was >= POLE_RELEASE && this.phase < POLE_RELEASE;
    if (this.strike) {
      this.since = (dt * this.phase) / Math.max(1e-4, this.phase + 1 - was);
      this.long = smooth(1, 2, state.speed);
      this.heave = 1 - smooth(0.4, 1.4, state.speed);
      this.count++;
    } else if (this.phase > was && dt > 1e-4) this.rate = (this.phase - was) / dt;
    if (this.phase >= POLE_RELEASE || !on) this.planted[0] = this.planted[1] = false;
    for (let k = 0; k < 4; k++) this.vary[k].step(this.random(12.9898 + k * 21.7), dt, 0.16);
  }

  /** Pitch of the trunk, degrees. */
  pitch(): number {
    const p = Math.min(this.phase + LEAD * this.rate, this.phase + 0.2) % 1;
    return curve(PHASE, PITCH, p, true) + this.heave * curve(PHASE, HEAVE, p, true) + 2.5 * this.vary[0].x;
  }

  /** Puts the arm of side i where the push wants it, blended over the resting carriage that it already has. */
  arm(i: number, dt: number): void {
    const s = this.s, a = s.arms[i], g = i ? 1 : -1, w = this.w, p = this.phase;
    copy(t5, a.wrist);
    copy(t6, a.pole);
    s.blade(i, lerp(s.reach, curve(PHASE, BLADE, p, true), w), w * curve(PHASE, SHRUG, p, true));
    if (this.strike && w > 0.9) this.stick(i);
    if (this.planted[i]) {
      const x = p / POLE_RELEASE, e = lerp(curve(X, ELBOW_SLOW, x), curve(X, ELBOW, x), this.long) + this.bend[i].step(dt);
      if (this.sit(i, this.tip[i], chord(e), 13 + 5 * x)) {
        this.apart[i] = dot(a.pole, s.RT) * g;
        this.watch(i, dt);
        return;
      }
      this.planted[i] = false;
    }
    const y = clamp((p - POLE_RELEASE) / (1 - POLE_RELEASE), 0, 1), n = this.now[i], v = this.vel[i];
    const side = curve(Y, WIDE, y) + 3 * this.vary[3].x;
    if (this.wasIn[i]) {
      /* start of the swing: keep going from where the push ended */
      const q = Math.min(1, y + 0.02), h = 0.02 / Math.max(0.2, this.rate / (1 - POLE_RELEASE));
      const start = (c: number, keys: readonly number[], extra = 0) => {
        const k0 = curve(Y, keys, y) + extra, k1 = curve(Y, keys, q) + extra;
        const by = v[c] - (k1 - k0) / h;
        this.fade[i][c].start(n[c] + v[c] * dt - k0 - by * dt, by);
      };
      start(0, ARM);
      start(1, BEND);
      start(2, POLE);
      this.fade[i][3].start(n[3] - side, 0);
      this.aside[i].reset();
      this.aside[i].step(0, 0, 1);
      this.wasIn[i] = false;
    }
    const f = this.fade[i];
    let th = curve(Y, ARM, y) + 5 * this.vary[1].x * smooth(0.4, 0.8, y) + f[0].step(dt);
    const e = clamp(curve(Y, BEND, y) + 4 * this.vary[2].x * (1 - smooth(0.8, 1, y)) + f[1].step(dt), 50, 172);
    let lean = curve(Y, POLE, y) + f[2].step(dt), la = side + f[3].step(dt);
    const d = chord(e), near = smooth(0.7, 0.97, y);
    if (near > 0) {
      /* the tip swings down to the place of the next plant */
      this.goal(i, t3);
      const u = 1 - y, late = Math.exp(-u / 0.06), high = 0.3 * (1 - Math.exp(-25 * u * u)) + 0.3 * u;
      /* it goes in without speed over the snow, so against the body it already moves backwards */
      const ahead = (len(s.vel) * (1 - p) * late) / this.rate - 0.9 * u * (1 - late);
      for (let k = 0; k < 3; k++) t3[k] += s.N[k] * high + s.F[k] * ahead;
      this.sit(i, t3, d, 18);
      const q = this.read(i);
      th = lerp(th, q[0], near);
      lean = lerp(lean, q[2], near);
      la = lerp(la, q[3], near);
      copy(this.dir, a.pole);
    }
    th *= DEG;
    la *= DEG;
    lean *= DEG;
    const ct = Math.cos(th) * Math.cos(la), st = Math.sin(th) * Math.cos(la), sl = Math.sin(la) * g;
    for (let k = 0; k < 3; k++) t1[k] = a.shoulder[k] + d * (s.qF[k] * st - s.qU[k] * ct + s.qR[k] * sl);
    /* the thigh pushes the hand aside; the elbow keeps its angle */
    copy(t4, t1);
    for (let r = 0; r < 3; r++) {
      const x = dot(t4, s.RT);
      s.clear(i, t4);
      const now = r < 2 ? dot(t4, s.RT) - x : 0;
      this.push += now;
      sub(t2, t4, a.shoulder);
      norm(t2, t2);
      mad(t4, a.shoulder, t2, d);
    }
    mad(t1, t1, s.RT, this.aside[i].step(this.push, dt, 0.07));
    this.push = 0;
    sub(t2, t1, a.shoulder);
    norm(t2, t2);
    mad(t1, a.shoulder, t2, d);
    /* the tip hangs behind the hand and never drags through the snow */
    add(t2, t1, sub(t3, a.grip, a.wrist));
    const up = clamp((s.over(t2) - 0.02 * (1 - near)) / POLE_LEN, 0.1, 1);
    lean = Math.max(lean, Math.acos(up));
    const wide = lerp(this.apart[i], 0.1 + 0.1 * Math.sin(lean), smooth(0, 0.3, y));
    for (let k = 0; k < 3; k++) t2[k] = -s.N[k] * Math.cos(lean) - s.F[k] * Math.sin(lean) + s.RT[k] * g * wide;
    norm(t2, t2);
    if (near > 0) {
      const side = dot(this.dir, s.RT);
      const now = lerp(dot(t2, s.RT), side, near);
      mad(t2, t2, s.RT, now - dot(t2, s.RT));
      norm(t2, t2);
    }
    if (w < 1) {
      mix(t1, t5, t1, w);
      mix(t2, t6, t2, w);
      norm(t2, t2);
    }
    copy(a.wrist, t1);
    s.elbow(i, lerp(s.swivel, 17, w));
    copy(a.pole, t2);
    s.orientHand(i);
    if (near < 0.5) s.poleBody(i, smooth(0, 0.25, y));
    s.poleUp(i, w < 1 ? 0.005 : 0);
    this.watch(i, dt);
  }
  private push = 0;
  private readonly aside = [new Lag(), new Lag()];
  private readonly wasIn = [false, false];
  /** Sideways part of the pole when it left the snow. */
  private readonly apart = [0.1, 0.1];
  private readonly dir = vec();

  /** The tip goes in: its place stays the same in the world until the release. */
  private stick(i: number): void {
    const s = this.s, o = s.origin, t = this.tip[i];
    this.goal(i, t1);
    /* the body has already moved on since the moment of the plant */
    for (let k = 0; k < 3; k++) t[k] = t1[k] + o[k] - s.vel[k] * this.since;
    if (s.ground) t[1] = s.ground(t[0], t[2]);
    mad(t, t, s.N, -0.015);
    this.planted[i] = this.wasIn[i] = true;
    this.bend[i].start(this.now[i][1] - ELBOW[0], 0);
  }

  /** Place of the plant relative to the centre of mass: beside the toe piece, where the arm meets the pole at its angle. */
  private goal(i: number, o: Vec): void {
    const s = this.s, a = s.arms[i], g = i ? 1 : -1, d = chord(ELBOW[0]);
    sub(t2, a.grip, a.wrist);
    const angle = ANGLE - 4 * DEG * this.heave, high = s.over(a.shoulder);
    const dn = high - POLE_LEN * Math.sin(angle) + dot(t2, s.N);
    const f = Math.sqrt(Math.max(0.03, d * d - dn * dn)) + dot(t2, s.F) - POLE_LEN * Math.cos(angle);
    const ahead = dot(a.shoulder, s.F) + f;
    /* outside of the own ski, wherever it points */
    const k = s.skis[i], m = k.B, fw = -(m[6] * s.F[0] + m[7] * s.F[1] + m[8] * s.F[2]), rt = -(m[6] * s.RT[0] + m[7] * s.RT[1] + m[8] * s.RT[2]);
    const ski = (dot(k.pos, s.RT) + ((ahead - dot(k.pos, s.F)) * rt) / Math.max(0.5, fw)) * g;
    const out = Math.max(dot(a.shoulder, s.RT) * g + 0.07, ski + 0.1) + 0.01 * this.vary[3].x;
    for (let c = 0; c < 3; c++) o[c] = a.shoulder[c] - s.N[c] * high + s.F[c] * f + s.RT[c] * (out * g - dot(a.shoulder, s.RT));
  }

  /** Hand on the pole that stands at `tip` (world, or relative to the body for the coming plant). False when the arm is too short. */
  private sit(i: number, tip: Vec, d: number, swivel: number): boolean {
    const s = this.s, g = i ? 1 : -1, T = this.rel, on = this.on;
    if (this.planted[i]) sub(T, tip, s.origin);
    else copy(T, tip);
    for (let k = 0; k < 3; k++) on[k] = s.qF[k] - s.qU[k] * 0.1 + s.qR[k] * g * 0.03;
    return holdPole(s, i, T, d, on, swivel, STRAIGHT);
  }
  private readonly rel = vec();
  private readonly on = vec();

  /** Swing, elbow, pole and sideways angle of the arm as it is now, degrees. */
  private read(i: number): Float64Array {
    const s = this.s, a = s.arms[i], o = this.next;
    sub(t1, a.wrist, a.shoulder);
    const f = dot(t1, s.qF), u = dot(t1, s.qU), r = dot(t1, s.qR) * (i ? 1 : -1), d = len(t1);
    o[0] = Math.atan2(f, -u) / DEG;
    o[1] = angleOf(d);
    o[2] = Math.atan2(-dot(a.pole, s.F), -dot(a.pole, s.N)) / DEG;
    o[3] = Math.asin(clamp(r / (d || 1), -1, 1)) / DEG;
    return o;
  }
  private readonly next = new Float64Array(CHANNELS);

  /** Keeps the angles as drawn and their speed. */
  private watch(i: number, dt: number): void {
    const n = this.now[i], v = this.vel[i], next = this.read(i);
    for (let c = 0; c < CHANNELS; c++) {
      if (dt > 1e-4) v[c] = clamp((next[c] - n[c]) / dt, -900, 900);
      n[c] = next[c];
    }
  }
}
