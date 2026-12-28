import { neutralFrom, NEUTRAL_KEYS, RAD, type Measure, type Neutral } from './solve';

/** Why a stance cannot be the neutral one; the texts are `tr_st_<fault>`. */
export type StanceFault = 'turn' | 'hand' | 'bend' | 'lean' | 'wide' | 'still';

/** Quiet standing that makes a calibration, s. */
export const HOLD = 1.5;
/** A flicker of the tracker shorter than this does not start the ring again, s. */
const FORGIVE = 0.3;

const KEYS = [...NEUTRAL_KEYS, 'shoulders', 'knee', 'noseY', 'ankleY'] as const;
/** Short or deep distances are the roughest numbers of the tracker; they say how somebody stands, not when. */
const SLOW: ReadonlySet<string> = new Set(['shoulders', 'yaw', 'knee', 'pitch', 'twist', 'trunk', 'torso']);
type Smoothed = Record<(typeof KEYS)[number], number> & { left: number; right: number };

/**
 * How tall somebody stands: nose to ankles, or nose to hips without feet, in shoulder widths.
 * The distance to the camera cancels out. Upright 3.9-4.9, knees bent by a third 3.5-4.
 */
const extent = (s: Smoothed, whole: boolean) => (whole ? s.ankleY : s.y + s.trunk) - s.noseY;

/**
 * Finds the neutral stance by itself: whoever stands upright, square to the camera and quietly for a moment is calibrated.
 * One frame cannot tell a tall person with bent knees from an upright child, so the stance is also held against
 * the tallest this person has been seen, usually on the way to the place.
 */
export class Calibrator {
  /** 0..1 */
  progress = 0;
  fault: StanceFault | '' = '';
  private readonly s = { left: -0.7, right: -0.7 } as Smoothed;
  private readonly low = { lean: 0, x: 0, reach: 0 };
  private readonly high = { lean: 0, x: 0, reach: 0 };
  private samples: Neutral[] = [];
  private fresh = true;
  private bad = 0;
  private tallest = 0;
  private stood = 0;
  private age = 0;
  private pending: StanceFault | '' = '';
  private pendingFor = 0;

  /** Somebody new, or the same person after a break: nothing is known. */
  reset(): void {
    this.restart();
    this.fault = this.pending = '';
    this.fresh = true;
    this.tallest = this.stood = this.age = this.bad = 0;
  }

  private restart(): void {
    this.progress = 0;
    this.samples = [];
  }

  /** One result of the tracker; `whole` = the feet belong to the calibration. Gives the neutral stance once it is found. */
  update(m: Measure, whole: boolean, dt: number): Neutral | null {
    const s = this.s;
    const k = this.fresh ? 1 : 1 - Math.exp(-dt / 0.2);
    const slow = this.fresh ? 1 : 1 - Math.exp(-dt / 0.5);
    for (const key of KEYS) s[key] = this.fresh ? m[key] : s[key] + (m[key] - s[key]) * (SLOW.has(key) ? slow : k);
    s.left += (m.left.up - s.left) * k;
    s.right += (m.right.up - s.right) * k;
    this.fresh = false;
    this.age += dt;

    const reach = extent(s, whole);
    const tall = reach / Math.max(0.02, s.shoulders);
    // The tallest of the last seconds: a single wild frame must not raise the bar for ever.
    if (this.age > 0.4 && Math.abs(s.yaw) < 12 * RAD) this.tallest += (tall - this.tallest) * (tall > this.tallest ? Math.min(1, dt / 0.4) : dt / 40);

    // Someone broad looks short for the width: who stands still and does not grow after the hint is taken as upright.
    this.stood = tall > this.tallest * 0.96 ? this.stood + dt : 0;
    const fault = this.judge(s, whole, tall);
    this.say(fault, dt);
    if (fault) {
      this.bad += dt;
      if (this.bad > FORGIVE) this.restart();
      return null;
    }
    if (!this.samples.length || this.moved(s, reach)) {
      const again = this.samples.length > 0;
      this.restart();
      this.low.lean = this.high.lean = s.lean;
      this.low.x = this.high.x = s.x;
      this.low.reach = this.high.reach = reach;
      this.samples.push({ ...m });
      if (again) this.say('still', dt);
      return null;
    }
    this.bad = 0;
    this.samples.push({ ...m });
    this.progress = Math.min(1, this.progress + dt / HOLD);
    if (this.progress < 1 || this.samples.length < 10) return null;
    const n = neutralFrom(this.samples);
    this.restart();
    return n;
  }

