/**
 * People on a chair or in a cabin. Sitting down and standing up are one movement driven by `sit`: the trunk goes forward, the
 * hips go down behind the feet, the skis stay flat on the snow until the chair lifts them. On the way the legs swing with the
 * weight of the skis, the hands pull the bar down and the skis go onto the footrest.
 */
import type { LiftStance, SkierState } from '../core/types';
import { ANKLE_Y, ANKLE_Z, L_SHANK, L_THIGH, POLE_LEN, SOLE_H } from './dims';
import { Lag, Spring, at, clamp, copy, copyMat, cross, dot, lerp, mat, mix, mixMat, norm, perp, scale, set, smooth, sub, vec, type Vec } from './math3';
import { carryPole } from './posture';
import type { PoseSolver } from './solver';

const DEG = Math.PI / 180, TAU = Math.PI * 2;
/** The seat over the running surface of skis that stand on the snow, m. */
const SEAT = 0.48;
/** Safety bar seen from the seat: pivot (up, back), hand rail against it, opening angle, and the hand beside the middle, m. */
const PIVOT = [0.5, 0.3] as const, RAIL = [-0.25, -0.7] as const, OPEN = 1.75, BESIDE = 0.15;
/** The spring of a hand follows a moving target this much later, s. */
const LATE = (2 * 0.92) / 11;
/** Footrest under the middle of the boot: behind the origin of the seat, m. */
const REST = -0.4;
/** Way of two steps in ski boots, m. */
const STRIDE = 1.3;
/** Stepping from the platform into a cabin: how long it takes, s, and the way, m. */
const ENTER = 1.6, DEEP = 1.2;

const t1 = vec(), t2 = vec(), t3 = vec(), t4 = vec(), flat = mat();

export class Riding {
  private was = 1;
  private rising = false;
  /** Skis on the snow, on the footrest, hand on the bar, weight on one leg: 0..1 or -1..1. */
  private readonly snow = new Lag();
  private readonly rest = new Lag();
  private readonly dodge = new Lag();
  private readonly weight = new Lag();
  private readonly look = [new Lag(), new Lag()];
  private readonly hands = [new Spring(3, 11, 0.92), new Spring(3, 11, 0.92)];
  private readonly wrist = vec();
  private readonly main: number;
  /** What the free hand does on the way: 0 in the lap, 1 on the bar, 2 both on the bar. */
  private readonly habit: number;
  /**
   * Habits of this person, each 0..1: leaning back, knees apart, hand with the poles ahead, free hand along the thigh. The
   * factors were searched so that the first 24 people of the crowd differ by a quarter in at least one of them.
   */
  private readonly own: readonly number[];
  private phase = 0;
  /** The rail of the bar is in this hand. */
  private readonly grips = [false, false];
  /** Height and place of the rail in the last picture. */
  private railUp = 0;
  private railOut = 0;
  /** The hand moves along with the rail, 0..1. */
  private readonly along = [new Lag(), new Lag()];
  /** Hand that holds the skis in a cabin. */
  private tall = 1;
  /** Seconds since the step into the cabin, and whether he is in. */
  private since = ENTER;
  private in = true;
  private readonly pace = new Lag();
  private readonly close = new Lag();

  constructor(private readonly s: PoseSolver, private readonly seed: number) {
    this.main = (seed * 7) % 1 > 0.35 ? 1 : 0;
    this.habit = Math.floor(((seed * 13.7) % 1) * 3);
    this.own = [201.5, 248.3, 187.2, 113.7].map((n) => (seed * n) % 1);
    this.reset();
  }

  /** `carrying`: comes with the skis on the right shoulder. */
  reset(carrying = false): void {
    this.tall = carrying || (this.seed * 11.3) % 1 > 0.4 ? 1 : 0;
    this.was = 1;
    this.rising = false;
    this.since = ENTER;
    this.in = true;
    for (const l of [this.pace, this.close, ...this.along, this.snow, this.rest, this.dodge, this.weight, ...this.look, ...this.hands]) l.reset();
  }

  /** `m` is the frame of the seat or of the cabin floor. */
  update(state: SkierState, m: ArrayLike<number>, chair: boolean, dt: number): void {
    const s = this.s, o = s.origin, { N: U, RT: X, F } = s;
    norm(X, set(X, m[0], m[1], m[2]));
    norm(U, set(U, m[4], m[5], m[6]));
    norm(F, set(F, -m[8], -m[9], -m[10]));
    copy(s.qF, F);
    copy(s.qR, X);
    copy(s.qU, U);
    set(s.mid, m[12] - o[0], m[13] - o[1], m[14] - o[2]);
    if (chair) this.chair(state.lift ?? null, dt);
    else this.cabin(state, dt);
    s.finish();
    s.metrics.comError = 0;
    s.metrics.torsoPitch = s.theta / DEG;
  }

