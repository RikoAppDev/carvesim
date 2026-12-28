/**
 * A skier on foot. Ski boots do not bend at the ankle: the foot strikes with the heel, rolls over the hard sole and leaves
 * the snow with the toe, and hips and knees make up for the ankle. The skis lie on the right shoulder, base to base with the
 * tips ahead, and both poles are a walking stick in the left hand. Taking the skis off and putting them on is a function
 * of `carry`, so that it can stop or run back anywhere.
 */
import type { SkierState } from '../core/types';
import { ANKLE_Y, ANKLE_Z, L_SHANK, L_THIGH, SOLE_H } from './dims';
import { Lag, Spring, add, at, clamp, copy, copyMat, cross, dot, lag, len, lerp, mad, mat, mix, mixMat, norm, perp, scale, set, smooth, sub, vec, type Mat, type Vec } from './math3';
import { carryPole } from './posture';
import type { PoseSolver } from './solver';
import { Support, reachOut, turnPole } from './support';

const DEG = Math.PI / 180, TAU = Math.PI * 2;
/** Longest leg of a walker: the knee keeps 14 degrees. */
const LEG = (L_THIGH + L_SHANK) * 0.992;
/** Ends of the flat part of the sole ahead of and behind its middle, m (z of the boot frame). */
const TOE = -0.125, HEEL = 0.13;
/** Forward lean of the shank that the boot shaft allows, rad. */
const STIFF: readonly [number, number] = [5 * DEG, 21 * DEG];
/** Farthest that a boot rolls over its toe and over its heel, rad. */
const OVER: readonly [number, number] = [-0.5, 0.35];
/** Turn of the skis on the shoulder towards the head, and outwards in the view of who carries them: there the tips stay at the edge. */
const INWARD = 6 * DEG, OUTWARD = -3 * DEG;
/** Middle of the skis behind the shoulder, and the hand ahead of the shoulder, m along the skis: the toe pieces hook behind it. */
const BACK = 0.27, FRONT = 0.36;

const t1 = vec(), t2 = vec(), t3 = vec(), t4 = vec(), along = vec(), side = vec(), hand = vec(), mid = vec(), grip = mat();

export class Walking {
  /** Turn of the head away from the way ahead: to the right and up, rad. */
  readonly gaze = [0, 0];
  readonly support: Support;
  /** Seen by the skier himself. */
  own = false;
  private taking = true;
  private was = -1;
  private climb = 0;
  /** Side on which the skis lie while they are changed, -1 left and 1 right. */
  private lies = 0;
  /** Share of walking in the movement of the body. */
  private readonly go = new Lag();
  private readonly pitch = new Lag();
  private readonly turn = new Lag();
  private readonly look = [new Lag(), new Lag()];
  private readonly air = [new Lag(), new Lag()];
  private readonly moved = new Spring(3, 17, 1);
  /** Skis on the snow relative to the body, and the place of each ski against the pelvis in the last picture. */
  private readonly laid = [vec(), vec()];
  private readonly laidB: [Mat, Mat] = [mat(), mat()];
  private readonly rel = [vec(), vec()];
  private readonly body = vec();
  /** Roll of each boot in this picture, rad. */
  private readonly spun = [0, 0];
  /** What the hands do while the skis change place, how the skier walks, and the slope up and down along the way in degrees. */
  private readonly o = { bow: 0, grab: 1, give: 1, meet: 0, prop: false, go: 0, up: 0, down: 0, tip: 1 };
  /** How far the legs keep the body below its wanted height, m. */
  private low = 0;

  constructor(private readonly s: PoseSolver, private readonly seed: number) {
    this.support = new Support(s);
  }

  reset(): void {
    this.was = -1;
    this.low = this.lies = 0;
    this.support.reset();
    for (const l of [this.go, this.pitch, this.turn, this.moved, ...this.look, ...this.air]) l.reset();
  }

