/**
 * A skier who stands or steps on skis: the weight goes over the leg that carries before the other one leaves the snow, the
 * hips rise on the side of the lifted ski, the poles stand in the snow and move on one after the other. People who wait
 * rest on one leg, look around and hold their poles in different ways.
 */
import type { SkierState } from '../core/types';
import { Lag, Spring, basisYX, clamp, copy, lag, lerp, mix, norm, scale, set, smooth, sub, vec, type Vec } from './math3';
import { L_SHANK, L_THIGH } from './dims';
import type { PoseSolver } from './solver';
import { Support, reachOut } from './support';

const DEG = Math.PI / 180;
/** Longest leg of somebody who steps, the knee keeps 27 degrees, and of somebody who rests on it, 12 degrees. */
const LEG = (L_THIGH + L_SHANK) * 0.972;
const LEG_REST = (L_THIGH + L_SHANK) * 0.9945;
const t1 = vec(), t2 = vec(), t3 = vec(), t4 = vec();

/** People in a lane to a lift stride up to this speed, m/s; above it they glide. */
const STRIDES = 2.7;
/** From this speed on the poles are carried: they would have to stand for longer than an arm reaches, m/s. */
const CARRY = 1.7;

/** A tip stands at least this far beside the middle of its ski, m: half a shovel, the basket and a gap that can be seen. */
const BESIDE = 0.15;

/** Ways to hold the poles while waiting. */
const REST = 0, LEAN = 1, HIP = 2, HANG = 3, FRONT = 4;

interface StepStyle {
  /** Trunk ahead of the plumb line, hip hike and turn, degrees. */
  pitch: number; hike: number; turn: number;
  /** Centre of mass over the ski that carries, m, and how far the drawn body leads the physics sideways, m. */
  tall: number; lead: number;
  /** Pole tip ahead of the boot of its side and out from it, m. */
  ahead: number; out: number;
  /** Hand ahead of the shoulder, outwards and up, m. */
  hand: readonly [number, number, number];
  /** The pole goes with the ski of the other side. */
  cross: boolean;
}
const STYLE: Record<'side' | 'herringbone' | 'back' | 'turn', StepStyle> = {
  side: { pitch: 15, hike: 6, turn: 0, tall: 0.915, lead: 0.11, ahead: 0.24, out: 0.36, hand: [0.3, 0.14, -0.3], cross: false },
  herringbone: { pitch: 17, hike: 6, turn: 7, tall: 0.905, lead: 0.1, ahead: -0.02, out: 0.22, hand: [0.22, 0.14, -0.33], cross: true },
  back: { pitch: 13, hike: 4, turn: -5, tall: 0.925, lead: 0.09, ahead: 0.5, out: 0.2, hand: [0.34, 0.1, -0.3], cross: true },
  turn: { pitch: 10, hike: 5, turn: 0, tall: 0.925, lead: 0.045, ahead: 0.24, out: 0.32, hand: [0.28, 0.16, -0.3], cross: false },
};

export class Posture {
  /** Share of standing in the arms, 0..1. */
  w = 0;
  private ramp = 0;
  /** Roll and pitch of the trunk against the snow, rad and degrees; turn against the skis, rad. */
  roll = 0;
  yaw = 0;
  pitch = 0;
  /** Turn of the head away from the line of travel: to the right and up, rad. */
  readonly gaze = [0, 0];
  readonly support: Support;

  private readonly lags = Array.from({ length: 8 }, () => new Lag());
  private kind: SkierState['gait']['kind'] = 'none';
  /** Half cycle of the step, 0..1, and the side that swings. */
  private u = 0;
  private side = 0;
  /** Side to which a side step goes, -1 or 1. */
  private up = 0;
  /** Waiting people: carrying leg, way to hold the poles, where they look, and the times at which this changes. */
  private leg = 1;
  private hold = REST;
  private main = 1;
  private n = 0;
  private legT = 0;
  private holdT = 0;
  private lookT = 0;
  private lookYaw = 0;
  private lookPitch = 0;
  private wait = 0;
  private shuffle = 0;
  private phase = 0;
  /** Share of free arms (not on a standing pole) and of a pole that is in the other hand. */
  private readonly free = [0, 0];
  private readonly given = [0, 0];
  /** Share of the hand on the hip. */
  private readonly akimbo = [0, 0];
  private readonly drift = vec();
  private slope = 0;
  private valley = 0;
  private hill = 0;
  /** On a moving belt, where no pole can stand. */
  private belt = false;
  /** Too fast for standing poles. */
  private quick = false;
  /** Share of the weight on the right leg, 0..1. */
  private readonly weight = new Lag();
  private readonly tall = new Lag();
  /** Longest leg, and the centre of mass ahead of the middle of the soles, m. */
  private readonly reach = new Lag();
  private readonly toes = new Lag();
  private readonly lead = new Lag();
  private readonly moved = new Spring(3, 19, 0.95);
  private readonly lifted = new Lag();
  private readonly pace = new Lag();