  /** A point from the seat: right, up and ahead, m. */
  private from(out: Vec, x: number, y: number, z: number): Vec {
    const { mid, N, RT, F } = this.s;
    for (let k = 0; k < 3; k++) out[k] = mid[k] + RT[k] * x + N[k] * y + F[k] * z;
    return out;
  }

  /* ---------------------------------------------------------------- chair */

  private chair(l: LiftStance | null, dt: number): void {
    const s = this.s, { N: U, RT: X, F } = s, sit = l ? clamp(l.sit, 0, 1) : 1, bar = l ? clamp(l.bar, 0, 1) : 0, time = s.time;
    if (Math.abs(sit - this.was) > 1e-5) this.rising = sit < this.was;
    this.was = sit;
    const breath = Math.sin(s.breath()), way = Math.sin(Math.PI * sit);

    /* skis on the snow as long as the seat is low */
    this.from(t1, 0, -SEAT, 0);
    const low = s.ground ? 1 - smooth(0.03, 0.3, s.above(t1)) : sit < 1 ? 1 : 0;
    const snow = s.ground ? this.snow.step(low, dt, 0.05) : this.snow.step(low, dt, 0.2);
    const closed = this.rest.step(bar > 0.985 && sit >= 1 ? 1 : 0, dt, 0.28);
    /* the feet make room for the footrest that comes down from the front */
    const dodge = this.dodge.step(smooth(0.12, 0.4, bar) * (1 - smooth(0.88, 0.97, bar)), dt, 0.14);

    s.theta = (lerp(9, -11 + 11 * this.own[0] + 9 * closed * (this.habit === 2 ? 1 : 0.2), sit) + (this.rising ? 40 : 27) * way + 0.4 * breath) * DEG;
    s.rho = 1.5 * DEG * Math.sin(time * 0.31 + this.seed * 9) * sit;
    s.psi = (2.5 * Math.sin(time * 0.4 + this.seed * 7) * sit - (this.main ? 1 : -1) * 7 * way) * DEG;
    s.hipRoll = s.hipYaw = 0;
    const down = smooth(0, 1, sit) * 0.3 + sit * 0.7;
    this.from(s.pelvis, 0, lerp(0.455, 0.115, down), -lerp(0, 0.1, sit) - (this.rising ? 0 : 0.07) * way);
    s.spineChain(0, set(t1, 0, 0, 0));
    /* the pelvis rolls back into the seat */
    s.trunk(s.BP, 0, 0, lerp(0.7 * s.theta - 0.02, -0.1, sit * sit));

    const hang = smooth(0.08, 1, sit);
    for (let i = 0; i < 2; i++) {
      const g = s.legs[i], e = i ? 1 : -1;
      s.hipOf(i);
      const beat = 0.055 * Math.sin(time * 1.25 + this.seed * 6 + i * 2.2) + 0.035 * Math.sin(time * 0.83 + i * 1.3 + this.seed * 4);
      const sw = 0.03 + beat * (1 - closed) - 0.34 * dodge, open = 0.06 + 0.13 * this.own[1] + 0.03 * ((this.seed * 3.1 + i * 0.5) % 1);
      for (let k = 0; k < 3; k++) {
        t1[k] = F[k] * 0.985 + U[k] * (-0.06 - 0.02 * i) + X[k] * e * open;
        t2[k] = -U[k] * Math.cos(sw) + F[k] * Math.sin(sw) + X[k] * e * 0.03;
      }
      norm(t1, t1);
      norm(t2, t2);
      for (let k = 0; k < 3; k++) t3[k] = g.hip[k] + t1[k] * L_THIGH + t2[k] * L_SHANK;
      /* on the footrest the boot stands on the rail */
      this.from(t4, e * 0.135, -SEAT + SOLE_H + ANKLE_Y + 0.012, -REST - ANKLE_Z);
      mix(t3, t3, t4, closed);
      /* standing in front of the seat */
      this.from(t4, e * 0.115, -SEAT + SOLE_H + ANKLE_Y, 0.03 * e - ANKLE_Z);
      mix(g.ankle, t4, t3, hang);
      s.bootFromShank(i, t2, -0.35 + 0.5 * beat - 0.5 * dodge, e * 0.05);
      /* flat on the snow or on the rail */
      const y = e * 0.05, c = Math.cos(y), n = Math.sin(y);
      for (let k = 0; k < 3; k++) {
        flat[k] = X[k] * c - F[k] * n;
        flat[3 + k] = U[k];
        flat[6 + k] = -F[k] * c - X[k] * n;
      }
      const lies = Math.max(1 - hang, snow, closed * 0.85);
      if (lies > 0) mixMat(g.footB, g.footB, flat, lies);
      s.skis[i].flex *= 1 - lies;
      if (snow > 0) this.land(i, snow);
      this.shoe(i);
    }
    s.limitLegs();
    s.leg(0);
    s.leg(1);
    s.shoulders(0.004 * breath);
    this.head(l ? l.look : 0, dt, -0.05 - 0.35 * way);

    /* hands: the poles stand between the knees in one hand, the other one is on the seat, on the bar or in the lap */
    const moves = bar > 0.015 && bar < 0.985, pulls = (this.seed * 9.1) % 1 > 0.4;
    /* the rail comes from behind over the head: the hand takes it where the arm reaches it */
    const q = (1 - bar) * OPEN, c = Math.cos(q), n = Math.sin(q), up = PIVOT[0] + RAIL[0] * c - RAIL[1] * n + 0.035, ahead = -(PIVOT[1] + RAIL[0] * n + RAIL[1] * c) - 0.075;
    const lead = moves && dt > 0 && dt < 0.1 ? LATE / dt : 0, leadUp = (up - this.railUp) * lead, leadOut = (ahead - this.railOut) * lead;
    this.railUp = up;
    this.railOut = ahead;
    for (let i = 0; i < 2; i++) {
      const a = s.arms[i], e = i ? 1 : -1, main = i === this.main;
      const holds = !main && ((moves && pulls) || (bar >= 0.985 && this.habit > 0)) || (main && this.habit === 2 && bar >= 0.985);
      let turn = 34;
      this.from(t4, e * BESIDE, up, ahead);
      sub(t2, t4, a.shoulder);
      this.grips[i] = holds && dot(t2, F) > 0.2 && dot(t2, t2) < (this.grips[i] ? 0.32 : 0.27);
      if (!main && sit > 0.02 && (sit < 1 || this.rising)) {
        this.from(t1, e * 0.25, 0.13, 0.12);
        turn = 24;
      } else if (main) this.from(t1, e * 0.075, lerp(0.52, 0.29 + 0.05 * this.own[2], sit) + 0.003 * breath, lerp(0.28, 0.13 + 0.13 * this.own[2], sit) + 0.12 * way);
      else {
        for (let k = 0; k < 3; k++) t1[k] = lerp(s.legs[i].hip[k], s.legs[i].knee[k], 0.45 + 0.33 * this.own[3]) + U[k] * 0.125 - X[k] * e * 0.035;
        if (sit <= 0.02) this.from(t1, e * 0.3, 0.4, -0.02);
      }
      const along = this.along[i].step(this.grips[i] ? 1 : 0, dt, 0.08);
      if (along > 0.002) {
        this.from(t3, e * BESIDE, up + leadUp, ahead + leadOut);
        mix(t1, t1, t3, along);
        turn = lerp(turn, 30, along);
      }
      sub(t1, t1, s.mid);
      add3(a.wrist, s.mid, this.hands[i].step(t1, dt));
      s.near(i, a.wrist, 0.5);
      s.elbow(i, turn);
      if (main) for (let k = 0; k < 3; k++) a.pole[k] = -U[k] * 0.9 + F[k] * lerp(0.12, 0.42, sit) - X[k] * e * 0.05 * sit;
      else for (let k = 0; k < 3; k++) a.pole[k] = -X[k] * e * 0.9 - U[k] * 0.3 + F[k] * 0.1;
      norm(a.pole, a.pole);
      s.orientHand(i);
      /* near the snow the hand tips the poles forward */
      if (main && snow > 0 && s.ground) s.poleUp(i, 0.04);
    }
    carryPole(s, 1 - this.main, 1);
  }

