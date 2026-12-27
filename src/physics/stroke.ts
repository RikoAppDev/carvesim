import { POLE_RELEASE } from '../core/types';
import { legPush } from './skate';

/*
 * Rhythm and force of double poling with skating steps (Holmberg et al. 2005; Lindinger et al. 2009): the tips stay where they
 * were planted, so a push lasts as long as the body needs to pass them, and gets shorter with speed. The swing of the arms
 * takes about the same time at every speed.
 */

/** Way of the body from plant to release, m. */
const WAY = 1.09;
/** Longest push: from standing, and on the move, s. */
const LONG_FIRST = 0.78;
const LONG = 0.72;
/** Arms from release to the next plant at rest, and from the resting place to the first plant, s. */
const SWING = 0.68;
const RAISE = 0.32;
/** Phase in which the arms of a resting skier join the cycle. */
const JOIN = 0.8;
/** Force along the path, mean over a cycle, N; the first push from standing is a harder one. */
const MEAN = 92;
const FIRST = 1.85;
/** Speed at which the arms cannot follow the snow any more, m/s. */
export const PUSH_TOP = 7.5;
/** Peak force of one leg along the path in a skating step, N. */
const SKATE_FORCE = 230;

const sat = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Pole force over the contact, 0..1: the trunk falls onto the poles, the peak comes after a third, the arms finish it. */
const A = 1.25, Q = 2.3, TOP = Math.pow(A / (A + Q), A) * Math.pow(Q / (A + Q), Q);
export const pressAt = (x: number) => (x <= 0 || x >= 1 ? 0 : (Math.pow(x, A) * Math.pow(1 - x, Q)) / TOP);
let area = 0;
for (let i = 0; i < 200; i++) area += pressAt((i + 0.5) / 200) / 200;

/** Height of the body over the cycle against its rest, m: up on straight legs for the plant, down onto the poles, lowest at the release. */
const RISE = [0.03, -0.02, -0.09, -0.15, -0.18, -0.165, -0.12, -0.06, 0.0, 0.03];
/** The same for the first push from standing: the knees give way as soon as the trunk falls. */
const RISE_FIRST = [-0.01, -0.09, -0.18, -0.23, -0.26, -0.23, -0.16, -0.08, 0.0, 0.01];
/** The legs answer a wish about this much later, s. */
const LEAD = 0.18;

export class Stroke {
  /** 0 at the plant, POLE_RELEASE at the release, 1 at the next plant; -1 without a push. */
  phase = -1;
  /** Pressure on the poles, 0..1. */
  press = 0;
  /** Weight and phase of the skating step; the right ski touches down with the poles. */
  skate = 0;
  skatePhase = 0;
  /** Duration of this cycle, s. */
  time = 1.2;
  private first = true;
  private way = WAY;
  private long = LONG;
  private swing = SWING;
  private count = 0;
  /** Time left until the next plant, s, and share of the contact passed per second. */
  private rest = 0;
  private rate = 1;

  reset(): void {
    this.stop();
    this.skate = this.skatePhase = this.count = 0;
  }
  stop(): void {
    this.phase = -1;
    this.press = 0;
  }

  /** Change of the leg length that the legs should have now, m. */
  height(): number {
    if (this.phase < 0) return 0;
    let p = this.phase;
    if (p < POLE_RELEASE) {
      const t = (1 - p / POLE_RELEASE) / this.rate;
      p = t > LEAD ? p + LEAD * this.rate * POLE_RELEASE : POLE_RELEASE + ((LEAD - t) / this.swing) * (1 - POLE_RELEASE);
    } else p += LEAD < this.rest ? ((1 - p) * LEAD) / this.rest : 1 - p + (LEAD - this.rest) * this.rate * POLE_RELEASE;
    const keys = this.first ? RISE_FIRST : RISE, n = keys.length, x = (p % 1) * n, i = Math.floor(x);
    return keys[i] + (keys[(i + 1) % n] - keys[i]) * (x - i);
  }

  /** Every cycle differs a little from the one before. */
  private vary(k: number): number {
    const v = Math.sin((this.count + 1) * k) * 43758.5453;
    return (v - Math.floor(v)) * 2 - 1;
  }

  private plan(speed: number, climb: number): void {
    const up = sat(climb / 0.15);
    this.count++;
    this.way = WAY * (1 - 0.3 * up) * (0.97 + 0.03 * this.vary(12.9898));
    this.long = (this.first ? LONG_FIRST : LONG) * (1 - 0.2 * up);
    this.swing = (SWING - 0.09 * sat(speed / 6) - 0.08 * up) * (1 + 0.05 * this.vary(78.233));
    this.time = Math.min(this.long, this.way / Math.max(0.1, speed)) + this.swing;
  }

  /**
   * One step of h seconds; returns the force along the path, N. `climb` is the rise per metre, `want` the wish to push,
   * `flat` 0..1 how far the ground allows skating.
   */
  step(h: number, speed: number, climb: number, want: boolean, flat: number): number {
    if (this.phase < 0 && want && speed < PUSH_TOP - 1.5) {
      this.first = speed < 0.8;
      this.phase = JOIN;
      this.plan(speed, climb);
      this.rest = RAISE;
      if (this.skate <= 0) this.skatePhase = 1 - RAISE / this.time;
    }
    let force = 0;
    this.press = 0;
    let beat = h / this.time;
    if (this.phase >= POLE_RELEASE) {
      const was = this.phase, part = Math.min(1, h / Math.max(h, this.rest));
      this.rest -= h;
      this.phase += (1 - was) * part;
      beat = (1 - this.skatePhase) * part;
      if (part >= 1) {
        this.phase = 0;
        this.skatePhase = beat = 0;
        this.plan(speed, climb);
      }
      /* A tap gives one whole push; the arms only come forward again for another one. */
      if (was < 0.62 && this.phase >= 0.62) {
        this.first = false;
        if (!want) this.stop();
      }
    } else if (this.phase >= 0) {
      const rate = (this.rate = Math.max(speed / this.way, 1 / this.long)), x = this.phase / POLE_RELEASE;
      this.press = pressAt(x);
      /* The impulse of the cycle is fixed, so a short push is a hard one. */
      force = ((MEAN * this.time * (this.first ? FIRST : 1) * this.press) / area) * rate;
      this.phase = Math.min(POLE_RELEASE, this.phase + rate * POLE_RELEASE * h);
      if (this.phase >= POLE_RELEASE) this.rest = Math.max(0.8 * this.swing, (1 - this.skatePhase) * this.time);
    }
    const step = this.phase < 0 || this.first ? 0 : flat * (1 - sat((speed - PUSH_TOP + 1) / 1.5));
    this.skate += Math.max(-h / 0.3, Math.min(h / 0.5, step - this.skate));
    this.skatePhase = (this.skatePhase + beat) % 1;
    const legs = legPush(this.skatePhase, true) + legPush(this.skatePhase, false);
    return (force + SKATE_FORCE * this.skate * legs) * (1 - 0.7 * sat(speed / PUSH_TOP));
  }
}