  constructor(private readonly s: PoseSolver, private readonly seed: number) {
    this.support = new Support(s);
    this.leg = seed > 0.5 ? 1 : -1;
    this.main = (seed * 7) % 1 > 0.35 ? 1 : 0;
  }

  reset(): void {
    this.w = this.ramp = this.wait = this.shuffle = 0;
    this.free.fill(0);
    this.given.fill(0);
    this.support.reset();
    for (const l of [...this.lags, this.weight, this.tall, this.reach, this.toes, this.lead, this.moved, this.lifted, this.pace]) l.reset();
  }

  private random(): number {
    const v = Math.sin(++this.n * 12.9898 + this.seed * 78.233) * 43758.5453;
    return v - Math.floor(v);
  }

  advance(state: SkierState, dt: number): void {
    const s = this.s, g = state.gait, lift = state.lift;
    const stepping = g.kind === 'side' || g.kind === 'herringbone' || g.kind === 'back' || g.kind === 'turn';
    const queue = !!lift && (lift.phase === 'queue' || lift.phase === 'board') && lift.seat === null;
    const belt = !!lift && lift.kind === 'magic_carpet' && lift.phase === 'ride';
    const up = state.stroke < 0 && state.spring < 0.05 && state.mode !== 'air';
    const on = up && (stepping || (queue && state.speed < STRIDES) || belt || state.speed < (state.mode === 'idle' ? 0.7 : 0.25));
    /* a push, a jump or the pull of a bar cannot wait, a glide begins at leisure */
    const leave = up ? Math.max(0.2, 0.5 - 0.3 * Math.max(0, state.speed - 0.4)) : 0.2;
    this.ramp = clamp(this.ramp + (on ? dt / (stepping || queue ? 0.36 : 0.6) : -dt / leave), 0, 1);
    this.w = smooth(0, 1, this.ramp);
    if (this.w < 0.004 && !on) {
      if (this.w > 0) this.reset();
      this.roll = this.yaw = this.pitch = s.hipRoll = s.hipYaw = this.gaze[0] = this.gaze[1] = 0;
      set(s.shift, 0, 0, 0);
      return;
    }
    const w = this.w, { RT, F, N } = s;
    this.kind = stepping ? g.kind : 'none';
    this.belt = belt;
    this.quick = queue ? state.speed > (this.quick ? CARRY - 0.25 : CARRY) : !on && state.speed > 0.9;
    this.slope = Math.acos(clamp(N[1], -1, 1)) / DEG;
    set(this.drift, state.vel.x, state.vel.y, state.vel.z);
    const plumb = Math.atan2(RT[1], N[1]), rise = Math.asin(clamp(F[1], -1, 1)) / DEG;
    /* Across the slope: the side of the valley and how much of the stance it asks for. */
    const across = Math.abs(plumb) / DEG, valley = (this.valley = -Math.sign(plumb)), hill = (this.hill = smooth(2, 22, across));
    let on1 = 0.5, tall = 0.95, lead = 0.12, hike = 0, turn = 0, roll = 0, pitch = 0, tau = 0.05, face = 0;
    if (stepping) {
      this.wait = 0;
      this.hold = REST;
      const y = STYLE[g.kind as 'side'], p = g.phase;
      this.side = p < 0.5 ? 0 : 1;
      this.up = Math.sign(g.side);
      const u = (this.u = (p * 2) % 1);
      const q = this.side ? 1 : -1, arc = Math.sin(Math.PI * smooth(0.04, 0.96, u));
      /* the body falls onto the foot that comes down and stands over it before the other one leaves the snow */
      const onto = u < 0.5 ? 1 - smooth(0.6, 1.2, u + 1) : smooth(0.6, 1.2, u);
      on1 = 0.5 - q * (0.5 - onto) * 0.94;
      tall = y.tall - 0.02 * arc;
      lead = y.lead;
      hike = -q * y.hike * arc;
      turn = -q * y.turn * Math.sin(Math.PI * (u - 0.5));
      roll = -q * 3 * arc;
      pitch = y.pitch;
      this.lookYaw = g.kind === 'side' ? g.side * 0.45 : g.kind === 'turn' ? g.side * 0.6 : g.kind === 'back' ? 0.5 * this.leg : 0;
      this.lookPitch = g.kind === 'back' ? -0.1 : -0.16;
      this.lookT = 0.8;
    } else {
      this.wait += dt;
      tau = 0.42;
      this.idle(dt, queue, queue && lift.phase === 'board' && lift.kind === 'chair_lift', state.speed);
      /* the weight goes from one straight leg to the other: the hip rises over the leg that carries, the shoulders stay */
      const c = this.leg * (queue ? 1 : 0.8) * (1 - this.shuffle) * (1 - 0.75 * hill);
      on1 = 0.5 + 0.17 * c + 0.05 * valley * hill;
      tall = 1.02;
      /* on a slope the lower leg stays long, the upper hip rises and goes ahead, and the body faces the valley */
      hike = -2.6 * c + valley * 0.2 * across;
      roll = 0.8 * c + valley * 5 * hill;
      face = valley * 26 * hill;
      turn = 3 * c + face * 0.35;
      pitch = (this.hold === LEAN ? 11 : this.hold === REST ? 4 : 2.5) + 4 * hill;
    }
    this.glide(queue ? state.speed : 0, dt);
    const L = this.lags, fast = stepping ? 0.05 : tau;
    /* the body stands plumb over the foot that carries, at the height of a leg that is not quite straight */
    const x = this.weight.step(on1, dt, tau), h = this.tall.step(tall, dt, 0.12), a = s.skis[0].pos, b = s.skis[1].pos;
    const long = this.reach.step(stepping ? LEG : LEG_REST, dt, stepping ? 0.05 : 0.25), ahead = this.toes.step(stepping ? 0.04 : 0.008, dt, 0.2);
    for (let k = 0; k < 3; k++) t1[k] = a[k] + (b[k] - a[k]) * x + F[k] * ahead;
    /* the physics moves the body as fast as a leg can push; the picture leads it by a hand's width */
    const most = this.lead.step(lead, dt, 0.1), give = most / Math.sqrt(most * most + t1[0] * t1[0] + t1[2] * t1[2]);
    t1[0] *= give;
    t1[2] *= give;
    t1[1] += h;
    /* no higher than both legs reach: on a wide stance the knee that carries stays bent */
    for (const g of s.legs) {
      sub(t2, g.hip, s.bodyCom);
      const d = Math.hypot(t1[0] + t2[0] - g.ankle[0], t1[2] + t2[2] - g.ankle[2]);
      const over = t1[1] + t2[1] - g.ankle[1] - Math.sqrt(Math.max(0.16, long * long - d * d)) + 0.025;
      if (over > 0) t1[1] -= over < 0.05 ? over * over * 10 : over - 0.025;
    }
    t1[1] = clamp(t1[1], -0.22, 0.22);
    const moved = this.moved.step(t1, dt), high = this.lifted.step(t1[1], dt, 0.04);
    set(s.shift, moved[0] * w, high * w, moved[2] * w);
    s.hipRoll = L[1].step(hike, dt, fast) * DEG * w;
    s.hipYaw = L[2].step(turn, dt, fast) * DEG * w;
    this.roll = plumb + L[3].step(roll, dt, stepping ? 0.07 : tau) * DEG;
    this.pitch = rise + L[4].step(pitch, dt, stepping ? 0.16 : 0.5);
    const back = lift && lift.look ? clamp(lift.look, -1, 1) : 0;
    this.gaze[0] = L[5].step(back ? back * 1.5 : this.lookYaw, dt, 0.13) * w;
    this.gaze[1] = L[6].step(back ? -0.05 : this.lookPitch, dt, 0.15) * w;
    /* the shoulders follow a long look */
    this.yaw = L[7].step(back ? back * 0.55 : this.lookYaw * 0.17 + (face - (stepping ? turn * 0.8 : 0)) * DEG, dt, 0.24) * w;
  }