  update(state: SkierState, dt: number): void {
    const s = this.s, { N, F, RT } = s, g = state.gait, c = clamp(state.carry, 0, 1);
    if (this.was < 0) {
      this.taking = c < 0.5 || c === 1;
      for (let i = 0; i < 2; i++) set(this.rel[i], 0, 0.55, 0);
    } else if (c !== this.was) this.taking = c > this.was;
    this.was = c;
    const taking = this.taking, t = taking ? c : 1 - c, change = c < 1;
    const h = state.heading;
    set(N, 0, 1, 0);
    set(F, Math.sin(h), 0, -Math.cos(h));
    set(RT, Math.cos(h), 0, Math.sin(h));
    this.climb += (this.grade(state, F) - this.climb) * (s.started ? lag(dt, 0.14) : 1);
    const angle = Math.atan(this.climb) / DEG, up = Math.max(0, angle), down = Math.max(0, -angle), steep = smooth(17, 28, up);

    const walks = g.kind === 'walk', v = walks ? g.speed : state.speed, p = g.phase;
    const go = this.go.step(change ? 0 : Math.max(smooth(0.05, 0.55, Math.abs(v)), g.side ? 0.5 : 0), dt, 0.13), way = v < 0 ? -1 : 1;
    const sin = Math.sin(TAU * p) * go, cos = Math.cos(TAU * p) * go * way;

    /* what the hands do while the skis change place: 0 or 1 at both ends of every span */
    let lift = 1, pair = 1, bow = 0, grab = 1, give = 1, meet = 0, prop = false;
    if (change && taking) {
      lift = smooth(0.74, 1, t);
      pair = smooth(0.67, 0.76, t);
      bow = smooth(0.53, 0.69, t) * (1 - smooth(0.77, 0.98, t));
      grab = smooth(0.57, 0.7, t);
      give = smooth(0.49, 0.56, t);
      meet = smooth(0.4, 0.5, t) * (1 - smooth(0.56, 0.64, t));
      prop = t < 0.39;
    } else if (change) {
      lift = 1 - smooth(0, 0.22, t);
      pair = 1 - smooth(0.19, 0.28, t);
      bow = smooth(0, 0.16, t) * (1 - smooth(0.25, 0.44, t));
      grab = 1 - smooth(0.24, 0.35, t);
      give = 1 - smooth(0.35, 0.42, t);
      meet = smooth(0.26, 0.36, t) * (1 - smooth(0.41, 0.54, t));
      prop = t > 0.47;
    }

    /* the skis on the snow; without them the skis lie where the boots are */
    for (let i = 0; i < 2; i++) {
      const f = change && state.laid ? state.laid[i] : null, m = this.laidB[i];
      if (f) {
        set(this.laid[i], f.pos.x - s.origin[0], f.pos.y - s.origin[1], f.pos.z - s.origin[2]);
        set(m, f.right.x, f.right.y, f.right.z);
        m[3] = f.up.x; m[4] = f.up.y; m[5] = f.up.z;
        m[6] = -f.fwd.x; m[7] = -f.fwd.y; m[8] = -f.fwd.z;
      } else {
        copy(this.laid[i], s.floor[i]);
        copyMat(m, s.legs[i].footB);
      }
    }
    mix(mid, this.laid[0], this.laid[1], 0.5);
    /* as long as the feet are on the skis the side says nothing: one steps off uphill, and comes back from where one was */
    const off = dot(mid, RT) - (dot(s.floor[0], RT) + dot(s.floor[1], RT)) * 0.5;
    if (!change) this.lies = 0;
    else if (Math.abs(off) > 0.05) this.lies = off < 0 ? -1 : 1;
    else if (!this.lies) this.lies = this.grade(state, RT) < 0 ? 1 : -1;
    const lies = this.lies;
    /* the hand that has opened its binding first has time to bring its pole over */
    if (change && taking && lies < 0) prop = t < 0.35;

    this.feet(state, dt, change, steep, p);
    this.spun[0] = this.spun[1] = 0;

    /* trunk: into the hill, back over the heels on the way down, low over the skis when they are picked up */
    const press = change && taking ? smooth(0, 0.1, t) * (1 - smooth(0.3, 0.42, t)) : change ? smooth(0.42, 0.5, t) * (1 - smooth(0.8, 0.95, t)) : 0;
    const upright = 9 + 4 * go * way + 0.58 * up - 0.42 * down;
    s.theta = this.pitch.step(lerp(upright + 13 * press, 63, bow), dt, 0.07) * DEG;
    s.rho = (2.2 * sin - 2 * lift) * DEG;
    s.psi = this.turn.step(lies * 34 * bow - 24 * meet, dt, 0.07) * DEG + 3 * cos * DEG;
    s.hipYaw = -7 * cos * DEG;
    s.hipRoll = (-3 + 6 * steep) * sin * DEG;

    /* the weight goes over the foot that carries */
    let bear = 0.5;
    if (state.skis[0].lifted) bear = 1;
    else if (state.skis[1].lifted) bear = 0;
    mix(t1, s.legs[0].foot, s.legs[1].foot, bear);
    const share = change ? 0.6 : 0.16, far = Math.hypot(t1[0], t1[2]), most = 0.12 / Math.sqrt(0.0144 + far * far * share * share) * share;
    set(t1, t1[0] * most, 0.05 + 0.03 * lift - 0.012 * go + 0.08 * smooth(3, 25, up) + 0.05 * smooth(3, 25, down) - 0.17 * bow, t1[2] * most);
    if (!change && !go) {
      /* standing about: on one leg, then on the other one */
      const w = 0.03 * Math.sin(s.time * 0.55 + this.seed * 9) * smooth(-0.4, 0.4, Math.sin(s.time * 0.21 + this.seed * 5));
      t1[0] += RT[0] * w;
      t1[2] += RT[2] * w;
    }
    /* back over the heels on the way down */
    for (let k = 0; k < 3; k++) t1[k] -= F[k] * 0.0025 * down;
    copy(this.body, this.moved.step(t1, dt));
    /* a leg at its limit pulls the body down at once and lets it rise again softly */
    this.low *= s.started ? Math.exp(-dt / 0.1) : 0;
    copy(s.shift, this.body);
    s.shift[1] -= this.low;
    for (let n = s.started ? 4 : 14; n > 0; n--) {
      for (let i = 0; i < 2; i++) add(s.skis[i].pos, s.pelvis, this.rel[i]);
      s.place(s.rho);
      for (let i = 0; i < 2; i++) this.roll(i, lift, down);
      this.reach(state);
    }
    this.low = this.body[1] - s.shift[1];
    for (let i = 0; i < 2; i++) add(s.skis[i].pos, s.pelvis, this.rel[i]);
    s.spineChain(s.rho, set(t1, 0, 0, 0));
    s.leg(0);
    s.leg(1);

    /* quiet frame of the arms */
    const cp = Math.cos(s.psi), sp = Math.sin(s.psi);
    copy(s.qU, N);
    for (let k = 0; k < 3; k++) {
      s.qF[k] = F[k] * cp + RT[k] * sp;
      s.qR[k] = RT[k] * cp - F[k] * sp;
    }
    s.shoulders(0);
    s.blade(1, lerp(s.reach, 0.3, Math.max(grab * bow, meet)), 0.018 * lift * pair);
    s.blade(0, lerp(s.reach, 0.32, meet), 0);

    const slow = 1 - go, r = Math.sin(s.time * 0.37 + this.seed * 8), idle = slow * (change ? 0 : 1);
    const back = way < 0 ? -0.75 * go : 0;
    this.gaze[0] = this.look[0].step(idle * 0.6 * r * smooth(0.1, 0.6, Math.abs(r)) + back + lies * 0.3 * bow, dt, 0.16);
    this.gaze[1] = this.look[1].step(-0.09 - 0.012 * down - 0.007 * up - 0.42 * press - 0.3 * bow, dt, 0.14);
    s.headLook(state, dt);

    this.skis(change, lift, pair);
    const o = this.o;
    o.bow = bow; o.grab = grab; o.give = give; o.meet = meet; o.prop = prop; o.go = go; o.up = up; o.down = down;
    o.tip = smooth(0.4, 0.95, lift);
    this.arms(state, dt, change, taking, t, lies);
    s.finish();
    s.metrics.torsoPitch = s.theta / DEG;
  }

