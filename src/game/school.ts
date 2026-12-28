import type { ControlInput, ResortMeta, SkierState, TerrainSampler } from '../core/types';
import type { LessonView } from '../core/ui';
import { centred } from '../core/stance';
import { FAULTS, type FaultId, type Lesson, type LessonCondition } from '../ui/lessons';

const DEG = 180 / Math.PI;

interface Turn {
  /** +1 right, -1 left. */
  dir: number;
  /** Heading change so far, degrees. */
  angle: number;
  time: number;
  skid: number;
  outside: number;
  wedgeMin: number;
  wedgeMax: number;
  tuckMin: number;
  edgeMax: number;
  peakG: number;
}

/** Numbers derived from the physics state once per frame, shared by conditions and faults. */
interface Sense {
  flex: number;
  share: number;
  outside: number;
  edge: number;
  turning: boolean;
  dheading: number;
  /** Angle of the skis to the fall line, 0..90 degrees. */
  across: number;
}

interface StepState {
  hold: number;
  count: number;
  dist: number;
  flag: number;
  aux: number;
  t: number;
  lastDir: number;
  seen: Turn | null;
}

const newStep = (): StepState => ({ hold: 0, count: 0, dist: 0, flag: 0, aux: 0, t: 0, lastDir: 0, seen: null });
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class School {
  readonly view: LessonView;
  done = false;
  private step = 0;
  private st = newStep();
  private turn: Turn | null = null;
  /** Turn that ended this frame. */
  private ended: Turn | null = null;
  private prevCourse = NaN;
  private prevMode = 'idle';
  private airTime = 0;
  private jumped = false;
  private sinceLanding = 99;
  private landingFlex = 0;
  private landingPeak = 0;
  private flexMin = 1;
  private flexMax = 0;
  private readonly faultT = new Map<FaultId, number>();
  private tipHold = 0;
  private goodAt = 0;
  private faultCount = 0;
  private crashes = 0;
  private readonly s: Sense = { flex: 0, share: 0.5, outside: 0.5, edge: 0, turning: false, dheading: 0, across: 0 };
  private readonly n = { h: 0, nx: 0, ny: 1, nz: 0 };

  constructor(
    private readonly lesson: Lesson,
    index: number,
    private readonly lang: 'sk' | 'en',
    private readonly terrain: TerrainSampler,
    byBody = false,
  ) {
    this.view = {
      index,
      title: lesson.title[lang],
      goal: lesson.goal[lang],
      steps: lesson.steps.map((s) => ({ text: s.text[lang], done: false })),
      tip: (byBody ? lesson.body[0] : lesson.why)[lang],
      tone: 'info',
      progress: 0,
    };
    this.tipHold = 7;
  }

  get stars(): number {
    return Math.max(1, 3 - (this.crashes > 0 ? 1 : 0) - (this.faultCount > 8 ? 1 : 0));
  }

  /** Returns true in the frame in which a step was completed. */
  update(st: SkierState, input: ControlInput, dt: number): boolean {
    this.sense(st, dt);
    if (st.mode === 'crash' && this.prevMode !== 'crash') {
      this.crashes++;
      this.st = newStep();
      this.turn = null;
    }
    if (st.mode === 'air') {
      this.airTime = st.airTime;
      if (this.prevMode !== 'air') this.jumped = input.jump || this.jumped;
    }
    if (input.jump) this.jumped = true;
    if (st.mode === 'ski' && this.prevMode === 'air') {
      this.sinceLanding = 0;
      this.landingFlex = this.s.flex;
      this.landingPeak = 0;
    }
    this.sinceLanding += dt;
    if (this.sinceLanding < 0.4) this.landingPeak = Math.max(this.landingPeak, st.g);

    let hit = false;
    if (!this.done && st.mode !== 'crash') {
      const step = this.lesson.steps[this.step];
      const p = this.check(step.condition, step.params, st, dt);
      this.view.progress = Math.max(0, Math.min(1, p));
      if (p >= 1) {
        this.view.steps[this.step].done = true;
        this.step++;
        this.st = newStep();
        this.view.progress = 0;
        hit = true;
        if (this.step >= this.lesson.steps.length) {
          this.done = true;
          this.step = this.lesson.steps.length - 1;
        }
      }
    }
    this.coach(st, dt, hit);
    if (st.mode === 'ski' && this.sinceLanding > 0.6) this.jumped = input.jump;
    this.prevMode = st.mode;
    this.ended = null;
    return hit;
  }

  private sense(st: SkierState, dt: number): void {
    const s = this.s;
    const l = st.skis[0].load;
    const r = st.skis[1].load;
    const sum = l + r;
    s.flex = (st.flexion[0] + st.flexion[1]) / 2;
    s.share = sum > 50 ? l / sum : 0.5;
    s.outside = st.curvature > 0 ? s.share : 1 - s.share;
    s.edge = Math.abs(l > r ? st.skis[0].edge : st.skis[1].edge) * DEG;
    s.turning = Math.abs(st.curvature) > 0.012 && st.speed > 1;

    this.terrain.surface(st.com.x, st.com.z, this.n);
    const fall = Math.atan2(this.n.nx, -this.n.nz);
    const a = Math.abs(wrap(st.heading - fall));
    s.across = Math.min(a, Math.PI - a) * DEG;

    const course = st.speed > 0.7 ? Math.atan2(st.vel.x, -st.vel.z) : NaN;
    s.dheading = Number.isNaN(course) || Number.isNaN(this.prevCourse) ? 0 : wrap(course - this.prevCourse) * DEG;
    this.prevCourse = course;

    const dir = s.turning ? Math.sign(st.curvature) : 0;
    const t = this.turn;
    if (t && (st.speed < 0.7 || (dir !== 0 && dir !== t.dir))) {
      this.ended = t;
      this.turn = null;
    }
    if (!this.turn && dir !== 0) {
      this.turn = { dir, angle: 0, time: 0, skid: 0, outside: 0, wedgeMin: 1, wedgeMax: 0, tuckMin: 1, edgeMax: 0, peakG: 0 };
    }
    const c = this.turn;
    if (c && dir === c.dir) {
      c.angle += Math.abs(s.dheading);
      c.time += dt;
      const k = dt / c.time;
      c.skid += (st.skid - c.skid) * k;
      c.outside += (s.outside - c.outside) * k;
      c.wedgeMin = Math.min(c.wedgeMin, st.wedge);
      c.wedgeMax = Math.max(c.wedgeMax, st.wedge);
      c.tuckMin = Math.min(c.tuckMin, st.tuck);
      c.edgeMax = Math.max(c.edgeMax, s.edge);
      c.peakG = Math.max(c.peakG, st.g);
    }
  }

  /** Counts alternating turns that satisfy `ok`; a turn counts as soon as it is wide enough. */
  private linked(angle: number, ok: (t: Turn) => boolean, alternate = true): number {
    const q = this.st;
    const t = this.turn;
    if (t && t !== q.seen && t.angle >= angle) {
      q.seen = t;
      if (!ok(t)) q.count = 0;
      else if (alternate && t.dir === q.lastDir) q.count = 1;
      else q.count++;
      q.lastDir = t.dir;
    }
    return q.count;
  }

  /** Progress 0..1 of the current step. */
  private check(c: LessonCondition, p: Readonly<Record<string, number>>, st: SkierState, dt: number): number {
    const s = this.s;
    const q = this.st;
    const v = st.speed;
    const hold = (ok: boolean, need: number, decay = 1.5) => {
      q.hold = ok ? q.hold + dt : Math.max(0, q.hold - dt * decay);
      return q.hold / need;
    };
    const t = this.turn;
    switch (c) {
      case 'stance_hold':
        return hold(v > 1 && st.foreAft >= p.min && st.foreAft <= p.max && s.flex >= 0.12 && s.flex <= 0.55, p.hold);
      case 'flex_cycles':
        if (v > 1 && s.flex > p.deep) q.flag = 1;
        if (q.flag && s.flex < p.tall) {
          q.flag = 0;
          q.count++;
        }
        return q.count / p.count;
      case 'straight_glide': {
        const ok = Math.abs(st.curvature) < 0.02 && Math.abs(s.share - 0.5) <= p.balance;
        q.t = ok ? 0 : q.t + dt;
        // Short disturbances do not reset the distance.
        q.dist = q.t > 0.6 ? 0 : q.dist + (ok ? v * dt : 0);
        return q.dist / p.distance;
      }
      case 'wedge_hold':
        // A full wedge stops within two seconds on these slopes, so the time counts in total.
        if (v > 1 && st.wedge >= p.wedge) q.hold += dt;
        return q.hold / p.hold;
      case 'wedge_speed_control':
        if (v >= p.min && v <= p.max && st.wedge >= 0.3) q.dist += v * dt;
        else if (v > p.max * 1.35) q.dist = 0;
        return q.dist / p.distance;
      case 'wedge_stop':
        if (v >= p.from) q.flag = 1;
        if (q.flag && st.wedge < 0.35 && v < p.from * 0.8 && v > 0.6) q.flag = 0;
        if (q.flag && v < 0.3) {
          q.flag = 0;
          q.count++;
        }
        return q.count / p.count;
      case 'wedge_turn_left':
      case 'wedge_turn_right': {
        const dir = c === 'wedge_turn_left' ? -1 : 1;
        return t && t.dir === dir && t.wedgeMax >= 0.3 ? t.angle / p.turn : 0;
      }
      case 'wedge_turns_linked':
        if (v > p.max * 1.15) q.count = 0;
        return this.linked(p.turn, (k) => k.wedgeMax >= 0.3 && k.outside >= p.share) / p.count;
      case 'sideslip': {
        const ok = s.across >= 62 && Math.max(st.skis[0].slip, st.skis[1].slip) > 0.3 && st.vel.y < 0;
        q.t = ok ? 0 : q.t + dt;
        if (q.t > 1.2) q.dist = 0;
        if (ok) q.dist += v * dt;
        return q.dist / p.distance;
      }
      case 'hockey_stop_left':
      case 'hockey_stop_right': {
        const dir = c === 'hockey_stop_left' ? -1 : 1;
        if (v >= p.from) {
          q.t = 0;
          q.flag = 1;
          q.aux = 0;
        } else q.t += dt;
        const travel = Math.atan2(st.vel.x, -st.vel.z);
        if (v > 0.8) {
          const off = wrap(st.heading - travel) * DEG * dir;
          if (off > 45) q.aux = 1;
          else if (off < -45) q.aux = 0;
        }
        if (st.wedge > 0.35) q.flag = 0;
        return q.flag && q.aux && v < 0.5 && q.t <= p.time ? 1 : q.flag && q.aux ? 0.5 : 0;
      }
      case 'parallel_turn': {
        const ok = t && t.angle >= p.turn && t.wedgeMax <= p.wedge + 0.03;
        if (ok) q.flag |= t.dir > 0 ? 1 : 2;
        return ((q.flag & 1) + (q.flag >> 1)) / 2;
      }
      case 'outside_ski_turns':
        if (t && t !== q.seen && t.angle >= p.turn) {
          q.seen = t;
          if (t.outside >= p.share) q.count++;
        }
        return q.count / p.count;
      case 'parallel_turns_linked':
        if (v < 0.7) q.count = 0;
        return this.linked(p.turn, (k) => k.wedgeMax <= 0.18) / p.count;
      case 'edge_hold':
        q.hold = s.edge >= p.edge && s.turning ? q.hold + dt : 0;
        return q.hold / p.hold;
      case 'carved_turn':
        return t && t.skid <= p.skid ? t.angle / p.turn : 0;
      case 'carved_turns_linked':
        if (v < 0.7) q.count = 0;
        return this.linked(p.turn, (k) => k.skid <= p.skid && k.peakG >= p.g) / p.count;
      case 'tuck_hold':
        return hold(st.tuck >= p.tuck && v > 3, p.hold);
      case 'tuck_speed':
        return st.tuck >= 0.7 ? v / p.speed : 0;
      case 'tuck_turn':
        return t && t.tuckMin >= p.tuck && t.skid <= p.skid ? t.angle / p.turn : 0;
      case 'brake_from_speed':
        if (v >= p.from) q.flag = 1;
        return q.flag ? (v < 0.5 ? 1 : 0.5 * (1 - v / Math.max(p.from, v))) : 0;
      case 'absorb_bumps': {
        // A roller shows as one deep-tall-deep cycle of the legs without losing contact.
        if (v < 6 || this.airTime > 0.15) {
          q.flag = 0;
          this.airTime = 0;
          this.flexMin = this.flexMax = s.flex;
        }
        this.flexMin = Math.min(this.flexMin, s.flex);
        this.flexMax = Math.max(this.flexMax, s.flex);
        if (this.flexMax - this.flexMin >= 0.3) {
          q.count++;
          this.flexMin = this.flexMax = s.flex;
        }
        return q.count / p.count;
      }
      case 'jump_airtime':
        if (this.sinceLanding < 0.5 && this.jumped && this.airTime >= p.air) q.flag = 1;
        return q.flag && this.sinceLanding > 0.4 ? 1 : 0;
      case 'landing_clean':
        if (this.sinceLanding < 0.4 && this.airTime > 0.25 && s.flex >= p.flex) q.flag = 1;
        if (this.sinceLanding < 0.4 && Math.abs(st.foreAft) > p.balance * 1.5) q.flag = 0;
        return q.flag && this.sinceLanding >= 0.4 && this.sinceLanding < 0.8 ? 1 : 0;
      case 'jumps_series':
        if (this.sinceLanding < dt * 1.5 && this.airTime >= p.air) q.count++;
        return q.count / p.count;
    }
  }

  private coach(st: SkierState, dt: number, completed: boolean): void {
    this.tipHold -= dt;
    const L = this.lang;
    if (completed) {
      this.goodAt = (this.goodAt + 1) % this.lesson.good.length;
      this.view.tip = this.lesson.good[this.goodAt][L];
      this.view.tone = 'good';
      this.tipHold = 3.5;
      return;
    }
    if (st.mode !== 'ski') return;
    let found: FaultId | null = null;
    for (const f of this.lesson.faults) {
      const [on, need] = this.fault(f, st);
      const t = on ? (this.faultT.get(f) ?? 0) + dt : 0;
      this.faultT.set(f, t);
      if (!found && t > need) found = f;
    }
    if (this.tipHold > 0) return;
    if (found) {
      const text = FAULTS[found].say[L];
      if (this.view.tip !== text) this.faultCount++;
      this.view.tip = text;
      this.view.tone = 'fix';
      this.tipHold = 2.6;
    } else if (this.view.tone === 'fix' || (this.view.tone === 'good' && this.tipHold < -4)) {
      this.view.tip = this.view.progress > 0.15 ? this.lesson.good[this.goodAt][L] : this.lesson.goal[L];
      this.view.tone = this.view.progress > 0.15 ? 'good' : 'info';
    }
  }

  /** Whether a fault is present now, and for how long it must last to be reported, s. */
  private fault(f: FaultId, st: SkierState): [boolean, number] {
    const s = this.s;
    const v = st.speed;
    const cond = this.lesson.steps[this.step].condition;
    const wedgeStep = cond.startsWith('wedge');
    switch (f) {
      case 'weight_back':
        return [centred(st) < -0.08 && v > 1.5, 0.7];
      case 'weight_forward':
        return [centred(st) > 0.16 && v > 1.5, 0.7];
      case 'legs_stiff':
        return [s.flex < 0.1 && v > 3, 1.5];
      case 'too_fast':
        return [v > (this.lesson.id.startsWith('wedge') ? 7 : 14), 0.8];
      case 'wedge_narrow':
        return [wedgeStep && st.wedge < 0.3 && v > 2.5, 1.2];
      case 'wedge_uneven':
        return [st.wedge >= 0.3 && Math.abs(st.curvature) < 0.02 && Math.abs(s.share - 0.5) > 0.15, 0.8];
      case 'inside_ski':
        return [s.turning && v > 2 && s.outside < 0.5, 0.5];
      case 'edge_flat':
        return [Math.abs(st.curvature) > 0.02 && s.edge < 12 && v > 3, 0.6];
      case 'edge_catch':
        return [s.across > 60 && s.edge < 3 && Math.max(st.skis[0].slip, st.skis[1].slip) > 0.4, 0.3];
      case 'skidding':
        return [s.turning && st.skid > 0.55 && v > 4, 0.6];
      case 'wedge_in_turn':
        return [s.turning && st.wedge > 0.2, 0.4];
      case 'over_rotated':
        return [s.turning && v > 3 && st.counter * Math.sign(st.curvature) * DEG > 5, 0.5];
      case 'lean_inside':
        return [Math.abs(st.lean) * DEG > 25 && Math.abs(st.angulation) * DEG < 5, 0.5];
      case 'tuck_open':
        return [cond.startsWith('tuck') && st.tuck < 0.6 && v > 5, 1];
      case 'tuck_unstable':
        return [st.tuck >= 0.6 && Math.abs(st.curvature) < 0.01 && Math.abs(s.share - 0.5) > 0.2, 0.7];
      case 'landing_stiff':
        return [this.sinceLanding < 0.5 && this.landingPeak > 3.5 && s.flex - this.landingFlex < 0.2, 0.1];
      case 'air_pitch':
        return [false, 1];
    }
  }
}

