import type { SkierState } from '../core/types';
import type { RaceView, ResultRow } from '../core/ui';
import { crossGate, Path, type CourseSetup } from './gates';

export type RaceEvent = 'beep' | 'start' | 'gate' | 'miss' | 'split' | 'finish' | 'dsq';

interface Runner {
  name: string;
  player: boolean;
  state: SkierState;
  px: number;
  pz: number;
  /** Next gate index. */
  gate: number;
  s: number;
  missed: number;
  splits: number[];
  time: number | null;
  out: boolean;
  topSpeed: number;
  /** Start on the clock of the race, s; the times of a runner count from there. */
  start: number;
  /** Time at every `MARK` metres of the course, and how many of them are passed. */
  marks: Float32Array;
  passed: number;
}

export const COUNTDOWN = 5;
const MARK = 25;
/** Time between two starters, s: the first leaves while the player is still counted down. */
const INTERVAL = 0.95;

/** Start of opponent `i` out of `n` on the clock of the race: one after the other, the player follows the last one. */
export const startOf = (i: number, n: number): number => -INTERVAL * (n - i);

/**
 * The point that passes the gates. ICR 661.4.1 asks for the ski tips and both feet: in a turn the body leans over the
 * turning pole and may pass on its other side.
 */
function feet(s: SkierState, out: { x: number; z: number }): { x: number; z: number } {
  if (s.mode === 'crash' || s.mode === 'walk') {
    out.x = s.com.x;
    out.z = s.com.z;
  } else {
    out.x = (s.skis[0].pos.x + s.skis[1].pos.x) / 2;
    out.z = (s.skis[0].pos.z + s.skis[1].pos.z) / 2;
  }
  return out;
}

/** Timing, gate judging and ranking of one run. Times are interpolated inside the frame, so they do not depend on fps. */
export class Race {
  phase: RaceView['phase'] = 'countdown';
  time = 0;
  readonly path: Path;
  private readonly at = { x: 0, z: 0 };
  private countdown = COUNTDOWN;
  private readonly runners: Runner[] = [];
  private lastBeep = COUNTDOWN + 1;
  private splitView: RaceView['split'] = null;
  private splitAge = 0;
  private best: number[] | null;
  readonly view: RaceView;

  constructor(
    readonly setup: CourseSetup,
    private readonly emit: (e: RaceEvent, detail?: number) => void,
    private readonly bestKey: string,
  ) {
    this.path = new Path(setup.course.line);
    this.best = this.loadBest();
    this.view = {
      phase: 'countdown',
      countdown: COUNTDOWN,
      time: 0,
      gate: 0,
      gates: setup.gates.length,
      split: null,
      position: 1,
      racers: 1,
      section: setup.course.sections[0]?.name ?? '',
      missed: 0,
    };
  }

  add(name: string, state: SkierState, player: boolean, start = 0): void {
    const { x, z } = feet(state, this.at);
    this.runners.push({
      name,
      player,
      state,
      px: x,
      pz: z,
      gate: 0,
      s: 0,
      missed: 0,
      splits: [],
      time: null,
      out: false,
      topSpeed: 0,
      start,
      marks: new Float32Array(Math.ceil(this.path.length / MARK) + 2),
      passed: 0,
    });
    this.view.racers = this.runners.length;
  }

  /** Takes somebody out of the race who was hindered on the course. */
  retire(state: SkierState): void {
    const r = this.runners.find((q) => q.state === state);
    if (r && r.time === null) r.out = true;
  }

  get started(): boolean {
    return this.phase !== 'countdown';
  }

  /** Clock of the race, s: negative while the player is counted down. */
  get clock(): number {
    return this.phase === 'countdown' ? -this.countdown : this.time;
  }

  update(dt: number): void {
    if (this.phase === 'countdown') {
      const t0 = this.clock;
      this.countdown -= dt;
      const c = Math.ceil(this.countdown);
      if (c < this.lastBeep && c > 0 && c <= 3) this.emit('beep', c);
      this.lastBeep = c;
      if (this.countdown <= 0) {
        this.phase = 'running';
        this.time = 0;
        this.emit('start');
      }
      for (const r of this.runners) {
        if (t0 >= r.start) {
          this.track(r, t0, dt);
          continue;
        }
        const { x, z } = feet(r.state, this.at);
        r.px = x;
        r.pz = z;
      }
    } else {
      const t0 = this.time;
      this.time += dt;
      for (const r of this.runners) this.track(r, t0, dt);
    }
    if (this.splitView && (this.splitAge += dt) > 4) this.splitView = null;
    this.fillView();
  }

