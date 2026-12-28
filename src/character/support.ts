/** Hands on poles that stand in the snow: the tip keeps its place in the world and the hand sits on the end of the shaft. */
import { POLE_LEN } from './dims';
import { Lag, Spring, add, clamp, copy, dot, lag, len, lerp, mad, mix, norm, perp, scale, set, smooth, sub, vec, type Vec } from './math3';
import type { PoseSolver } from './solver';

/** Largest distance from shoulder to wrist, m: the elbow is still a little bent. */
export const ARM_REACH = 0.516;
/** Longest reach of a hand that leans on a pole, m. */
const MOST = 0.51;
/** A pole is put down at most this far beside the shoulder, m. */
const AWAY = 0.5;
/** From shoulder to tip at which a place counts as near enough to lean on, m: a pole that only just reaches would be pulled out again. */
const WITHIN = 1.54;
/** A place that moves farther than this in one picture is another place, m. */
const OTHER = 0.05;
const ZERO = vec();

const top = vec(), hand = vec(), up = vec(), on = vec(), fist = vec(), t1 = vec(), t2 = vec(), t3 = vec(), t4 = vec(), t5 = vec();

/** Distance of the hand from the shoulder, m, for the distance from tip to shoulder and the angle between that line and the shaft. */
const apart = (l: number, open: number): number => Math.sqrt(Math.max(0.0576, l * l + POLE_LEN * POLE_LEN - 2 * l * POLE_LEN * Math.cos(open)));

/**
 * Arm i on a pole with its tip at T (relative to the body). The wrist is d away from the shoulder and lies on the side of
 * `hint` of the line from tip to shoulder; `swivel` turns the elbow outwards, degrees. False when the arm is too short.
 * Near a stretched arm the distance says little about the place of the hand: `open`, the angle at the tip, decides if given.
 */
export function holdPole(s: PoseSolver, i: number, T: Vec, d: number, hint: Vec, swivel: number, reach = ARM_REACH, open = -1): boolean {
  const a = s.arms[i];
  sub(hand, a.grip, a.wrist);
  for (let n = 0; n < 4; n++) {
    add(top, a.shoulder, hand);
    sub(up, top, T);
    const l = len(up);
    scale(up, up, 1 / (l || 1));
    if (open >= 0) d = apart(l, open);
    if (l > POLE_LEN + d - 0.003) {
      d = l - POLE_LEN + 0.003;
      if (d > reach) return false;
    }
    const c = clamp((l * l + POLE_LEN * POLE_LEN - d * d) / (2 * l * POLE_LEN), -1, 1), q = Math.sqrt(1 - c * c);
    perp(on, hint, up);
    for (let r = 0; r < 2; r++) {
      for (let k = 0; k < 3; k++) a.wrist[k] = T[k] + POLE_LEN * (up[k] * c + on[k] * q) - hand[k];
      if (r || !s.clear(i, a.wrist)) break;
      /* beside the thigh: the hand moves around the line from tip to shoulder */
      for (let k = 0; k < 3; k++) on[k] = a.wrist[k] + hand[k] - T[k];
      perp(on, on, up);
    }
    s.elbow(i, swivel);
    add(fist, a.wrist, hand);
    sub(a.pole, T, fist);
    norm(a.pole, a.pole);
    s.orientHand(i);
    sub(hand, a.grip, a.wrist);
  }
  sub(a.pole, T, a.grip);
  norm(a.pole, a.pole);
  s.orientHand(i);
  return true;
}

/**
 * Pole direction between `a` and `b` for hand i. The heading turns as an angle, a long way always round the outside of the
 * body, or past its `front`: a straight blend would pass the vertical, where the heading of a pole jumps. `way` keeps the
 * turn of each hand from picture to picture, so that a pole never changes its way round; NaN = it chooses anew.
 */