  /** Climb per metre along the level direction d. */
  private grade(state: SkierState, d: Vec): number {
    const { origin: o, ground } = this.s, e = 0.35;
    if (ground) return (ground(o[0] + d[0] * e, o[2] + d[2] * e) - ground(o[0] - d[0] * e, o[2] - d[2] * e)) / (2 * e);
    const a = state.skis[0].up, b = state.skis[1].up;
    return -((a.x + b.x) * d[0] + (a.z + b.z) * d[2]) / Math.max(0.4, a.y + b.y);
  }

  /** Boots as the state has them, lifted higher on steep snow, tilted out of and into the bindings. */
  private feet(state: SkierState, dt: number, change: boolean, steep: number, p: number): void {
    const s = this.s, { F } = s, u = (p * 2) % 1;
    for (let i = 0; i < 2; i++) {
      const g = s.legs[i], m = g.footB, k = state.skis[i], up = k.lifted;
      let sole = 0, toes = 0;
      if (change) {
        const d = Math.hypot(s.floor[i][0] - this.laid[i][0], s.floor[i][2] - this.laid[i][2]);
        sole = SOLE_H * (1 - smooth(0.05, 0.2, d));
        /* the heel leaves the binding first, and the toe goes in before it is pressed down */
        toes = -0.42 * smooth(0, 0.1, d) * (1 - smooth(0.12, 0.3, d));
      }
      const air = this.air[i].step(up && !change && u < 0.62 ? 1 : 0, dt, 0.075);
      /* the boot swings back and kicks its toe into the snow */
      const kick = steep * (up ? 0.03 - 0.03 * smooth(0, 0.3, u) - 0.07 * smooth(0.3, 0.6, u) * (1 - smooth(0.66, 0.86, u)) + 0.03 * smooth(0.7, 0.88, u) : 0.03);
      copy(g.foot, s.floor[i]);
      for (let n = 0; n < 3; n++) g.foot[n] += m[3 + n] * sole + F[n] * kick;
      g.foot[1] += air * (0.022 + 0.06 * steep);
      if (toes) this.tilt(i, toes, TOE);
      at(g.ankle, g.foot, m, 0, ANKLE_Y, ANKLE_Z);
    }
    /* people in a queue have no steps of their own: short ones out of the way that they make */
    if (state.gait.kind !== 'none' || change) return;
    const on = smooth(0.04, 0.2, state.speed);
    if (on <= 0) return;
    for (let i = 0; i < 2; i++) {
      const g = s.legs[i], f = (p + (i ? 0.5 : 0)) % 1, q = (f - 0.5) * 2;
      const x = f < 0.5 ? 1 - 4 * f : -1 + 2 * q * q * (3 - 2 * q), y = f < 0.5 ? 0 : 0.05 * Math.sin(Math.PI * q);
      for (let n = 0; n < 3; n++) t1[n] = F[n] * 0.165 * x * on;
      t1[1] += y * on;
      add(g.foot, g.foot, t1);
      add(g.ankle, g.ankle, t1);
    }
  }