  private track(r: Runner, clock: number, dt: number): void {
    const { x, z } = feet(r.state, this.at);
    const t0 = clock - r.start;
    const now = t0 + dt;
    if (r.time === null && !r.out) {
      if (r.state.speed > r.topSpeed) r.topSpeed = r.state.speed;
      r.s = Math.max(r.s, this.path.project(x, z, r.s).s);
      while (r.passed * MARK <= r.s && r.passed < r.marks.length) r.marks[r.passed++] = now;
      // A skipped gate must not block the following ones, so a few gates ahead are watched too.
      for (let k = r.gate; k < Math.min(r.gate + 3, this.setup.gates.length); k++) {
        const g = this.setup.gates[k];
        const hit = crossGate(
          { x0: g.inner.x, z0: g.inner.z, x1: g.outer.x, z1: g.outer.z, dx: g.dx, dz: g.dz },
          r.px,
          r.pz,
          x,
          z,
        );
        if (!hit) continue;
        if (Math.hypot(x - g.inner.x, z - g.inner.z) > 40) continue;
        const skipped = k - r.gate;
        r.missed += skipped + (hit.inside ? 0 : 1);
        r.gate = k + 1;
        if (r.player) this.emit(hit.inside && skipped === 0 ? 'gate' : 'miss', k);
        break;
      }
      const splits = this.setup.splits;
      if (r.splits.length < splits.length && r.s >= splits[r.splits.length]) {
        r.splits.push(now);
        if (r.player) {
          const i = r.splits.length - 1;
          const ref = this.best?.[i] ?? this.leaderSplit(i, r);
          this.splitView = { index: i, delta: ref === null ? 0 : now - ref };
          this.splitAge = 0;
          this.emit('split', i);
        }
      }
      const f = this.setup.finish;
      const half = f.width / 2 + 6;
      const end = crossGate(
        { x0: f.x - f.dz * -half, z0: f.z + f.dx * -half, x1: f.x - f.dz * half, z1: f.z + f.dx * half, dx: f.dx, dz: f.dz },
        r.px,
        r.pz,
        x,
        z,
      );
      if (end?.inside && r.s > this.path.length - 60) {
        r.missed += this.setup.gates.length - r.gate;
        r.time = t0 + dt * end.t;
        if (r.player) this.finishPlayer(r);
      }
    }
    r.px = x;
    r.pz = z;
  }

  private finishPlayer(r: Runner): void {
    if (r.missed > 0) {
      this.phase = 'dsq';
      this.emit('dsq', r.missed);
      return;
    }
    this.phase = 'finished';
    const times = [...r.splits, r.time as number];
    if (!this.best || times[times.length - 1] < this.best[this.best.length - 1]) this.saveBest(times);
    this.emit('finish');
  }

  private leaderSplit(i: number, self: Runner): number | null {
    let t: number | null = null;
    for (const r of this.runners) {
      if (r !== self && r.splits.length > i && (t === null || r.splits[i] < t)) t = r.splits[i];
    }
    return t;
  }

  /** Time of a runner at a distance already reached, s. */
  private timeAt(r: Runner, s: number): number {
    const k = Math.min(r.passed - 1, Math.floor(s / MARK));
    if (k < 0) return 0;
    const a = r.marks[k];
    const known = k + 1 < r.passed;
    const b = known ? r.marks[k + 1] : (r.time ?? Math.max(a, this.clock - r.start));
    const length = known ? MARK : r.s - k * MARK;
    return length > 0.01 ? a + (b - a) * Math.min(1, (s - k * MARK) / length) : a;
  }

  /** Whether `r` is faster than `p` up to where both have come. */
  private faster(r: Runner, p: Runner): boolean {
    if (r.out) return false;
    if (p.time !== null) return r.time !== null && r.time < p.time;
    const s = Math.min(r.s, p.s);
    return this.timeAt(r, s) < this.timeAt(p, s);
  }

  private fillView(): void {
    const v = this.view;
    const p = this.runners.find((r) => r.player);
    v.phase = this.phase;
    v.countdown = Math.max(0, Math.ceil(this.countdown));
    v.time = p?.time ?? this.time;
    v.split = this.splitView;
    if (!p) return;
    v.gate = p.gate;
    v.missed = p.missed;
    let pos = 1;
    for (const r of this.runners) {
      if (r !== p && this.faster(r, p)) pos++;
    }
    v.position = pos;
    let name = v.section;
    for (const s of this.setup.course.sections) if (s.at <= p.s) name = s.name;
    v.section = name;
  }

  /** Final table. Racers still on the course get an estimate from their pace. */
  results(): ResultRow[] {
    const rows = this.runners.map((r) => ({
      rank: 0,
      name: r.name,
      time: r.out || (r.missed > 0 && r.player) ? null : (r.time ?? (r.s > 30 ? ((this.time - r.start) * this.path.length) / r.s : null)),
      gap: 0,
      topSpeed: r.topSpeed,
      player: r.player,
    }));
    rows.sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity));
    rows.forEach((r, i) => {
      r.rank = i + 1;
      r.gap = r.time !== null && rows[0].time !== null ? r.time - rows[0].time : 0;
    });
    return rows;
  }

  private loadBest(): number[] | null {
    try {
      const v = JSON.parse(localStorage.getItem(this.bestKey) ?? 'null') as unknown;
      return Array.isArray(v) && v.length === this.setup.splits.length + 1 ? (v as number[]) : null;
    } catch {
      return null;
    }
  }

  private saveBest(times: number[]): void {
    this.best = times;
    try {
      localStorage.setItem(this.bestKey, JSON.stringify(times));
    } catch {
      /* private browsing: the best time just is not kept */
    }
  }
}
