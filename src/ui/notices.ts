/**
 * danger: act now or lose something; race: a gate, the finish; rule: a rule was broken; info: good to know;
 * place: a sign that is read once in passing.
 */
export type NoticeKind = 'danger' | 'race' | 'rule' | 'info' | 'place';
export type NoticeTone = 'info' | 'good' | 'bad';

export interface Notice {
  /** The same key is the same message, whatever numbers it carries. */
  key: string;
  text: string;
  kind: NoticeKind;
  tone: NoticeTone;
  /** What stands in front of the text: an icon, or the disc of a piste as `disc:<grade>:<number>`. */
  mark?: string;
}

/** Something that is true for a while: a hint, a request, the present step of a lesson. It goes when it is no longer true. */
export interface Standing {
  text: string;
  /** ask: has to be done at once; hint: helps; step: what a lesson is at. */
  kind: 'ask' | 'hint' | 'step';
  mark?: string;
  /** Seconds for which it is shown; without it, for as long as it stands. */
  for?: number;
  /** It has just been done. */
  done?: boolean;
}

/** What is on the line now. */
export interface Shown {
  text: string;
  kind: NoticeKind | Standing['kind'];
  tone: NoticeTone;
  mark: string;
  done: boolean;
}

const RANK: Record<Shown['kind'], number> = { danger: 5, ask: 4, race: 3, rule: 2, info: 1, place: 1, hint: 0, step: -1 };
/** Seconds for which a message still makes sense while it waits. */
const STALE: Record<NoticeKind, number> = { danger: 4, race: 1.5, rule: 2, info: 20, place: 4 };
/** Seconds for which the same message is not repeated. */
const QUIET: Record<NoticeKind, number> = { danger: 4, race: 0, rule: 30, info: 10, place: 20 };
/** Time to read a line: to find it, and for every letter; nobody looks away from the slope for longer than the last, s. */
const FIND = 1.1;
const LETTER = 0.045;
export const LONGEST = 2.5;
/** What was read for this long does not come back after something more important, s. */
const READ = 1;
/** Pause between two messages, so that the second is seen as a new one, s. */
const GAP = 0.2;
/** Above this speed nobody reads what can wait, m/s. */
export const FAST = 30 / 3.6;

interface Waiting {
  n: Notice;
  age: number;
}

/** One message at a time on one line, the most important first. Knows nothing of the page. */
export class Notices {
  /** What to draw; a new object whenever it changes, null for nothing. */
  shown: Shown | null = null;
  private readonly waiting: Waiting[] = [];
  private readonly standing = new Map<string, Standing & { age: number }>();
  private readonly last = new Map<string, number>();
  private now: Notice | null = null;
  private left = 0;
  private read = 0;
  private gap = 0;
  private time = 0;
  /** The standing one that is drawn. */
  private held: Standing | null = null;

  say(n: Notice): void {
    if (this.now?.key === n.key) return;
    const said = this.last.get(n.key);
    if (said !== undefined && this.time - said < QUIET[n.kind]) return;
    const i = this.waiting.findIndex((w) => w.n.key === n.key || (n.kind === 'race' && w.n.kind === 'race'));
    if (i >= 0) this.waiting.splice(i, 1);
    this.waiting.push({ n, age: 0 });
  }

  /** Whether `n` takes the line from `now`: what is more important does, and in a race the newest. */
  private beats(n: Notice, now: Notice): boolean {
    return RANK[n.kind] > RANK[now.kind] || (n.kind === 'race' && now.kind === 'race');
  }

  /** A hint that stands under a name until it is taken back with null. The same text again changes nothing. */
  hold(name: string, s: Standing | null): void {
    const old = this.standing.get(name);
    if (!s) this.standing.delete(name);
    else if (old?.text !== s.text || old.kind !== s.kind || !!old.done !== !!s.done) {
      /* The newest of equals is shown, and the map keeps the order. */
      this.standing.delete(name);
      this.standing.set(name, { ...s, age: 0 });
    }
  }

  clear(): void {
    this.waiting.length = 0;
    this.standing.clear();
    this.last.clear();
    this.now = this.held = this.shown = null;
    this.gap = 0;
  }

  /** One frame. `quiet`: something larger stands in this place, nothing may be shown. */
  update(dt: number, speed: number, quiet = false): Shown | null {
    this.time += dt;
    this.gap -= dt;
    if (this.now) {
      this.read += dt;
      if ((this.left -= dt) <= 0) this.end();
    }
    for (let i = this.waiting.length - 1; i >= 0; i--) {
      const w = this.waiting[i];
      if ((w.age += dt) > STALE[w.n.kind]) this.waiting.splice(i, 1);
    }
    if (quiet) {
      this.now = this.held = this.shown = null;
      return null;
    }
    if (this.waiting.length) this.next(speed);
    this.stand(dt);
    return this.shown;
  }

  private next(speed: number): void {
    let best = -1;
    for (let i = 0; i < this.waiting.length; i++) {
      const { n } = this.waiting[i];
      if (n.kind === 'info' && speed > FAST) continue;
      if (best < 0 || this.beats(n, this.waiting[best].n)) best = i;
    }
    if (best < 0) return;
    const { n } = this.waiting[best];
    const { now } = this;
    if (now ? !this.beats(n, now) : this.gap > 0) return;
    this.waiting.splice(best, 1);
    if (now && this.read < READ && now.kind !== n.kind) this.waiting.push({ n: now, age: 0 });
    else if (now) this.last.set(now.key, this.time);
    this.now = n;
    this.read = 0;
    this.left = Math.min(LONGEST, FIND + LETTER * n.text.length);
    this.held = null;
    this.shown = { text: n.text, kind: n.kind, tone: n.tone, mark: n.mark ?? '', done: false };
  }

  private end(): void {
    this.last.set(this.now!.key, this.time);
    this.now = this.shown = null;
    this.gap = GAP;
  }

  /** Whatever stands fills the line while no message needs it; a request pushes everything but a danger aside. */
  private stand(dt: number): void {
    let best: (Standing & { age: number }) | null = null;
    for (const s of this.standing.values()) {
      if (s.for !== undefined && s.age >= s.for) continue;
      if (!best || RANK[s.kind] >= RANK[best.kind]) best = s;
    }
    if (best && this.now && RANK[best.kind] <= RANK[this.now.kind]) return;
    if (best && this.now) {
      this.last.set(this.now.key, this.time);
      this.now = null;
    }
    if (this.now) return;
    if (best) best.age += dt;
    if (best === this.held) return;
    this.held = best;
    this.shown = best && { text: best.text, kind: best.kind, tone: best.done ? 'good' : 'info', mark: best.mark ?? '', done: !!best.done };
  }
}