export function turnPole(o: Vec, a: Vec, b: Vec, w: number, s: PoseSolver, i: number, front = false, way: number[] | null = null): Vec {
  const { qF, qR } = s, e = i ? 1 : -1;
  const fa = Math.hypot(a[0], a[2]), fb = Math.hypot(b[0], b[2]);
  const ha = Math.atan2(a[0] * qF[0] + a[2] * qF[2], (a[0] * qR[0] + a[2] * qR[2]) * e);
  const hb = Math.atan2(b[0] * qF[0] + b[2] * qF[2], (b[0] * qR[0] + b[2] * qR[2]) * e), full = 2 * Math.PI, behind = -Math.PI / 2;
  let turn = hb - ha;
  if (front) turn += (hb < behind ? full : 0) - (ha < behind ? full : 0);
  else if (Math.abs(turn) > 1.5 * Math.PI) turn -= Math.sign(turn) * full;
  if (way) {
    if (way[i] === way[i]) turn += full * Math.round((way[i] - turn) / full);
    way[i] = turn;
  }
  /* the heading of an upright pole says little */
  const h = ha + (turn * w * fb) / (w * fb + (1 - w) * fa + 1e-6), q = lerp(Math.atan2(fa, -a[1]), Math.atan2(fb, -b[1]), w);
  const x = Math.cos(h) * e, z = Math.sin(h), l = Math.hypot(qR[0] * x + qF[0] * z, qR[2] * x + qF[2] * z) || 1, k = Math.sin(q) / l;
  return set(o, (qR[0] * x + qF[0] * z) * k, -Math.cos(q), (qR[2] * x + qF[2] * z) * k);
}

/** The smaller one of two positive numbers, rounded off where they meet. */
const soft = (a: number, b: number, r: number): number => {
  const h = Math.max(0, r - Math.abs(a - b)) / r;
  return Math.max(0, Math.min(a, b) - h * h * r * 0.25);
};

/** Poles that a standing or stepping skier leans on. They are moved one after the other. */
export class Support {
  /** Share of this in the pose of each arm, 0..1. */
  readonly w = [0, 0];
  private readonly ramp = [0, 0];
  /** The feet carry the skier without help: both poles may be in the air at once. */
  free = false;
  /** Height over the snow at which a pole is put down, m. */
  readonly high = [0, 0];
  /** Height over the snow that the tip keeps on its way, m. */
  readonly clear = [0, 0];
  /** World position of the tip. */
  readonly tip = [vec(), vec()];
  private readonly from = [vec(), vec()];
  private readonly to = [vec(), vec()];
  /** Way of a tip to its next place, 0..1; -1 = it stands in the snow. */
  private readonly move = [-1, -1];
  private readonly known = [false, false];
  /** From the wrist to the grip, as the hand was in the last picture. */
  private readonly fist = [vec(), vec()];
  /** Angle at the tip in the last picture: an arm that comes away from its limit bends with inertia. */
  private readonly open = [-1, -1];
  /** Way round of a pole that is on its way to or from the snow, rad. */
  private readonly way = [NaN, NaN];
  /** This step's swing is over. */
  private readonly done = [false, false];
  /** Place of the hand against the shoulder (forward, outward, up) and turn of the elbow: a new wish is taken over softly. */
  private readonly wish = [0, 1].map(() => Array.from({ length: 4 }, () => new Lag()));
  /** Place of the tip relative to the body in the last picture, and what is left of the way from an earlier place to it. */
  private readonly place = [vec(), vec()];
  private readonly rest = [new Spring(3, 20, 1), new Spring(3, 20, 1)];

  /** Upper bound of the weight, 0..1: a pose that fades takes its poles along. */
  most = 1;

  constructor(private readonly s: PoseSolver) {}

  reset(): void {
    this.most = 1;
    for (let i = 0; i < 2; i++) {
      this.w[i] = this.ramp[i] = 0;
      this.known[i] = false;
      this.move[i] = -1;
      this.fist[i].fill(0);
      this.open[i] = -1;
      this.way[i] = NaN;
    }
  }

  /** Goes on with the poles of another support where they stand. */
  take(from: Support): void {
    for (let i = 0; i < 2; i++) {
      this.w[i] = from.w[i];
      this.ramp[i] = from.ramp[i];
      this.known[i] = from.known[i];
      this.move[i] = from.move[i];
      this.open[i] = from.open[i];
      this.done[i] = from.done[i];
      this.way[i] = from.way[i];
      copy(this.tip[i], from.tip[i]);
      copy(this.from[i], from.from[i]);
      copy(this.to[i], from.to[i]);
      copy(this.fist[i], from.fist[i]);
      copy(this.place[i], from.place[i]);
      this.rest[i].reset();
    }
  }

