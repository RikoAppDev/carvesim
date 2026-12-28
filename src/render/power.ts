import type { QualityLevel } from '../core/types';

const SETTINGS = 'skier.settings.v1';
const CHOSEN = 'skier.level.v1';

/**
 * The level a device starts with. Phones and tablets get their own one, once also in place of a stored level from
 * before there was one; after that only the player changes it.
 */
export function firstLevel(touch: boolean, usual: QualityLevel, memory: Pick<Storage, 'getItem' | 'setItem'> | null): QualityLevel {
  if (!touch) return usual;
  try {
    if (memory && !memory.getItem(CHOSEN)) {
      memory.setItem(CHOSEN, '1');
      const stored = JSON.parse(memory.getItem(SETTINGS) ?? 'null') as { quality?: QualityLevel } | null;
      if (stored?.quality) memory.setItem(SETTINGS, JSON.stringify({ ...stored, quality: 'mobile' }));
    }
  } catch {
    // Without storage every visit starts like the first one.
  }
  return 'mobile';
}

/** Time from one picture to the next on usual displays, ms. */
const RATES = [165, 144, 120, 90, 75, 60, 50, 30].map((hz) => 1000 / hz);
const SIXTY = 1000 / 60;
/** One step takes 6 % off each side of the picture, which nobody sees; ten of them leave 54 %. */
const STEP = 0.94;
const LAST = 10;
/** Share of the other skiers that stay when the processor is what cannot follow. */
const CROWD = [1, 0.7, 0.45, 0.25];

/** Length of a verdict, ms. */
const WINDOW = 1000;
/** Shaders and caches fill up after a start, ms: this time says nothing. */
const GRACE = 1500;
/** After a start the right step is looked for quickly, ms. */
const SETTLING = 14000;
const QUICK = 2000;
const SLOW = 20000;
/** Quiet windows before a step back up is tried. */
const CALM = 30;
/** A step that has failed once is tried again only after this time, ms, and with much in hand. */
const FORGIVE = 180000;
/** A wait that is no usual one, and one after which the game counts as paused, ms. */
const HICCUP = 250;
const PAUSE = 1500;

class Samples {
  private readonly v = new Float32Array(256);
  private readonly sorted = new Float32Array(256);
  n = 0;

  add(x: number): void {
    if (this.n < this.v.length) this.v[this.n++] = x;
  }

  clear(): void {
    this.n = 0;
  }

  /** Value below which the share `p` lies; 0 without samples. */
  at(p: number): number {
    if (!this.n) return 0;
    const s = this.sorted.subarray(0, this.n);
    s.set(this.v.subarray(0, this.n));
    s.sort();
    return s[Math.min(this.n - 1, Math.floor(p * this.n))];
  }

  /** Mean without the longest one, which may be a single hiccup. */
  mean(): number {
    let sum = 0;
    let most = 0;
    for (let k = 0; k < this.n; k++) {
      sum += this.v[k];
      most = Math.max(most, this.v[k]);
    }
    return this.n > 1 ? (sum - most) / (this.n - 1) : sum;
  }
}

/**
 * Keeps the game in pace with the display. It learns how often the display asks for pictures, compares that with the
 * time the processor and the graphics card work for one, and takes away pixels or other skiers in small steps when
 * pictures come late. What did not hold is remembered, so that it never goes to and fro.
 */
export class Pace {
  /** Time between two pictures of the display, ms. */
  cadence = SIXTY;
  /** Every n-th picture of the display is drawn. */
  every = 1;
  /** Steps taken in resolution and in the number of skiers. */
  step = 0;
  thin = 0;
  /** Medians of the last window, ms, and its pictures per second. */
  work = 0;
  gpu = 0;
  rate = 0;

  private readonly raw = new Samples();
  private readonly drawn = new Samples();
  private readonly works = new Samples();
  private readonly gpus = new Samples();
  private readonly failed = new Array<number>(LAST + 1).fill(0);
  private seen = -Infinity;
  private shown = -Infinity;
  private halting = false;
  private opened = 0;
  private born = -Infinity;
  private changed = -Infinity;
  private late = 0;
  private calm = 0;
  private slower = 0;

  /** `lean`: for a phone, where 60 pictures a second are enough and everything above only heats it. */
  constructor(private readonly lean: boolean) {
    this.divide();
  }

  /** Resolution per side as a share of the full one. */
  get scale(): number {
    return STEP ** this.step;
  }

  get crowd(): number {
    return CROWD[this.thin];
  }

  /** Time one picture may take, ms. */
  get due(): number {
    return this.lean ? this.cadence * this.every : Math.max(this.cadence, SIXTY);
  }

  /** A run begins or goes on: what was learnt stays, the first moments do not count. */
  start(now: number): void {
    this.born = now;
    this.clear(now + GRACE);
    this.late = this.calm = 0;
  }

  private clear(now: number): void {
    this.opened = now;
    for (const s of [this.raw, this.drawn, this.works, this.gpus]) s.clear();
  }