  /** What people do while nothing happens. */
  private idle(dt: number, queue: boolean, chair: boolean, speed: number): void {
    if ((this.legT -= dt) < 0) {
      if (this.n > 0) this.leg = -this.leg;
      this.legT = 3.5 + 7 * this.random();
    }
    if ((this.lookT -= dt) < 0) {
      const r = this.random();
      /* mostly ahead, sometimes far to a side or down at the skis */
      this.lookYaw = r < 0.4 ? (this.random() - 0.5) * 0.25 : (this.random() - 0.5) * 1.9;
      this.lookPitch = this.random() < 0.15 ? -0.36 : (this.random() - 0.35) * 0.2;
      this.lookT = 1.1 + 3.4 * this.random();
    }
    /* a player who has just stopped keeps the poles ready */
    const bored = queue || this.wait > 9;
    if (this.belt) this.hold = this.seed > 0.55 ? HIP : HANG;
    else if (chair) this.hold = HANG;
    else if (!bored || this.slope > 14) this.hold = REST;
    else if ((this.holdT -= dt) < 0) {
      if (speed < 0.1 || this.holdT < -3) {
        const r = this.random();
        this.hold = r < 0.3 ? REST : r < 0.52 ? LEAN : r < 0.68 ? HIP : r < 0.84 ? HANG : FRONT;
        this.holdT = 6 + 14 * this.random();
      }
    }
  }