  /** No usable picture of the person in this frame. */
  miss(dt: number): void {
    this.bad += dt;
    if (this.bad > FORGIVE) this.restart();
  }

  private judge(s: Smoothed, whole: boolean, tall: number): StanceFault | '' {
    if (Math.abs(s.yaw) > 17 * RAD) return 'turn';
    const bar = (whole ? 3.78 : 1.95) * (this.stood > 5 ? 0.88 : 1);
    const legs = s.legs / s.trunk;
    const bent = tall < bar || tall < this.tallest * 0.9 || s.pitch > 25 * RAD || (whole && (legs < 1.12 || s.knee < 143 * RAD));
    const lean = whole ? Math.abs(s.lean) > 4.5 * RAD || Math.abs(s.torso) > 7 * RAD : Math.abs(s.torso) > 6 * RAD;
    const hand = Math.abs(s.left - s.right) > 0.42 || Math.max(s.left, s.right) > 0.25;
    if (hand) return 'hand';
    if (bent) return 'bend';
    if (lean) return 'lean';
    if (whole && s.stance > 0.86) return 'wide';
    return '';
  }

  private moved(s: Smoothed, reach: number): boolean {
    const w = (key: 'lean' | 'x' | 'reach', v: number) => {
      this.low[key] = Math.min(this.low[key], v);
      this.high[key] = Math.max(this.high[key], v);
      return this.high[key] - this.low[key];
    };
    const lean = w('lean', s.lean), x = w('x', s.x), up = w('reach', reach);
    return lean > 4.5 * RAD || x > s.trunk * 0.35 || up > reach * 0.08;
  }

  /** A hint stays the same until another one has been true for a moment. */
  private say(fault: StanceFault | '', dt: number): void {
    if (fault !== this.pending) {
      this.pending = fault;
      this.pendingFor = 0;
    }
    this.pendingFor += dt;
    if (this.pendingFor > 0.25 || !this.fault) this.fault = this.pending;
  }
}

/**
 * Keeps the neutral stance right while somebody plays. At rest the middle follows the way the player stands now.
 * On the move it stays, or a long carved turn would slowly become the new middle.
 */
export class Centre {
  private quiet = 0;
  private taller = 0;
  private turning = 0;
  private fast = 0;
  private slow = 0;

  reset(): void {
    this.quiet = this.taller = this.turning = this.fast = this.slow = 0;
  }

  /** `rest` = the skier stands; `busy` = the body is doing something on purpose. */
  update(n: Neutral, m: Measure, rest: boolean, busy: boolean, turn: number, dt: number): void {
    // Nobody grows: whoever stands taller than calibrated was bent at that time.
    const up = m.fullBody && m.legs > n.legs * 1.05 && Math.abs(m.yaw - n.yaw) < 0.3;
    this.taller = up ? Math.min(1, this.taller + dt) : Math.max(0, this.taller - dt * 2);
    if (this.taller > 0.7) {
      const k = Math.min(1, dt / 0.3);
      n.legs += (m.legs - n.legs) * k;
      n.trunk += (m.trunk - n.trunk) * k;
      n.y += (m.y - n.y) * k;
      n.pitch += (m.pitch - n.pitch) * k;
    }

    const now = m.fullBody ? m.lean - n.lean : m.torso - n.torso;
    this.fast += (now - this.fast) * (1 - Math.exp(-dt / 0.3));
    this.slow += (now - this.slow) * (1 - Math.exp(-dt / 1.2));
    this.turning = rest && turn !== 0 ? this.turning + dt : 0;
    // Leaning on for a whole turn on the spot is no longer a wish, it is how the player stands.
    const settled = this.turning > 5;
    const calm = rest && !busy && Math.abs(this.fast - this.slow) < 2 * RAD && (turn === 0 || settled);
    this.quiet = calm ? this.quiet + dt : 0;
    if (this.quiet < 0.5) return;
    // Slower than people shift their weight from foot to foot, or the next shift would count twice.
    const k = 1 - Math.exp(-dt / (settled ? 0.4 : 25));
    for (const key of NEUTRAL_KEYS) {
      if (!m.fullBody && (key === 'lean' || key === 'legs' || key === 'stance')) continue;
      n[key] += (m[key] - n[key]) * k;
    }
  }
}