  /** Lifts the toe of boot i by `a` rad about a line across its sole. */
  private tilt(i: number, a: number, z: number): void {
    const g = this.s.legs[i], m = g.footB, c = Math.cos(a), q = Math.sin(a);
    at(t4, g.foot, m, 0, 0, z);
    for (let k = 3; k < 6; k++) {
      const y = m[k], w = m[k + 3];
      m[k] = y * c + w * q;
      m[k + 3] = w * c - y * q;
    }
    at(g.foot, t4, m, 0, 0, -z);
    at(g.ankle, g.foot, m, 0, ANKLE_Y, ANKLE_Z);
  }

  /**
   * The shaft holds the shank: what the ankle cannot do, the boot does by rolling over its heel or its toe, by the share w
   * of its way.
   */
  private roll(i: number, w: number, down: number): void {
    const s = this.s, a = s.leg(i), lo = STIFF[0], hi = STIFF[1] + 0.009 * down;
    if (w <= 0) return;
    const over = a > hi ? a - hi : a < lo ? a - lo : 0, was = this.spun[i];
    const now = (this.spun[i] = clamp(was - over * 0.75, OVER[0] * w, OVER[1] * w));
    if (now !== was) this.tilt(i, now - was, now < was ? TOE : HEEL);
  }

  /** No higher than the legs on the snow reach. */
  private reach(state: SkierState): void {
    const s = this.s, y = s.shift;
    let over = 0;
    for (let i = 0; i < 2; i++) {
      const g = s.legs[i];
      if (state.skis[i].lifted) continue;
      const d = Math.hypot(g.hip[0] - g.ankle[0], g.hip[2] - g.ankle[2]);
      over = Math.max(over, g.hip[1] - g.ankle[1] - Math.sqrt(Math.max(0.16, LEG * LEG - d * d)));
    }
    if (over > 0) y[1] -= over;
  }

  /* ---------------------------------------------------------------- skis */