  /** Whether this pole carries weight now. */
  stands(i: number): boolean {
    return this.w[i] > 0.9 && this.move[i] < 0;
  }

  /**
   * Arm i wants its pole at `place` (relative to the body) and its hand at `f`, `out`, `u` from the shoulder. `swing` is the
   * progress of a pole that goes along with a step, 0..1, and -1 when it has to stand; a pole that was left behind by more
   * than `slack` moves on by itself, but never both at once unless the feet are `free`.
   */
  arm(i: number, active: boolean, place: Vec, f: number, out: number, u0: number, swing: number, dt: number, swivel: number, slack = 0.3, tau = 0.3): void {
    const { s } = this, o = s.origin, a = s.arms[i], tip = this.tip[i];
    this.ramp[i] = clamp(this.ramp[i] + (active ? dt / tau : -dt / 0.25), 0, 1);
    const w = (this.w[i] = smooth(0, 1, this.ramp[i]) * this.most);
    if (w <= 0) {
      this.known[i] = false;
      this.open[i] = -1;
      this.way[i] = NaN;
      for (const l of this.wish[i]) l.reset();
      return;
    }
    const [l0, l1, l2, l3] = this.wish[i];
    const grip = reachOut(t5, a.shoulder, s, i, l0.step(f, dt, 0.12), l1.step(out, dt, 0.12), l2.step(u0, dt, 0.12));
    swivel = l3.step(swivel, dt, 0.12);
    /* no farther from the shoulder than the arm reaches with a bent elbow */
    sub(t1, place, a.shoulder);
    const away = Math.hypot(t1[0], t1[2]), near = away > AWAY ? AWAY / away : 1;
    set(t1, a.shoulder[0] + t1[0] * near + o[0], place[1] + o[1], a.shoulder[2] + t1[2] * near + o[2]);
    this.land(t1);
    /* where the snow falls away the place comes closer to the skier, until the arm reaches it */
    const deep = Math.hypot(t1[0] - o[0] - a.shoulder[0], t1[1] - o[1] - a.shoulder[1], t1[2] - o[2] - a.shoulder[2]) - WITHIN;
    if (deep > 0 && away > 0.01) {
      const less = Math.max(0, 1 - (deep * 1.4) / (away * near));
      t1[0] = lerp(a.shoulder[0] + o[0], t1[0], less);
      t1[2] = lerp(a.shoulder[2] + o[2], t1[2], less);
      this.land(t1);
    }
    t1[1] += this.high[i];
    /* a pole that is under way turns to a new place in a curve */
    const rest = this.rest[i];
    if (!this.known[i]) rest.reset();
    const left = rest.step(ZERO, dt), last = this.place[i];
    sub(t2, t1, o);
    if (this.known[i] && Math.hypot(t2[0] - last[0], t2[1] - last[1], t2[2] - last[2]) > OTHER) for (let k = 0; k < 3; k++) left[k] += last[k] - t2[k];
    copy(last, t2);
    for (let k = 0; k < 3; k++) t1[k] += left[k];
    if (!this.known[i]) {
      copy(tip, t1);
      this.known[i] = true;
      this.move[i] = -1;
    }
    let u = this.move[i];
    if (swing < 0) this.done[i] = false;
    if (swing >= 0 && swing < 1 && !this.done[i]) {
      if (u < 0) copy(this.from[i], tip);
      /* a step that has begun already is caught up with, not jumped into */
      const v = Math.max(0, u);
      u = Math.min(1, Math.max(v + dt / 0.5, Math.min(swing, v + dt / 0.22)));
    } else if (u < 0) {
      if (Math.hypot(tip[0] - t1[0], tip[2] - t1[2]) > slack && (this.free || this.move[1 - i] < 0)) {
        copy(this.from[i], tip);
        u = 0;
      }
    } else {
      u = Math.min(1, u + dt / 0.42);
    }
    if (u >= 0) {
      /* the tip lands where the place is at that moment */
      if (u < 0.93 || this.move[i] < 0) copy(this.to[i], t1);
      const e = smooth(0.06, 0.94, u), high = 0.1 * Math.sin(Math.PI * smooth(0.02, 0.98, u));
      mix(tip, this.from[i], this.to[i], e);
      const y = lerp(this.from[i][1], this.to[i][1], e);
      this.land(tip);
      tip[1] = Math.max(tip[1], y) + high + 0.015 * (1 - e);
    }
    this.move[i] = u >= 1 ? -1 : u;
    if (u >= 1) this.done[i] = true;

    copy(t3, a.wrist);
    copy(t4, a.pole);
    sub(t1, tip, o);
    /* the skier has gone too far: the arm pulls the pole out of the snow */
    if (len(this.fist[i]) < 0.01) sub(this.fist[i], a.grip, a.wrist);
    add(t2, a.shoulder, this.fist[i]);
    sub(up, t1, t2);
    const far = len(up), most = POLE_LEN + ARM_REACH - 0.006;
    if (far > most) {
      mad(t1, t2, up, most / far);
      add(tip, t1, o);
      if (this.move[i] < 0) {
        copy(this.from[i], tip);
        this.move[i] = 0;
      }
    }
    /* the grip nearest to where the hand wants to be */
    sub(t2, grip, t1);
    norm(t2, t2);
    /*
     * Angle at the tip between the shaft and the line to the shoulder. The longest arm allows sqrt(...) of the reserve that is
     * left, which would throw the hand aside the moment it bends: close to the limit the angle grows in proportion instead.
     */
    scale(up, up, -1 / (far || 1));
    const l = Math.min(far, most), spare = POLE_LEN + MOST - l;
    const wide = Math.acos(clamp((l * l + POLE_LEN * POLE_LEN - MOST * MOST) / (2 * l * POLE_LEN), -1, 1));
    const limit = soft(wide, Math.max(0.004, spare * 3), 0.05), angle = Math.acos(clamp(dot(t2, up), -1, 1));
    const free = soft(angle, limit, 0.06), was = this.open[i];
    const bend = (this.open[i] = was < 0 || free < was ? free : was + (free - was) * lag(dt, 0.1));
    copy(a.wrist, a.shoulder);
    add(a.grip, a.wrist, this.fist[i]);
    if (!holdPole(s, i, t1, 0, t2, swivel, 0.524, bend)) {
      /* out of reach: a stretched arm points at the tip */
      mad(a.wrist, a.shoulder, up, -ARM_REACH);
      scale(a.pole, up, -1);
      s.elbow(i, swivel);
      s.orientHand(i);
    }
    sub(this.fist[i], a.grip, a.wrist);
    if (w < 1) {
      mix(a.wrist, t3, a.wrist, w);
      turnPole(a.pole, t4, a.pole, w, s, i, false, this.way);
      s.elbow(i, lerp(s.swivel, swivel, w));
      s.orientHand(i);
      s.poleOver(i, -0.015 - 0.06 * smooth(0.5, 1, w) + this.clear[i] * (1 - w), dt);
    } else {
      s.raised[i] = 0;
      this.way[i] = NaN;
    }
  }

  /** Puts a world point onto the snow, the spike a little way in. */
  private land(p: Vec): void {
    const { s } = this;
    if (s.ground) p[1] = s.ground(p[0], p[2]) - 0.015;
    else {
      sub(t2, p, s.origin);
      p[1] -= s.over(t2) / Math.max(0.5, s.N[1]) + 0.015;
    }
  }
}

/** Point relative to the body from forward, outward and up offsets to `from` along the axes of the solver. */
export function reachOut(o: Vec, from: Vec, s: PoseSolver, i: number, f: number, out: number, u: number): Vec {
  const g = i ? 1 : -1;
  for (let k = 0; k < 3; k++) o[k] = from[k] + s.qF[k] * f + s.qR[k] * out * g + s.qU[k] * u;
  return o;
}