/** Start of the longest groomed stretch whose slope stays inside the wanted range, or null. */
export function findSlope(
  meta: ResortMeta,
  terrain: TerrainSampler,
  range: readonly [number, number],
): { x: number; z: number; heading: number; length: number } | null {
  let best: { x: number; z: number; heading: number; length: number } | null = null;
  let bestScore = 0;
  const n = { h: 0, nx: 0, ny: 1, nz: 0 };
  for (const p of meta.pistes) {
    if (!p.groomed || p.width < 18) continue;
    const l = p.line;
    let from = 0;
    let len = 0;
    const flush = (to: number) => {
      const width = Math.min(1.4, p.width / 30);
      const score = Math.min(len, 700) * width;
      if (len > 120 && score > bestScore) {
        const k = Math.min(from + 8, to);
        bestScore = score;
        best = { x: l[from], z: l[from + 1], heading: Math.atan2(l[k] - l[from], -(l[k + 1] - l[from + 1])), length: len };
      }
    };
    for (let i = 0; i + 7 < l.length; i += 2) {
      const d = Math.hypot(l[i + 6] - l[i], l[i + 7] - l[i + 1]);
      const deg = Math.atan2(terrain.height(l[i], l[i + 1]) - terrain.height(l[i + 6], l[i + 7]), d) * DEG;
      // The surface itself must be gentle too: a flat traverse across a steep face is no place to learn.
      terrain.surface(l[i], l[i + 1], n);
      const steep = Math.acos(Math.min(1, n.ny)) * DEG;
      if (deg >= range[0] && deg <= range[1] && steep <= range[1] + 1.5) {
        if (len === 0) from = i;
        len += Math.hypot(l[i + 2] - l[i], l[i + 3] - l[i + 1]);
      } else if (len > 0) {
        flush(i);
        len = 0;
      }
    }
    if (len > 0) flush(l.length - 2);
  }
  return best;
}