  /** Skis on the snow, in the hand or on the shoulder; `hand` gets the place of the right hand on them. */
  private skis(change: boolean, lift: number, pair: number): void {
    const s = this.s, { N, RT } = s, a = s.arms[1], tilt = -10 * DEG + Math.atan(this.climb) * 0.3 - 0.1 * s.theta;
    /* on the shoulder: tips ahead, a little lower and turned in, so that the bindings pass behind the head */
    const inward = this.own ? OUTWARD : INWARD, ct = Math.cos(tilt), st = Math.sin(tilt), ci = Math.cos(inward), si = Math.sin(inward);
    for (let k = 0; k < 3; k++) along[k] = (s.qF[k] * ci - s.qR[k] * si) * ct + N[k] * st;
    reachOut(t1, a.shoulder, s, 1, 0.01, -0.03, 0.1);
    mad(hand, t1, along, FRONT);
    let grip = BACK + FRONT;
    if (change) {
      /* from the snow: held ahead of the toe pieces, stood up in front of the body, then tipped over the shoulder */
      const m = this.laidB[0], at0 = 0.2, up = smooth(0, 0.55, lift), over = smooth(0.45, 1, lift);
      for (let k = 0; k < 3; k++) {
        t2[k] = -m[6 + k];
        t3[k] = mid[k] + t2[k] * at0 + N[k] * 0.05;
      }
      s.near(1, t3, 0.49);
      reachOut(t4, a.shoulder, s, 1, 0.36, 0.02 + 0.1 * Math.sin(Math.PI * over), -0.3 + 0.2 * over);
      mix(t3, t3, t4, up);
      mix(hand, t3, hand, over);
      for (let k = 0; k < 3; k++) t2[k] = lerp(lerp(t2[k], N[k] + s.qF[k] * 0.12, up), along[k], over);
      norm(along, t2);
      grip = lerp(at0, grip, smooth(0.3, 1, over));
    }
    perp(side, change ? copy(t1, RT) : s.qR, along);
    for (let i = 0; i < 2; i++) {
      const k = s.skis[i], b = k.B, e = i ? 1 : -1;
      mad(k.pos, hand, along, -grip);
      mad(k.pos, k.pos, side, e * 0.003);
      scale(t2, side, e);
      copy(t3, along);
      if (pair < 1) {
        const m = this.laidB[i];
        mix(k.pos, this.laid[i], k.pos, pair);
        k.pos[1] += 0.03 * Math.sin(Math.PI * pair);
        for (let n = 0; n < 3; n++) {
          t2[n] = lerp(m[3 + n], t2[n], pair);
          t3[n] = lerp(-m[6 + n], t3[n], pair);
        }
        norm(t3, t3);
      }
      perp(t2, t2, t3);
      cross(t4, t3, t2);
      for (let n = 0; n < 3; n++) {
        b[n] = t4[n];
        b[3 + n] = t2[n];
        b[6 + n] = -t3[n];
      }
      k.flex = 0;
      sub(this.rel[i], k.pos, s.pelvis);
    }
  }

  /* ---------------------------------------------------------------- arms */