  /** Sliding steps in a queue: the skis take turns, one stands or glides while the other one goes on; faster means longer. */
  private glide(speed: number, dt: number): void {
    const on = smooth(0.04, 0.2, speed) * (1 - smooth(2.2, STRIDES, speed)), way = 0.66 + 0.46 * this.pace.step(speed, dt, 0.15);
    this.shuffle += clamp(on - this.shuffle, -dt / 0.4, dt / 0.25);
    this.phase = (this.phase + (speed * dt) / way) % 1;
    if (this.shuffle < 0.01) return;
    const far = Math.min(0.235, way / 4) * this.shuffle;
    for (let i = 0; i < 2; i++) {
      const p = (this.phase + (i ? 0.5 : 0)) % 1, q = (p - 0.5) * 2;
      const x = p < 0.5 ? 1 - 4 * p : -1 + 2 * q * q * (3 - 2 * q);
      this.s.slide(i, far * x, p < 0.5 ? 0 : 0.014 * Math.sin(Math.PI * q) * this.shuffle);
    }
  }

  /** From the middle of one boot to the other, across the skis, m. */
  private apart(): number {
    const [a, b] = this.s.legs, m = this.s.skis[0].B;
    return Math.abs((b.foot[0] - a.foot[0]) * m[0] + (b.foot[1] - a.foot[1]) * m[1] + (b.foot[2] - a.foot[2]) * m[2]);
  }

  /** Place for a tip beside the own ski, wherever it points: ahead of the boot, outward, and seconds of the drift. */
  private place(i: number, f: number, out: number, v: number): Vec {
    const s = this.s, m = s.skis[i].B, foot = s.legs[i].foot, o = i ? out : -out;
    for (let k = 0; k < 3; k++) t1[k] = foot[k] - m[6 + k] * f + m[k] * o + this.drift[k] * v;
    return t1;
  }

  /** Arm i of the standing skier over the pose that it already has. */
  arm(i: number, dt: number): void {
    const s = this.s, a = s.arms[i], g = i ? 1 : -1, sup = this.support;
    let free = 0, given = 0;
    sup.most = this.w;
    if (this.kind !== 'none') {
      const y = STYLE[this.kind as 'side'], mine = (y.cross ? 1 - this.side : this.side) === i;
      /* the body moves away from the lower pole and towards the upper one */
      const near = this.kind === 'side' ? y.out + 0.1 * g * this.up : y.out;
      sup.arm(i, this.w > 0.3, this.place(i, y.ahead, near, 0), y.hand[0], y.hand[1], y.hand[2], mine ? clamp((this.u - 0.08) / 0.82, 0, 1) : -1, dt, 30, 0.75, 0.22);
    } else {
      const h = this.hold, main = i === this.main;
      const stands = this.belt || this.quick || this.w < 0.3 ? false : h === REST || h === LEAN || h === FRONT || (h === HIP && main) || (h === HANG && main && this.seed > 0.4);
      free = stands || (!this.belt && (this.w < 0.3 || (this.quick && h !== HIP && h !== HANG))) ? 0 : 1;
      given = (h === HIP || h === HANG) && !main ? 1 : 0;
      const wide = (this.seed * 97.31 + i * 0.31) % 1, walk = this.shuffle;
      if (h === LEAN) sup.arm(i, stands, this.place(i, 0.62, 0.1 + 0.1 * wide, 0), 0.4, 0, -0.27, -1, dt, 38, 0.3, 0.6);
      /* both tips in the middle between the skis */
      else if (h === FRONT) sup.arm(i, stands, this.place(i, 0.44 + 0.03 * g, -0.5 * this.apart(), 0), 0.31 + 0.03 * g, -0.1, -0.29, -1, dt, 44, 0.3, 0.6);
      else {
        const f = 0.2 + 0.16 * wide + 0.12 * walk;
        const step = walk > 0.2 && (this.phase < 0.5 ? 1 : 0) === i ? clamp(((this.phase * 2) % 1) / 0.85, 0, 1) : -1;
        /* the pole above stands close to its ski and well ahead, so that it leans back to a hand at the height of the ribs */
        const upper = (i ? 1 : -1) === -this.valley, near = upper ? 1 - 0.7 * this.hill : 1;
        /* the pole below stands beside the boot on a steep slope: farther out the snow is too deep for it */
        const out = Math.max(BESIDE, (0.2 + 0.09 * wide) * (upper ? near : 1 - 0.7 * smooth(14, 34, this.slope)));
        sup.arm(i, stands, this.place(i, f + 0.55 * (1 - near), out, walk * 0.25), 0.28 + 0.06 * wide - 0.16 * (1 - near), 0.1, -0.31 - 0.06 * (1 - near), step, dt, 34, 0.12 + 0.22 * smooth(0, 0.3, walk), 0.5);
      }
    }
    const k = lag(dt, 0.2);
    this.free[i] += (free - this.free[i]) * k;
    this.given[i] += (given - this.given[i]) * k;
    const w = smooth(0, 1, this.free[i]) * this.w;
    /* an arm that goes back to its pole starts from where it is */
    if (free && this.kind === 'none') this.akimbo[i] += ((this.hold === HIP && i !== this.main ? 1 : 0) - this.akimbo[i]) * (w < 0.01 ? 1 : lag(dt, 0.2));
    if (w > 0.002) this.loose(i, w, smooth(0, 1, this.akimbo[i]), dt);
  }