  /** Lowers or lifts boot i onto the snow under it. */
  private land(i: number, w: number): void {
    const s = this.s, g = s.legs[i], m = g.footB;
    at(t1, g.ankle, m, 0, -ANKLE_Y - SOLE_H, -ANKLE_Z);
    let gap: number;
    if (s.ground) gap = s.above(t1);
    else {
      sub(t2, t1, s.mid);
      gap = t2[0] * s.N[0] + t2[1] * s.N[1] + t2[2] * s.N[2] + SEAT;
    }
    g.ankle[1] -= gap * (gap < 0 ? 1 : w);
  }

  /** Boot and ski from the ankle and the frame of the boot. */
  private shoe(i: number): void {
    const s = this.s, g = s.legs[i], k = s.skis[i];
    at(g.foot, g.ankle, g.footB, 0, -ANKLE_Y, -ANKLE_Z);
    copyMat(k.B, g.footB);
    at(k.pos, g.foot, g.footB, 0, -SOLE_H, 0);
  }

  /* ---------------------------------------------------------------- cabin */

  /** Standing on a floor with the skis upright in one hand; walks up in the line. */
  private cabin(state: SkierState, dt: number): void {
    const s = this.s, { N: U, RT: X, F } = s, l = state.lift, time = s.time, breath = Math.sin(s.breath());
    const rides = !!l && l.phase === 'ride';
    if (rides && !this.in) this.since = 0;
    this.in = rides;
    const u = this.since / ENTER;
    this.since = Math.min(ENTER, this.since + dt);
    const v = rides ? (6 * u * (1 - u) * DEEP) / ENTER : l ? state.speed : state.gait.kind === 'walk' ? state.gait.speed : 0;
    const go = this.pace.step(smooth(0.05, 0.5, v), dt, 0.1), close = this.close.step(rides ? 1 : 0, dt, 0.3);
    this.phase = state.gait.kind === 'walk' ? state.gait.phase : (this.phase + (v * dt) / STRIDE) % 1;
    const p = this.phase, sin = Math.sin(TAU * p) * go;
    /* on one leg, then on the other one */
    const side = Math.sin(time * 0.24 + this.own[1] * TAU) + 0.5 * Math.sin(time * 0.41 + this.own[2] * TAU) > 0 ? 1 : -1;
    const c = this.weight.step(side * (1 - go), dt, 0.45);
    s.theta = (2 + 5 * this.own[0] + 5 * go + 0.35 * breath) * DEG;
    s.rho = -1.6 * c * DEG + 2 * sin * DEG;
    s.psi = (4 * c + 14 * (this.own[2] - 0.5) + 3 * Math.sin(time * 0.27 + this.seed * 7)) * DEG;
    s.hipRoll = (-4.5 * c - 2 * sin) * DEG;
    s.hipYaw = 0;
    this.from(s.pelvis, 0.045 * c + 0.012 * sin, 0.985 - 0.012 * go, -0.03);
    s.spineChain(0, set(t1, 0, 0, 0));
    for (let i = 0; i < 2; i++) {
      const g = s.legs[i], e = i ? 1 : -1, f = (p + (i ? 0.5 : 0)) % 1, q = (f - 0.5) * 2;
      const x = (f < 0.5 ? 1 - 4 * f : -1 + 2 * q * q * (3 - 2 * q)) * STRIDE * 0.25 * go, y = f < 0.5 ? 0 : 0.055 * Math.sin(Math.PI * q) * go;
      /* the free foot stands a little ahead and turned out */
      const free = Math.max(0, -e * c), a = e * (0.14 + 0.18 * free), ca = Math.cos(a), sa = Math.sin(a), m = g.footB;
      this.from(g.foot, e * (0.12 + 0.025 * free), y, 0.02 + 0.07 * free + x);
      for (let k = 0; k < 3; k++) {
        m[k] = X[k] * ca - F[k] * sa;
        m[3 + k] = U[k];
        m[6 + k] = -F[k] * ca - X[k] * sa;
      }
      at(g.ankle, g.foot, m, 0, ANKLE_Y, ANKLE_Z);
    }
    s.limitLegs();
    s.spineChain(0, set(t1, 0, 0, 0));
    s.leg(0);
    s.leg(1);
    s.shoulders(0.004 * breath);
    this.head(l ? l.look : 0, dt, -0.04);
    const r = this.tall, z = this.own[3];
    for (let i = 0; i < 2; i++) {
      const a = s.arms[i], e = i ? 1 : -1, poles = this.habit < 2;
      let turn = 30, hangs = false;
      set(a.pole, -U[0], -U[1], -U[2]);
      if (i === r) this.from(t1, e * (0.25 + 0.05 * this.own[1]), 1.04 + 0.16 * z + 0.03 * go, 0.15 + 0.09 * this.own[2]);
      else if (poles) {
        /* the poles stand beside the foot */
        this.from(t1, e * lerp(0.3 + 0.03 * z, 0.22, close), lerp(1, 1.03, close) + 0.04 * z, 0.16 + 0.08 * this.own[1] + 0.04 * sin);
        turn = 34;
      } else if (this.seed % 0.2 > 0.1) {
        /* on the hip */
        for (let k = 0; k < 3; k++) t1[k] = s.pelvis[k] + X[k] * e * 0.21 + U[k] * 0.11 + F[k] * 0.05;
        turn = 74;
      } else {
        for (let k = 0; k < 3; k++) t1[k] = a.shoulder[k] + F[k] * (0.1 + 0.1 * sin * e) + X[k] * e * 0.07 - U[k] * 0.47;
        turn = 26;
        hangs = true;
      }
      sub(t1, t1, s.mid);
      add3(a.wrist, s.mid, this.hands[i].step(t1, dt));
      s.elbow(i, turn);
      if (i !== r && poles) {
        const h = clamp((dot(a.grip, U) - dot(s.mid, U)) / POLE_LEN, 0.6, 0.997);
        /* among people in a cabin they stand in front of the own feet */
        const ahead = lerp(0.9, 0.45, close), out = lerp(0.3, -0.85, close);
        for (let k = 0; k < 3; k++) a.pole[k] = -U[k] * h + (F[k] * ahead + X[k] * e * out) * Math.sqrt(1 - h * h);
      } else if (i !== r) for (let k = 0; k < 3; k++) a.pole[k] = hangs ? F[k] * 0.8 - U[k] * 0.6 : F[k] * 0.35 - U[k] * 0.8 - X[k] * e * 0.4;
      norm(a.pole, a.pole);
      s.orientHand(i);
    }
    this.gripSkis(r, 0.05 * go);
    /* both poles in one hand, with some people in the one that holds the skis */
    carryPole(s, this.habit < 2 ? r : 1 - r, 1);
  }

