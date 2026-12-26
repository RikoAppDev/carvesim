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
}

const COUNTDOWN = 5;

/** Timing, gate judging and ranking of one run. Times are interpolated inside the frame, so they do not depend on fps. */
export class Race {
  phase: RaceView['phase'] = 'countdown';
  time = 0;
  readonly path: Path;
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

  add(name: string, state: SkierState, player: boolean): void {
    this.runners.push({
      name,
      player,
      state,
      px: state.com.x,
      pz: state.com.z,
      gate: 0,
      s: 0,
      missed: 0,
      splits: [],
      time: null,
      out: false,
      topSpeed: 0,
    });
    this.view.racers = this.runners.length;
  }

  get started(): boolean {
    return this.phase !== 'countdown';
  }

  update(dt: number): void {
    if (this.phase === 'countdown') {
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
        r.px = r.state.com.x;
        r.pz = r.state.com.z;
      }
    } else {
      const t0 = this.time;
      this.time += dt;
      for (const r of this.runners) this.track(r, t0, dt);
    }
    if (this.splitView && (this.splitAge += dt) > 4) this.splitView = null;
    this.fillView();
  }

  private track(r: Runner, t0: number, dt: number): void {
    const x = r.state.com.x;
    const z = r.state.com.z;
    if (r.time === null && !r.out) {
      if (r.state.speed > r.topSpeed) r.topSpeed = r.state.speed;
      r.s = Math.max(r.s, this.path.project(x, z, r.s).s);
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
        r.splits.push(this.time);
        if (r.player) {
          const i = r.splits.length - 1;
          const ref = this.best?.[i] ?? this.leaderSplit(i, r);
          this.splitView = { index: i, delta: ref === null ? 0 : this.time - ref };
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
      if (r === p) continue;
      if (r.time !== null ? p.time === null || r.time < p.time : p.time === null && r.s > p.s) pos++;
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
      time: r.missed > 0 && r.player ? null : (r.time ?? (r.s > 30 ? (this.time * this.path.length) / r.s : null)),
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