  /** An arm that does not lean on a pole: on the hip or hanging. */
  private loose(i: number, w: number, hip: number, dt: number): void {
    const s = this.s, a = s.arms[i], g = i ? 1 : -1, main = i === this.main, breath = Math.sin(s.time * 1.6 + this.seed * 9) * 0.004;
    /* hanging beside the hip, the pole of the carrying hand trails */
    reachOut(t2, a.shoulder, s, i, main ? 0.14 : 0.06, 0.07, (main ? -0.45 : -0.49) + breath);
    for (let k = 0; k < 3; k++) t3[k] = main ? -s.qF[k] * 0.72 - s.qU[k] * 0.62 + s.qR[k] * g * 0.24 : s.qF[k] * 0.8 - s.qU[k] * 0.6;
    let out = 26;
    if (hip > 0.001) {
      reachOut(t1, s.pelvis, s, i, 0.06, 0.2, 0.12 + breath);
      mix(t2, t2, t1, hip);
      /* the hand goes round the hip, not through it */
      for (let k = 0; k < 3; k++) t2[k] += s.qR[k] * g * 0.09 * Math.sin(Math.PI * hip);
      for (let k = 0; k < 3; k++) t1[k] = s.qF[k] * 0.35 - s.qR[k] * g * 0.55 - s.qU[k] * 0.75;
      mix(t3, t3, t1, hip);
      out = lerp(26, 78, hip);
    }
    norm(t3, t3);
    mix(a.wrist, a.wrist, t2, w);
    s.clear(i, a.wrist);
    s.elbow(i, lerp(34, out, w));
    mix(a.pole, a.pole, t3, w);
    norm(a.pole, a.pole);
    s.orientHand(i);
    s.poleOver(i, lerp(-0.075, 0.005, smooth(0, 0.7, w)), dt);
  }

  /** Both poles in one hand. */
  poles(): void {
    const s = this.s;
    for (let i = 0; i < 2; i++) {
      const w = smooth(0, 1, this.given[i]) * this.w;
      if (w < 0.002) continue;
      carryPole(s, i, w);
    }
  }
}

/** Pole of side i in the hand of the other side, `w` 0..1 on the way there. */
export function carryPole(s: PoseSolver, i: number, w: number): void {
  const a = s.arms[i], b = s.arms[1 - i], g = i ? 1 : -1;
  for (let k = 0; k < 3; k++) {
    t1[k] = b.grip[k] + b.handB[6 + k] * -0.012 + b.handB[k] * 0.016 * g;
    t2[k] = b.pole[k] + b.handB[k] * 0.035 * g;
  }
  norm(t2, t2);
  mix(a.held, a.held, t1, w);
  mix(t3, a.pole, t2, w);
  norm(t3, t3);
  scale(t3, t3, -1);
  copy(t2, set(t4, b.handB[0], b.handB[1], b.handB[2]));
  basisYX(a.poleB, t3, t2);
}