  private arms(state: SkierState, dt: number, change: boolean, taking: boolean, t: number, lies: number): void {
    const { s, o } = this, { N, F, RT } = s, p = state.gait.phase, sup = this.support;
    sup.free = change && taking;
    for (let i = 0; i < 2; i++) {
      const a = s.arms[i], e = i ? 1 : -1, g = s.legs[i];
      sup.clear[i] = 0.045 * o.bow;
      /* a hand that has nothing to do hangs loose, or rests on the knee while the other one reaches down */
      reachOut(a.wrist, a.shoulder, s, i, 0.2, 0.1, -0.4);
      /* a pole in a hand that moves about points ahead, clear of the snow */
      const ahead = change && i ? 0.55 : 0.25;
      for (let k = 0; k < 3; k++) t2[k] = -N[k] * 0.95 + F[k] * ahead + RT[k] * e * 0.12;
      if (!i && o.bow > 0) {
        for (let k = 0; k < 3; k++) {
          t1[k] = lerp(g.hip[k], g.knee[k], 0.86) + N[k] * 0.13 - RT[k] * 0.03;
          /* the tips go round on the outside, because the hand is too low for them to pass below it */
          t2[k] = lerp(t2[k], -F[k] * 0.8 - RT[k] * 0.5 - N[k] * 0.32, o.bow) - RT[k] * 3 * o.bow * (1 - o.bow);
        }
        mix(a.wrist, a.wrist, t1, o.bow);
      }
      if (i && o.meet > 0) {
        /* the other hand takes this pole */
        const b = s.arms[0];
        for (let k = 0; k < 3; k++) t1[k] = b.wrist[k] + s.qR[k] * 0.09 - N[k] * 0.05 + s.qF[k] * 0.02;
        s.near(1, t1, 0.49);
        mix(a.wrist, a.wrist, t1, o.meet);
        turnPole(t2, norm(t2, t2), b.pole, o.meet, s, 1, true);
      }
      norm(a.pole, t2);
      /* a hand on its way to the other one passes in front of the legs, not around them */
      const across = i ? smooth(0, 0.5, o.meet) : 0;
      for (let k = 0; k < 3; k++) t3[k] = a.wrist[k] + F[k] * 0.4 * o.meet * (1 - o.meet);
      s.clear(i, a.wrist);
      mix(a.wrist, a.wrist, t3, across);
      s.elbow(i, 30);
      s.orientHand(i);
      if (!i) {
        const wide = change ? (lies < 0 ? 0.6 - 0.2 * o.meet : 0.34) : 0.3, v = Math.abs(state.gait.kind === 'walk' ? state.gait.speed : 0);
        let ahead = change ? 0.22 : 0.24 + 0.1 * v - 0.004 * o.up + 0.006 * o.down, high = 0;
        for (let k = 0; k < 3; k++) t1[k] = this.body[k] * 0.3 - RT[k] * wide + F[k] * ahead;
        t1[1] = s.legs[0].foot[1];
        if (change && taking) high = this.heel(0, t, lies, t1);
        ahead = 0.27 - 0.03 * o.go;
        sup.high[0] = high;
        const u = (p * 2) % 1;
        sup.arm(0, o.bow < 0.3, t1, ahead, 0.13 - 0.3 * o.meet, -0.3 + 0.002 * o.up - 0.001 * o.down, !change && o.go > 0.15 && p >= 0.5 ? clamp((u - 0.05) / 0.85, 0, 1) : -1, dt, 28, high ? 0.03 : 0.34, 0.35);
      } else {
        for (let k = 0; k < 3; k++) t1[k] = this.body[k] * 0.3 + RT[k] * (lies > 0 ? 0.6 : 0.34) + F[k] * 0.22;
        t1[1] = s.legs[1].foot[1];
        const high = change && taking ? this.heel(1, t, lies, t1) : 0;
        sup.high[1] = high;
        /* no new place for a pole that is about to be handed over */
        sup.arm(1, change && o.prop, t1, 0.27, 0.13, -0.3, -1, dt, 28, high ? 0.03 : taking && t > 0.28 ? 1 : 0.3, 0.35);
        if (o.grab > 0) this.hold(o.grab);
      }
      if (sup.w[i] <= 0 && (!i || o.give < 0.5)) s.poleOver(i, -0.015 + sup.clear[i], dt);
    }
    if (o.give > 0) carryPole(s, 1, o.give);
  }

  /** While the bindings are opened the pole of each side presses down the heel piece: sets its place, returns its height. */
  private heel(i: number, t: number, lies: number, place: Vec): number {
    const first = lies < 0 ? 1 : 0, mine = i === first ? t < 0.17 : t > 0.17 && t < 0.37;
    if (!mine) return 0;
    const m = this.laidB[i];
    for (let k = 0; k < 3; k++) place[k] = this.laid[i][k] + m[6 + k] * 0.21;
    return 0.075;
  }

  /**
   * The right hand on the skis: thumb up while they stand, and from outside with the thumb towards the body when they lie on
   * the shoulder. On the way up the hand changes its grip, because the skis turn through the line of the forearm.
   */
  private hold(w: number): void {
    const { s, o } = this, a = s.arms[1], { N, qF } = s;
    copy(t3, a.wrist);
    copy(t2, a.pole);
    for (let n = 0; n < 3; n++) {
      sub(t1, a.grip, a.wrist);
      sub(t1, hand, t1);
      s.near(1, t1, 0.516);
      mix(a.wrist, t3, t1, w);
      s.elbow(1, lerp(30, 24, w));
      if (o.tip < 1) {
        for (let k = 0; k < 3; k++) t4[k] = lerp(t2[k], o.tip > 0 ? -N[k] - 0.12 * qF[k] : -along[k], w);
        norm(a.pole, t4);
        s.orientHand(1);
        copyMat(grip, a.handB);
      }
      if (o.tip > 0) {
        if (o.tip < 1) for (let k = 0; k < 3; k++) t4[k] = qF[k] - 0.17 * N[k];
        else copy(t4, along);
        norm(a.pole, t4);
        s.orientHand(1);
        if (o.tip < 1) {
          mixMat(a.handB, grip, a.handB, o.tip);
          s.fist(1);
        }
      }
    }
  }
}
