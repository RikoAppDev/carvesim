import { BodyTracker } from '../src/motion';
import { ADULT, joints, shoot, stand, type Build, type Lens, type Stand } from '../src/motion/figure';
import { LANDMARKS, LM_STRIDE, turnRound } from '../src/motion/solve';

export const RAD = Math.PI / 180;

/** Repeatable random numbers (mulberry32). */
export function dice(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Rough {
  /** Error of every point, share of the body height. */
  jitter: number;
  /** Results per second and age of a result, s. */
  rate: number;
  delay: number;
  /** Share of results with lost ankles, and with swapped legs. */
  lost: number;
  swap: number;
}

export const CLEAN: Rough = { jitter: 0, rate: 30, delay: 0.08, lost: 0, swap: 0 };

/** A person in front of the camera, seen through a tracker with its usual errors. */
export class Player {
  readonly tracker: BodyTracker;
  readonly lens: Lens;
  t = 0;
  ready = 0;
  /** The tracker takes the front for the back in this share of the results. */
  hood = 0;
  readonly hands: { side: string; t: number }[] = [];
  private readonly p = new Float64Array(LANDMARKS * 3);
  private readonly lm = new Float32Array(LANDMARKS * LM_STRIDE);
  private readonly drift = new Float64Array(LANDMARKS * 5);
  private readonly rnd: () => number;
  private burst = 0;

  constructor(
    seed = 1,
    readonly rough: Rough = CLEAN,
    readonly build: Build = ADULT,
    lens: Partial<Lens> = {},
  ) {
    this.rnd = dice(seed);
    this.lens = { height: 1, tilt: -1.5 * RAD, view: 43.3 * RAD, aspect: 4 / 3, ...lens };
    this.tracker = new BodyTracker();
    this.tracker.latencyMs = rough.delay * 1000;
    this.tracker.status = 'searching';
    this.tracker.onReady = () => (this.ready = this.t);
    this.tracker.onHand = (side) => this.hands.push({ side, t: this.t });
  }

  private gauss(): number {
    return Math.sqrt(-2 * Math.log(1 - this.rnd())) * Math.cos(2 * Math.PI * this.rnd());
  }

  /** What the tracker reports of this stance. */
  see(s: Stand): Float32Array {
    const { rough, build } = this;
    const p = joints(s, build, this.p);
    // The tracker sees the hips lower and the shoulders narrower than the joints are, and rotation as smaller than it is.
    for (const i of [23, 24]) p[i * 3 + 1] -= 0.028 * build.height;
    for (let k = 0; k < 3; k++) {
      const mid = (p[33 + k] + p[36 + k]) / 2;
      p[33 + k] += (mid - p[33 + k]) * 0.15;
      p[36 + k] += (mid - p[36 + k]) * 0.15;
    }
    const lm = shoot(p, this.lens, this.lm);
    const size = Math.abs(lm[1] - lm[27 * LM_STRIDE + 1]) / 0.87;
    for (let i = 0; i < LANDMARKS; i++) {
      const o = i * LM_STRIDE;
      lm[o + 5] *= 0.68;
      for (let k = 0; k < 5; k++) {
        const d = i * 5 + k;
        this.drift[d] = this.drift[d] * 0.6 + this.gauss() * 0.8;
        const e = this.drift[d] * rough.jitter;
        if (k === 0) lm[o] += (e * size) / this.lens.aspect;
        else if (k === 1) lm[o + 1] += e * size;
        else lm[o + 1 + k] += e * build.height * (k === 4 ? 1.8 : 1);
      }
    }
    this.burst -= 1;
    if (this.rnd() < rough.lost / 3) this.burst = 3;
    if (this.burst > 0)
      for (const i of [27, 28]) {
        lm[i * LM_STRIDE] += this.gauss() * 0.04;
        lm[i * LM_STRIDE + 1] += this.gauss() * 0.04;
        lm[i * LM_STRIDE + 2] = 0.2;
      }
    if (this.rnd() < rough.swap)
      for (const i of [25, 27, 29, 31])
        for (let k = 0; k < LM_STRIDE; k++) {
          const a = i * LM_STRIDE + k, b = a + LM_STRIDE;
          [lm[a], lm[b]] = [lm[b], lm[a]];
        }
    if (this.hood && this.rnd() < this.hood) turnRound(lm);
    return lm;
  }

  /** Runs `time` seconds; `at` gives the stance at a time from the start of this call. `each` sees every result. */
  run(time: number, at: (t: number) => Partial<Stand> | null, each?: (t: number) => void): this {
    const from = this.t;
    while (this.t - from < time) {
      const dt = 1 / this.rough.rate;
      this.t += dt;
      const s = at(Math.max(0, this.t - from - this.rough.delay));
      this.tracker.take(s ? this.see(stand({ z: 2.7, ...s })).slice() : null, this.lens.aspect, dt, this.t * 1000);
      each?.(this.t - from);
    }
    return this;
  }

  /** Stands still and upright until the neutral stance is found. */
  settle(sway = 0.6 * RAD): this {
    this.tracker.findPlace(this.tracker.whole);
    const t0 = this.t;
    this.ready = 0;
    while (!this.ready && this.t - t0 < 12) this.run(0.2, (t) => ({ lean: sway * Math.sin((t + this.t) * 1.7) }));
    return this;
  }
}

/** Smooth move from 0 to 1 that begins at `at` and takes `time`. */
export const ramp = (t: number, at: number, time: number): number => {
  const u = Math.max(0, Math.min(1, (t - at) / time));
  return u * u * (3 - 2 * u);
};

export const arm = (out: number, front: number, bend: number) => ({ out, front, bend });
export const REST = arm(0.28, 0.25, 0.9);
export const mixArm = (a: typeof REST, b: typeof REST, k: number) => arm(a.out + (b.out - a.out) * k, a.front + (b.front - a.front) * k, a.bend + (b.bend - a.bend) * k);
export const RAISED = arm(0.15, 2.9, 0.2);
export const SPREAD = arm(1.5, 0, 0.1);

/** Noise between the best and the worst that was measured, drawn anew for every case. */
export function anyRough(r: () => number): Rough {
  return { jitter: 0.005 + 0.01 * r(), rate: 15 + 15 * r(), delay: 0.06 + 0.09 * r(), lost: 0.06 * r(), swap: 0.03 * r() };
}

export function anyBuild(r: () => number): Build {
  const height = 1.2 + 0.8 * r();
  return { height, hips: 0.8 + 0.5 * r(), legs: 0.48 + 0.05 * Math.min(1, (height - 1.2) / 0.4) };
}

/** Everybody stands where the whole body fits into the picture. */
export const placeFor = (b: Build): number => Math.max(2.65, 1.1 + b.height);