  /** Skis upright beside hand r, bases together, tails on the floor or `lift` above it. */
  private gripSkis(r: number, lift: number): void {
    const s = this.s, { N: U, RT: X, F } = s, a = s.arms[r], out = r ? 1 : -1;
    const up = dot(a.grip, U) - dot(s.mid, U);
    for (let i = 0; i < 2; i++) {
      const k = s.skis[i], e = i ? 1 : -1, m = k.B;
      for (let n = 0; n < 3; n++) {
        t1[n] = U[n] * 0.995 + F[n] * 0.08;
        t2[n] = X[n] * e;
      }
      norm(t1, t1);
      perp(t2, t2, t1);
      scale(t1, t1, -1);
      cross(t3, t2, t1);
      for (let n = 0; n < 3; n++) {
        m[n] = t3[n];
        m[3 + n] = t2[n];
        m[6 + n] = t1[n];
        k.pos[n] = a.grip[n] + U[n] * (k.half * 0.96 - up + lift) + X[n] * (0.022 * out + e * 0.006) + F[n] * 0.03;
      }
      k.flex = 0;
    }
  }

  /* ---------------------------------------------------------------- head */

  /** Looks around slowly, or back for the chair. */
  private head(back: number, dt: number, pitch: number): void {
    const s = this.s, { N: U, RT: X, F } = s, t = s.time;
    const yaw = back ? back * 1.3 : 0.5 * Math.sin(t * 0.23 + this.seed * 11) * smooth(-0.2, 0.5, Math.sin(t * 0.11 + this.seed * 4)) + 0.12 * Math.sin(t * 0.61 + this.seed * 3);
    const y = this.look[0].step(yaw, dt, 0.28), p = this.look[1].step(pitch + 0.08 * Math.sin(t * 0.33 + this.seed * 8), dt, 0.3), c = Math.cos(y), n = Math.sin(y);
    for (let k = 0; k < 3; k++) {
      t1[k] = F[k] * c + X[k] * n + U[k] * p;
      t2[k] = U[k] * 0.8;
    }
    t2[1] += 0.2;
    norm(t1, t1);
    s.headFrom(t1, t2);
  }
}

const add3 = (o: Vec, a: Vec, b: ArrayLike<number>): Vec => set(o, a[0] + b[0], a[1] + b[1], a[2] + b[2]);