  /** Called for every picture of the display. False when this one is left out. */
  begin(now: number): boolean {
    const d = now - this.seen;
    this.seen = now;
    if (!(d < PAUSE)) {
      this.clear(Math.max(now, this.opened));
      this.shown = now;
      return true;
    }
    // One long wait says nothing, several in a row are the pace of a device that cannot follow.
    const again = this.halting;
    this.halting = d >= HICCUP;
    if (this.halting && !again) {
      this.shown = now;
      return true;
    }
    if (now >= this.opened) this.raw.add(d);
    const since = now - this.shown;
    if (since < (this.every - 0.5) * this.cadence) return false;
    if (now >= this.opened) this.drawn.add(since);
    this.shown = now;
    return true;
  }

  /**
   * After a picture: `work` is the time of the processor for it, `gpu` that of the graphics card as far as it is
   * known, ms. True when the resolution or the number of skiers has to change.
   */
  end(work: number, gpu = NaN): boolean {
    if (this.seen < this.opened) return false;
    this.works.add(work);
    if (gpu > 0) this.gpus.add(gpu);
    if (this.seen - this.opened < WINDOW || this.drawn.n < 4) return false;
    const changed = this.judge(this.seen);
    this.clear(this.seen);
    return changed;
  }

  /** The display alone sets the pace while nothing is drawn. */
  idle(): void {
    if (this.raw.n < 40) return;
    this.adopt(this.raw.at(0.5));
    this.clear(this.seen);
  }

  private adopt(ms: number): void {
    const rate = RATES.reduce((a, b) => (Math.abs(b - ms) < Math.abs(a - ms) ? b : a));
    if (Math.abs(rate - ms) > 0.1 * rate || rate === this.cadence) return;
    // What failed at a quicker pace may well hold at a slower one.
    if (rate > this.cadence) this.failed.fill(0);
    this.cadence = rate;
    this.divide();
    this.late = this.calm = this.slower = 0;
  }

  private divide(): void {
    this.every = this.lean && this.cadence < 10 ? Math.round(SIXTY / this.cadence) : 1;
  }

  /** Another display, or the same one in another mode. True when the resolution changes with it. */
  private follow(): boolean {
    const least = this.raw.at(0.1);
    if (least < 0.88 * this.cadence && this.raw.at(0.3) < 0.88 * this.cadence) {
      this.adopt(this.raw.at(0.2));
      return false;
    }
    // Regular but slow, and nothing that would explain it: the display itself has slowed down, as it does to save power.
    // A graphics card that cannot be asked counts as the reason until the smallest picture has not helped either.
    const steady = least > 1.4 * this.cadence && this.raw.at(0.9) < 1.15 * least;
    const idle = Math.max(this.work, this.gpu) < 0.7 * this.cadence && (this.gpus.n > 0 || this.step === LAST);
    this.slower = steady && idle ? this.slower + 1 : 0;
    if (this.slower < 3) return false;
    const { step } = this;
    this.adopt(this.raw.at(0.5));
    if (step === LAST) this.step = 0;
    return this.step !== step;
  }

  private judge(now: number): boolean {
    const { due, cadence } = this;
    this.work = this.works.at(0.5);
    this.gpu = this.gpus.at(0.5);
    const mean = this.drawn.mean();
    this.rate = 1000 / mean;
    const busy = Math.max(this.work, this.gpu);
    if (this.follow()) {
      this.changed = now;
      return true;
    }
    if (this.cadence !== cadence || this.slower > 0) return false;

    const over = mean / due;
    this.late = over > 1.04 || (over > 1.012 && busy > 0.97 * due) ? this.late + 1 : 0;
    this.calm = over < 1.03 && busy < 0.7 * due ? this.calm + 1 : 0;
    const since = now - this.changed;
    const young = now - this.born < SETTLING;
    if (this.late >= 2 && since >= (young ? QUICK : SLOW)) return this.down(now, over, due, young);
    if (this.calm >= CALM && since >= CALM * WINDOW) return this.up(now, busy / due);
    return false;
  }

  private down(now: number, over: number, due: number, young: boolean): boolean {
    this.late = 0;
    if (this.work > 0.75 * due && this.thin < CROWD.length - 1) this.thin++;
    else if (this.lean && this.every === 1 && this.cadence < 15 && this.step >= 3) {
      this.every = 2;
      this.failed.fill(0);
    }
    else if (this.step < LAST && !(this.work > due && this.gpu < 0.5 * due)) {
      this.failed[this.step]++;
      const far = Math.ceil(Math.log(over) / (-2 * Math.log(STEP)));
      this.step = Math.min(LAST, this.step + Math.max(1, Math.min(young ? 3 : 2, over > 1.35 ? far : 1)));
    } else return false;
    this.changed = now;
    return true;
  }

  private up(now: number, load: number): boolean {
    this.calm = 0;
    if (this.step > 0) {
      const n = this.failed[this.step - 1];
      if (n > 1 || (n === 1 && (now - this.changed < FORGIVE || load > 0.45))) return false;
      this.step--;
    } else if (this.thin > 0 && this.work < 0.4 * this.due && now - this.changed > FORGIVE) this.thin--;
    else return false;
    this.changed = now;
    return true;
  }
}
