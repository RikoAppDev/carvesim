import { SEG_STRIDE, type SkierState, type SurfaceSample, type TerrainSampler } from '../core/types';
import { curve, GateMap, rate, spline, type TurningPole } from './gateline';
import { DEFAULT_PARAMS, G, SKIS } from './params';
import { SkiProfile } from './ski';
import type { Flow } from './skier';
import { Stroke } from './stroke';

/*
 * One run through a slalom or giant slalom, solved before it is skied.
 *
 * Path: way of the feet from `GateMap`. Speed: gravity along the path, friction, air drag and pushing at the start,
 * held back turn by turn by a drift so far that neither the force of the snow nor the change from edge to edge gets
 * larger than the ski and the skier can do. Body: the centre of mass is an inverted pendulum over the point of
 * pressure; its equation c'' = g + l (c - q), solved as a boundary value problem over the whole run, gives the one motion
 * that stays balanced all the time. Edges, legs, loads and the direction of the skis follow from the forces.
 */

export type GateSki = 'slalom' | 'giant';

export interface GateRacer {
  ski: GateSki;
  /** 0..1 */
  skill: number;
  seed: number;
  /** Place at the start and behind the finish, to the right of the course line, m. */
  start: number;
  finish: number;
  /** Way from the finish line to the place where they come to rest, m. */
  out: number;
  /** Who started before, solved before this one as well, and how much earlier, s. */
  ahead?: GateRun;
  lead?: number;
}

/**
 * Lateral force of the snow over the mass that the race skis of the simulation hold for 0.4 s, m/s2, by speed in m/s.
 * Measured with `tools/physics/run.mjs grip` on 16 degrees, the mean of the courses; the hardness of a groomed piste
 * makes less than 6 % difference.
 */
const HOLD: Record<GateSki, readonly (readonly [number, number])[]> = {
  slalom: [[0, 5.6], [2.8, 5.7], [4.2, 7.5], [5.6, 11.2], [6.9, 13.3], [8.3, 15.4], [9.2, 15.1], [10, 20.5], [30, 20.5]],
  giant: [[0, 5.6], [2.8, 5.7], [4.2, 7.5], [6.9, 13.3], [9.7, 14.9], [11.1, 17.5], [12.5, 18.7], [13.9, 19], [15.3, 20.1], [30, 20.5]],
};
/** Rate of the lean in a change from edge to edge at that force, rad/s, measured in the same way. */
export const ROLL: Record<GateSki, number> = { slalom: 2.9, giant: 2.4 };

export function holds(ski: GateSki, speed: number): number {
  const t = HOLD[ski];
  let i = 1;
  while (i < t.length - 1 && speed > t[i][0]) i++;
  const [a, p] = t[i - 1], [b, q] = t[i];
  return p + (q - p) * Math.min(1, (speed - a) / (b - a));
}

/** Middle of the boots and centre of mass in plan. */
export interface Place {
  x: number;
  z: number;
  bx: number;
  bz: number;
}

interface Style {
  /** Legs from the body to the outer foot in the change of edges and in the middle of a turn, m. */
  low: number;
  long: number;
  /** Middle of the boots to the turning pole, m: least, and what a weaker racer adds. */
  clear: readonly [number, number];
  cda: number;
  tuck: number;
  /** Speed from which the skis hold nearly all they can, m/s. */
  brisk: number;
  /** Bend of the ski against that of a rigid cut, and how deep a load of 1000 N presses the edge into the snow, m. */
  bend: number;
  bite: number;
}
const STYLE: Record<GateSki, Style> = {
  slalom: { low: 0.9, long: 1.09, clear: [0.34, 0.12], cda: 0.42, tuck: 0.1, brisk: 10, bend: 0.85, bite: 0.0075 },
  giant: { low: 0.92, long: 1.1, clear: [0.55, 0.2], cda: 0.36, tuck: 0.2, brisk: 13, bend: 1.55, bite: 0.014 },
};

/** Way that goes on behind the last place of rest, m. */
const SPARE = 12;
/** Least share of the weight on the skis over a crest: these runs never leave the snow, so a racer has to come slower. */
const LIGHT = 0.35;
/** Step of the solution in time, s. */
const TAU = 1 / 40;
/** Samples after everybody has come to rest. */
const REST = 60;
/** Weight of the change of the curvature against the curvature in the way, as a share of the distance of the gates. */
const SOFT = 0.45;
const PASSES = 6;
const AIR = 1.0;
const MU = 0.034;
/** What an edge that cuts the snow adds to the friction, per unit of lateral force over weight. */
const CUT = 0.035;
/** Largest share of the hold that a finished run may use. */
const SAFE = 0.96;
/** No turn is planned slower, m/s: below this speed an edge holds so little that braking more would not help. */
const LEAST = 6.2;
/** Longer time per unit of skill, and what two racers differ by at least, as shares. */
const PACE = 0.115;
const STEP = 0.004;
/** Racers push harder than people on their way to the lift. */
const RACE = 1.8;
/** Most that a push with both poles accelerates, m/s2. */
const PUSH = 5;
/** Share of the crouch of a hard push, of which a racer in the start shows less. */
const CROUCH = 0.5;
/** Largest mean deceleration by a drift over one turn, and the time in which the skis turn across behind the finish. */
const DRIFT = 5.5;
/** Time that the skis take to come across into a drift and back, s. */
const PIVOT = 0.09;
/** Time over which the height of the body follows the ground, s; the legs take up what is quicker. */
const CALM = 0.1;
/** Time by which somebody with the better start place stays behind the one ahead, and until when, s; then skill keeps them apart. */
const KEEP = 0.65;
const SORTED = 20;
const LEG_MAX = 1.07;
const LEG_MIN = 0.47;

const sat = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (v: number) => {
  const t = sat(v);
  return t * t * (3 - 2 * t);
};
const mix = (a: ArrayLike<number>, i: number, f: number, last: number) => a[i] + (a[i < last ? i + 1 : last] - a[i]) * f;

/** Arrays that a solution needs only while it is being found; runs are solved one after the other and share them. */
const scratch: Float64Array[] = [];
function spare(i: number, n: number): Float64Array {
  const a = scratch[i];
  return a && a.length >= n ? a : (scratch[i] = new Float64Array(Math.ceil(n * 1.25)));
}

function dice(seed: number): () => number {
  let a = (seed * 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** What the course is to every racer: poles and the shape of the turns; made once per race. */
export function gateMap(line: ArrayLike<number>, gates: readonly TurningPole[], ski: GateSki, out: number): GateMap {
  const m = gates.length, [least, more] = STYLE[ski].clear;
  return new GateMap(line, gates, out + SPARE, { clear: new Float64Array(m).fill(least + 0.5 * more), early: new Float64Array(m).fill(0.03) }, SOFT);
}

export class GateRun {
  /** Length of the run until the racer stands, and time at the finish line, s. */
  time = 0;
  finish = 0;
  /** Samples in steps of TAU. */
  private count = 0;

  /* Way of the feet over the distance; x, y, z and dir as coefficients of a spline. */
  private readonly n: number;
  private readonly x: Float64Array;
  private readonly z: Float64Array;
  private readonly y: Float64Array;
  private readonly nx: Float64Array;
  private readonly ny: Float64Array;
  private readonly nz: Float64Array;
  /** Distance to the next point, direction (unwrapped), curvature to the right. */
  private readonly ds: Float64Array;
  private readonly dir: Float64Array;
  /** Pull of gravity along the way, m/s2, and rise per metre. */
  private readonly fall: Float64Array;
  private readonly rise: Float64Array;
  private readonly k: Float64Array;

  /* The run over time. */
  private px = new Float64Array(0);
  private py = new Float64Array(0);
  private pz = new Float64Array(0);
  private cx = new Float64Array(0);
  private cy = new Float64Array(0);
  private cz = new Float64Array(0);
  private mx = new Float64Array(0);
  private my = new Float64Array(0);
  private mz = new Float64Array(0);
  /** Direction of the path, of the skis, edge, load of the right ski, l of the pendulum, curvature, trunk; lean across the path and across the skis. */
  private way = new Float64Array(0);
  private head = new Float64Array(0);
  private edge = new Float64Array(0);
  private share = new Float64Array(0);
  private pull = new Float64Array(0);
  private kt = new Float64Array(0);
  private body = new Float64Array(0);
  private lean = new Float64Array(0);
  private tilt = new Float64Array(0);
  /** Samples in use. */
  private size = 0;
  /** Speed, deceleration by the drift; phase and pressure of double poling and what it changes in the length of the legs. */
  private sp = new Float64Array(2048);
  private slow = new Float64Array(2048);
  private phase = new Float64Array(2048);
  private press = new Float64Array(2048);
  private lift = new Float64Array(2048);

  /** Pendulum, pressure, lean and height over the way, from which the next round starts. */
  private readonly w0: Float64Array;
  private readonly w1: Float64Array;
  private readonly w2: Float64Array;
  private readonly w3: Float64Array;

  private readonly style: Style;
  private readonly mass: number;
  private readonly ratio: number;
  private readonly profile: SkiProfile;
  private readonly surf: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };
  private readonly kDrag: number;
  /** Friction of the cutting edge: the weaker the racer, the more it scrapes. */
  private readonly cut: number;
  /** Time against the best that belongs to the skill. */
  private readonly behind: number = 1;

  /** The motion that belongs to the last `write`. */
  readonly flow: Flow = { x: 0, y: 0, z: 0, turn: 0, trunk: 0, roll: 0 };

  constructor(readonly map: GateMap, private readonly terrain: TerrainSampler, readonly racer: GateRacer) {
    const { ski, skill } = racer;
    const style = (this.style = STYLE[ski]);
    const preset = SKIS[ski];
    this.profile = new SkiProfile(preset, 6);
    this.mass = DEFAULT_PARAMS.bodyMass + 2 * (DEFAULT_PARAMS.bootMass + preset.mass);
    this.ratio = this.mass / DEFAULT_PARAMS.bodyMass;
    this.kDrag = (0.5 * AIR * style.cda * (1.12 - 0.12 * skill)) / this.mass;
    this.cut = CUT * (1.2 - 0.3 * skill);
    const rnd = dice(racer.seed + 1);
    if (racer.ahead) this.behind = racer.ahead.behind + PACE * (racer.ahead.racer.skill - skill) * (0.85 + 0.3 * rnd());
    const m = map.at.length;
    const clear = new Float64Array(m), early = new Float64Array(m);
    const weak = 0.7 * (1 - skill);
    /* Luck is spread evenly over the course: chance places the faults, skill sets how many there are. */
    const every = Math.round(1 / (0.05 + 0.12 * weak));
    let luck = 0, late = 0;
    for (let g = 0; g < m; g++) {
      luck = g % 2 ? 1 - luck : rnd();
      clear[g] = style.clear[0] + style.clear[1] * (weak + 0.5 * luck);
      early[g] = 0.05 - 0.06 * weak + 0.03 * (luck - 0.5);
      if (g % every === 0) late = g + Math.floor(rnd() * every);
      /* Now and then a turn comes late: wide at the pole, and still on the way out. */
      if (g === late && g > 1 && g < m - 2) {
        const bad = rnd();
        clear[g] += style.clear[1] * (0.6 + 0.6 * bad);
        early[g] -= 0.05 + 0.05 * bad;
      }
    }
    const w = map.way({ clear, early }, racer.start, racer.finish);
    const n = (this.n = map.n);
    this.x = w.x;
    this.z = w.z;
    const f = () => new Float64Array(n);
    this.y = f();
    this.nx = f();
    this.ny = f();
    this.nz = f();
    this.ds = f();
    this.dir = f();
    this.k = f();
    this.fall = f();
    this.rise = f();
    this.w0 = f().fill(G / 0.72);
    this.w1 = f();
    this.w2 = f();
    this.w3 = f().fill(0.72);
    this.survey();
    this.tn = new Float64Array(m + 1);
    this.ask = new Float64Array(m);
    this.brisk = new Float64Array(m);
    this.top = new Float64Array(m + 1);
    this.node = new Int32Array(m + 1);
    this.use = 0.92 - 0.18 * weak;
    this.roll = ROLL[ski] * (1 - 0.12 * weak);
    const { node, top, brisk } = this;
    for (let g = 1; g < m; g++) node[g] = this.change(g);
    node[0] = Math.max(1, Math.round(map.at[0] - (map.at[1] - map.at[0]) / 2));
    node[m] = map.end;
    for (let g = 0; g < m; g++) {
      let k = 0, way = 0;
      for (let i = node[g]; i < node[g + 1]; i++) {
        k = Math.max(k, Math.abs(this.k[i]));
        way += this.ds[i];
      }
      top[g] = this.guess(k, way);
      brisk[g] = Math.min(top[g], style.brisk);
    }
    for (let g = m - 1; g > 0; g--) top[g] = Math.min(Math.sqrt(top[g] * top[g - 1]), 1.12 * Math.min(top[g], top[g - 1]));
    top[m] = 30;
    this.speed();
    this.balance(4);
    this.posture();
  }

  /**
   * One more round of the solution; true when it is done. Until then the skier can already stand at the start. The work
   * is a few milliseconds per round, so a field can be solved over the first pictures of the countdown.
   */
  refine(): boolean {
    if (this.done) return true;
    if (this.pass >= PASSES) return (this.done = this.repair());
    const { ask, top, tn, sp } = this, m = ask.length;
    this.demand();
    for (let g = 0; g <= m; g++) {
      const a = ask[Math.max(0, g - 1)], b = ask[Math.min(m - 1, g)], most = Math.max(a, b);
      const need = most > 0.97 ? most : 0.3 * (a + b) + 0.4 * most;
      const now = sp[Math.round(tn[g] / TAU)];
      const more = this.pass < PASSES - 2 ? 1.15 : 1;
      top[g] = Math.max(LEAST, Math.min(top[g], 1.15 * now) * Math.min(more, Math.max(0.72, Math.pow(Math.max(0.2, need), -0.6))));
    }
    this.speed();
    this.pass++;
    if (this.pass === PASSES) this.pace();
    this.balance(this.pass < PASSES ? 4 : 9);
    return false;
  }
  private pass = 0;
  private done = false;

  /** Slows the turns that still ask for more than the ski holds; true when there are none and the run is complete. */
  private repair(): boolean {
    const { tn, sp, top, cx, cy, cz } = this, m = top.length - 1, ski = this.racer.ski;
    let much = false;
    if (this.pass < PASSES + 3) {
      for (let g = 0, j = Math.ceil(tn[0] / TAU); g < m; g++) {
        let use = 0;
        for (; j * TAU <= tn[g + 1]; j++) {
          /* The hold belongs to the speed of the centre of mass, which has the shorter way round the turn. */
          const v = Math.hypot(cx[j + 1] - cx[j - 1], cy[j + 1] - cy[j - 1], cz[j + 1] - cz[j - 1]) / (2 * TAU);
          use = Math.max(use, Math.abs(this.across(j)) / holds(ski, v));
        }
        if (use <= SAFE) continue;
        much = true;
        const slower = 0.99 * Math.sqrt(SAFE / use);
        for (const e of [g, g + 1]) top[e] = Math.max(Math.min(LEAST, top[e]), Math.min(top[e], sp[Math.round(tn[e] / TAU)]) * slower);
      }
    }
    if (much) {
      this.speed();
      this.pass++;
      this.balance(9);
      return false;
    }
    this.posture();
    return true;
  }

  /**
   * The steps of skill show in the times on every course, whatever luck and the start place add or take: the limits leave
   * a weaker racer some time, and here all turns become slower by the same factor until it is used up.
   */
  private pace(): void {
    const { ahead } = this.racer, { top } = this;
    this.best = ahead ? ahead.best : this.line;
    if (!ahead) return;
    const goal = Math.max(this.best * this.behind, ahead.line * (1 + STEP)), full = top.slice();
    const time = (by: number) => {
      for (let g = 0; g < top.length; g++) top[g] = Math.max(Math.min(LEAST, full[g]), full[g] * by);
      this.speed();
      return this.line;
    };
    let fast = 1, tf = this.line, slow = 1, ts = tf;
    for (let k = 0; k < 5 && ts < goal; k++) {
      slow -= Math.min(0.08, Math.max(0.006, (1.6 + 0.8 * k) * (goal / ts - 1)));
      ts = time(slow);
      if (ts < goal) {
        fast = slow;
        tf = ts;
      }
    }
    for (let k = 0; k < 3 && ts > goal * 1.001 && fast > slow; k++) {
      const by = slow + (fast - slow) * Math.min(0.9, Math.max(0.1, (ts - goal) / (ts - tf))), t = time(by);
      if (t < goal) {
        fast = by;
        tf = t;
      } else {
        slow = by;
        ts = t;
      }
    }
    if (this.line !== ts) time(slow);
  }
  private best = 0;
  /** Share of the hold and pace of the changes of edge that this racer trusts. */
  private readonly use: number;
  private readonly roll: number;
  /** Per turn: where it begins, speed wanted there, speed it is made for, and what it asks for, see `demand`. */
  private readonly node: Int32Array;
  private readonly top: Float64Array;
  private readonly brisk: Float64Array;
  private readonly ask: Float64Array;

  /** Where the way goes over from the turn before gate g to the one around it. */
  private change(g: number): number {
    const { at, turn } = this.map, { k } = this;
    const a = Math.ceil(at[g - 1]), b = Math.floor(at[g]), mid = Math.round((a + b) / 2), room = 0.22 * (b - a);
    if (turn[g] === turn[g - 1]) return mid;
    let best = mid, d = room;
    for (let i = a; i < b; i++) {
      if (k[i] * k[i + 1] <= 0 && Math.abs(i - mid) < d) {
        d = Math.abs(i - mid);
        best = i;
      }
    }
    return best;
  }

  /** Speed in a series of even turns of curvature k and length `way` at which the snow or the change of edges sets the limit. */
  private guess(k: number, way: number): number {
    let v = 26;
    for (; v > 4; v -= 0.25) {
      const w = (Math.PI * v) / way, a = (v * v * k) / (1 + (0.62 / 9.2) * w * w);
      if (a < this.use * holds(this.racer.ski, v) && Math.atan(a / 9.2) * w < this.roll) break;
    }
    return v;
  }

  /** Heights, slopes, directions and curvatures along the way. */
  private survey(): void {
    const { n, x, y, z, nx, ny, nz, ds, dir, k, surf } = this;
    for (let i = 0; i < n; i++) {
      this.terrain.surface(x[i], z[i], surf);
      y[i] = surf.h;
      nx[i] = surf.nx;
      ny[i] = surf.ny;
      nz[i] = surf.nz;
    }
    for (let i = 0; i < n; i++) {
      const b = Math.min(n - 1, i + 1), dx = x[b] - x[i], dy = y[b] - y[i], dz = z[b] - z[i];
      ds[i] = i < n - 1 ? Math.sqrt(dx * dx + dy * dy + dz * dz) : ds[i - 1];
      this.fall[i] = i < n - 1 ? (-G * dy) / ds[i] : 0;
      this.rise[i] = i < n - 1 ? dy / ds[i] : 0;
    }
    const w = spare(0, n);
    spline(x, w, n);
    spline(y, w, n);
    spline(z, w, n);
    let was = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), per = 1 / (b - a);
      const vx = (x[b] - x[a]) * per, vz = (z[b] - z[a]) * per, v = Math.sqrt(vx * vx + vz * vz);
      let h = Math.atan2(vx, -vz);
      if (i > 0) h = was + Math.atan2(Math.sin(h - was), Math.cos(h - was));
      dir[i] = was = h;
      if (i > 0 && i < n - 1) k[i] = ((vx * (z[b] - 2 * z[i] + z[a]) - vz * (x[b] - 2 * x[i] + x[a])) / (v * v * ds[i])) * ny[i];
    }
    spline(dir, w, n);
  }

  /** Acceleration along the way without a drift: gravity, friction of the running and cutting edges, air. */
  private free(i: number, s: number): number {
    const side = 0.6 * s * s * Math.abs(this.k[i]);
    return this.fall[i] - (MU + (this.cut * side) / G) * Math.sqrt(85 + side * side) - this.kDrag * s * s;
  }

  /** Moves the skier along the way for the wanted speeds at the changes of edge, in steps of TAU. */
  private speed(): void {
    const { n, ds, map, node, top } = this;
    const m = node.length - 1, end = map.end;
    /* What can still be braked away before the turns to come. */
    const want = top.slice();
    for (let g = m - 1; g >= 0; g--) {
      let fall = 0;
      for (let i = node[g]; i < node[g + 1]; i++) fall += (DRIFT - this.free(i, want[g + 1])) * ds[i];
      want[g] = Math.min(want[g], Math.sqrt(Math.max(4, want[g + 1] ** 2 + 2 * fall)));
    }
    const grow = (a: Float64Array) => {
      const b = new Float64Array(a.length * 2);
      b.set(a);
      return b;
    };
    const stroke = new Stroke(), part = TAU / 5;
    const flat = this.y[0] - this.y[Math.min(n - 1, 40)] < 0.17 * 40 * map.ds;
    this.lift.fill(0);
    this.press.fill(0);
    this.phase.fill(-1);
    let i = 0, off = 0, v = 0, j = 0, g = -1, hold = 0, from = 0, long = 1, line = 0, hard = 0, ramp = 1, poling = false, then = 0;
    const { ahead, lead = 0 } = this.racer;
    for (; ; j++) {
      if (j + REST + 2 >= this.u.length) {
        this.u = grow(this.u); this.sp = grow(this.sp); this.slow = grow(this.slow); this.phase = grow(this.phase); this.press = grow(this.press); this.lift = grow(this.lift);
      }
      this.u[j] = i + off / ds[i];
      this.sp[j] = v;
      const at = i + off / ds[i];
      while (g < m - 1 && at >= node[g + 1]) {
        /* Without a drift first; what is too much then goes into the turn, mostly before the pole. */
        g++;
        this.tn[g] = j * TAU;
        from = node[g];
        long = Math.max(1, node[g + 1] - from);
        let q = v * v, area = 0;
        for (let o = from; o < node[g + 1]; o++) {
          q = Math.max(2, q + 2 * this.free(o, Math.sqrt(q)) * ds[o]);
          area += drift((o + 0.5 - from) / long) * ds[o];
        }
        hold = g < m - 1 ? Math.min(1.5 * DRIFT, Math.max(0, (q - want[g + 1] ** 2) / (2 * area))) : 0;
      }
      if (line === 0 && at >= end) {
        /* Behind the line the skis go across and everybody comes to rest at their place. */
        line = j * TAU - (at - end) * ds[i] / Math.max(1, v);
        ramp = v * 0.55;
        let area = 0;
        for (let s = 0.25; s < this.racer.out; s += 0.5) area += 0.5 * smooth(s / ramp);
        hard = (v * v) / (2 * area);
      }
      const f = this.free(i, v);
      let a = f, brake = 0, close = false;
      if (ahead && line === 0 && j * TAU < SORTED) {
        while (then < ahead.moving && ahead.u[then] < at) then++;
        close = j * TAU + lead - then * TAU < KEEP;
      }
      if (line > 0) {
        let gone = (i - end) * ds[end] + off;
        a = -hard * smooth((gone + v * TAU * 0.5) / ramp);
        brake = Math.max(0, f - a);
        if (v <= 0.02 || gone > this.racer.out + 2 || i >= n - 3) break;
      } else {
        /* The drift ends as soon as the skier is as slow as the next turn asks. */
        if (g >= 0 && v > 2.5) brake = hold * drift((at - from) / long) * sat((v - 0.96 * want[g + 1]) / 0.7);
        if (close && v > 2.5) brake = Math.max(brake, Math.min(DRIFT, f - 2 * (0.97 * ahead!.sp[then] - v)));
        a = f - brake;
      }
      this.slow[j] = brake;
      /* At the start, and where the course climbs and the way of itself would end. */
      const climbs: boolean = !close && f < -0.3 && brake < 0.3 && v < (poling ? 6.4 : 6);
      /* A flat start is pushed for longer. */
      const enough = flat ? 7.2 : 6.4;
      poling = line === 0 && (climbs || (poling ? stroke.phase >= 0 || v < enough : v < 4 && (j < 40 || f < 0.6)));
      if (poling) {
        const climb = this.rise[i], push = v < enough && !close && brake < 0.3 && (f < 2.5 || j < 60);
        this.phase[j] = stroke.phase;
        this.press[j] = stroke.press;
        this.lift[j] = CROUCH * Math.pow(this.ny[i], 6) * stroke.height();
        let force = 0;
        for (let q = 0; q < 5; q++) force += stroke.step(part, v, climb, push, 0) / 5;
        a += Math.min(PUSH, (RACE * force) / this.mass);
        if (v < 0.3) a = Math.max(0, a);
      } else stroke.stop();
      const w = Math.max(line > 0 ? 0 : Math.min(v, 1.2), v + a * TAU);
      off += ((v + w) / 2) * TAU;
      v = w;
      while (i < n - 2 && off >= ds[i]) off -= ds[i++];
      if (j > 24000) break;
    }
    this.tn[m] = this.line = line;
    this.moving = j;
  }
  private u = new Float64Array(2048);
  private readonly tn: Float64Array;
  private line = 0;
  private moving = 0;

  /** The motion of the centre of mass that keeps the resultant of all forces on the point of pressure. */
  private balance(rounds: number): void {
    const { n, u, moving, style, ratio, sp, slow, lift } = this, last = n - 1;
    const K = (this.size = moving + REST);
    if (this.px.length < K) {
      const a = () => new Float64Array(Math.ceil(K * 1.1));
      this.px = a(); this.py = a(); this.pz = a(); this.cx = a(); this.cy = a(); this.cz = a(); this.mx = a(); this.my = a(); this.mz = a();
      this.way = a(); this.head = a(); this.edge = a(); this.share = a(); this.pull = a(); this.kt = a(); this.lean = a(); this.tilt = a(); this.body = a();
    }
    const { px, py, pz, cx, cy, cz, mx, my, mz, way, share, pull, kt, lean } = this;
    /* Direction across the path along the ground, air drag, length of the legs without and what a turn adds to it. */
    const r1 = spare(0, K), r2 = spare(1, K), r3 = spare(2, K), ex = spare(3, K), ez = spare(4, K), legs = spare(5, K), more = spare(6, K);
    const sx = spare(7, K), sz = spare(8, K), p = spare(9, K), rx = spare(10, K), rz = spare(11, K), h = spare(12, K);
    for (let j = 0; j < K; j++) {
      if (j > moving) sp[j] = slow[j] = 0;
      const at = u[j < moving ? j : moving], i = Math.floor(at), f = at - i;
      px[j] = curve(this.x, i, f, last);
      py[j] = curve(this.y, i, f, last);
      pz[j] = curve(this.z, i, f, last);
      const a0 = mix(this.nx, i, f, last), b0 = mix(this.ny, i, f, last), c0 = mix(this.nz, i, f, last);
      const l = 1 / Math.sqrt(a0 * a0 + b0 * b0 + c0 * c0), a = a0 * l, b = b0 * l, c = c0 * l;
      mx[j] = a;
      my[j] = b;
      mz[j] = c;
      const d = (way[j] = curve(this.dir, i, f, last)), cs = Math.cos(d), sn = Math.sin(d);
      const fy = -(sn * a - cs * c) / b, fl = 1 / Math.sqrt(1 + fy * fy);
      r1[j] = (fy * c + cs * b) * fl;
      r2[j] = (-cs * a - sn * c) * fl;
      r3[j] = (sn * b - fy * a) * fl;
      sx[j] = cs * b;
      sz[j] = sn * b;
      kt[j] = mix(this.k, i, f, last);
      pull[j] = mix(this.w0, i, f, last);
      share[j] = mix(this.w1, i, f, last);
      lean[j] = mix(this.w2, i, f, last);
      cy[j] = py[j] + mix(this.w3, i, f, last);
      const time = j * TAU, ready = smooth((time - 0.6) / 2) * (1 - smooth((time - this.line - 0.3) / 1.4));
      legs[j] = 1.07 + ready * (style.low - 1.07) + lift[j];
      more[j] = ready * (style.long - style.low);
    }
    for (let j = 0; j < K; j++) {
      const a = j > 0 ? j - 1 : 0, b = j < K - 1 ? j + 1 : j, d = (-this.kDrag * sp[j]) / ((b - a) * TAU);
      ex[j] = d * (px[b] - px[a]);
      ez[j] = d * (pz[b] - pz[a]);
    }
    const it2 = 1 / (TAU * TAU);
    for (let round = 0; ; round++) {
      let pp = 0, qx = 0, qz = 0;
      for (let j = 0; j < K; j++) {
        const e = j > 0 && j < K - 1 ? it2 : 0, q = pull[j], off = share[j];
        const w = 1 / (-2 * e - q - e * pp);
        p[j] = pp = e * w;
        /* The point of pressure lies towards the loaded ski. */
        rx[j] = qx = (ex[j] - q * (px[j] + sx[j] * off) - e * qx) * w;
        rz[j] = qz = (ez[j] - q * (pz[j] + sz[j] * off) - e * qz) * w;
      }
      cx[K - 1] = qx;
      cz[K - 1] = qz;
      for (let j = K - 2; j >= 0; j--) {
        cx[j] = qx = rx[j] - p[j] * qx;
        cz[j] = qz = rz[j] - p[j] * qz;
      }
      if (round === rounds) break;
      /* Height from the length of the legs; they take up what the ground does quickly. */
      for (let j = 0; j < K; j++) {
        const dx = cx[j] - px[j], dz = cz[j] - pz[j], d2 = dx * dx + dz * dz, dy = cy[j] - py[j];
        const X = dx * r1[j] + dy * r2[j] + dz * r3[j], H = dx * mx[j] + dy * my[j] + dz * mz[j];
        const th = (lean[j] = Math.atan2(X, H)), at = th < 0 ? -th : th, gap = apart(at);
        const out = legs[j] + more[j] * smooth(at / 0.85), half = gap / 2;
        const v = (half * Math.abs(X)) / Math.sqrt(X * X + H * H);
        const long = (Math.sqrt(Math.max(0.1, v * v + out * out - half * half)) - v) / ratio;
        h[j] = py[j] + Math.sqrt(Math.max(0.12, long * long - d2));
        /* A turn is stood on the outer ski, and each ski on its lower edge. */
        const o = (th < 0 ? 0.24 : -0.24) * smooth(at / 0.55) * gap + rim(th);
        share[j] += (o - share[j]) * 0.5;
      }
      low(h, cy, p, CALM / TAU, K);
      const part = round < rounds - 1 ? 0.5 : 1;
      for (let j = 0; j < K; j++) {
        const up = j > 0 && j < K - 1 ? (cy[j - 1] - 2 * cy[j] + cy[j + 1]) * it2 : 0;
        const next = Math.max(3, Math.min(40, (up + G) / Math.max(0.25, cy[j] - py[j])));
        pull[j] += (next - pull[j]) * part;
      }
    }
    /* The next, slightly faster or slower run starts from this one. */
    for (let j = 0, i = 0; j <= moving; j++) {
      for (; i <= u[j]; i++) {
        this.w0[i] = pull[j];
        this.w1[i] = share[j];
        this.w2[i] = lean[j];
        this.w3[i] = cy[j] - py[j];
      }
    }
  }

  /**
   * How much of the hold and of the pace of the changes each turn asks for; 1 = all that this racer trusts.
   * Slow skis hold less, so a turn can be too much at a low speed and fit again at a higher one: `brisk` is the speed
   * for which a turn is made.
   */
  private demand(): void {
    const { tn, lean, sp, use, roll, brisk, ask, my, pull, cx, cy, cz, px, py, pz, mx, mz } = this;
    ask.fill(0);
    for (let g = 0, j = Math.ceil(tn[0] / TAU); g < ask.length; j++) {
      const a = Math.abs(this.across(j)) / (use * holds(this.racer.ski, Math.max(sp[j], this.pass < PASSES - 3 ? brisk[g] : 0)));
      const r = Math.abs(lean[j + 1] - lean[j - 1]) / (2 * TAU * roll);
      const own = G * my[j], down = pull[j] * ((cx[j] - px[j]) * mx[j] + (cy[j] - py[j]) * my[j] + (cz[j] - pz[j]) * mz[j]);
      ask[g] = Math.max(ask[g], a, Math.pow(r, 1.6), (own - down) / (own * (1 - LIGHT)));
      while (g < ask.length && (j + 1) * TAU > tn[g + 1]) g++;
    }
  }

  /** Force of the snow over the mass, across the path in the plane of the slope, m/s2. */
  private across(j: number): number {
    const { cx, cy, cz, px, py, pz, mx, my, mz, way, pull, share } = this;
    const cs = Math.cos(way[j]), sn = Math.sin(way[j]);
    const fy = -(sn * mx[j] - cs * mz[j]) / my[j], fl = 1 / Math.hypot(1, fy);
    const r1 = (fy * mz[j] + cs * my[j]) * fl, r2 = (-cs * mx[j] - sn * mz[j]) * fl, r3 = (sn * my[j] - fy * mx[j]) * fl;
    return pull[j] * ((cx[j] - px[j]) * r1 + (cy[j] - py[j]) * r2 + (cz[j] - pz[j]) * r3 - share[j]);
  }

  /** Direction of the skis, edges and the trunk. */
  private posture(): void {
    const { way, head, edge, kt, slow, lean, tilt, body, racer, px, py, pz, cx, cy, cz, mx, my, mz } = this;
    const K = this.size, radius = SKIS[racer.ski].radius;
    const turn = spare(0, K), work = spare(1, K), ang = spare(2, K);
    const end = this.line, side = racer.finish > 0 ? -1 : 1;
    for (let j = 0; j < K; j++) {
      const a = this.across(j), need = Math.abs(kt[j]) * radius;
      const slip = Math.min(0.75, Math.atan2(slow[j], Math.abs(a) + 1.5)) + Math.min(0.25, 0.3 * Math.max(0, need * Math.cos(edged(Math.abs(lean[j]), need)) - 1));
      const stop = smooth((j * TAU - end - 0.05) / 0.8);
      turn[j] = slip * Math.tanh(a / 3) * (1 - stop) + side * 1.36 * stop;
    }
    low(turn, head, work, PIVOT / TAU, K);
    for (let j = 0; j < K; j++) {
      head[j] += way[j];
      const cs = Math.cos(head[j]), sn = Math.sin(head[j]), dx = cx[j] - px[j], dy = cy[j] - py[j], dz = cz[j] - pz[j];
      const fy = -(sn * mx[j] - cs * mz[j]) / my[j], fl = 1 / Math.hypot(1, fy);
      const X = (dx * (fy * mz[j] + cs * my[j]) - dy * (cs * mx[j] + sn * mz[j]) + dz * (sn * my[j] - fy * mx[j])) * fl;
      const t = (tilt[j] = Math.atan2(X, dx * mx[j] + dy * my[j] + dz * mz[j])), at = Math.abs(t);
      ang[j] = (edged(at, Math.abs(kt[j]) * radius) - at) * Math.tanh(t / 0.18);
    }
    low(ang, edge, work, 0.05 / TAU, K);
    low(way, body, work, 0.55 / TAU, K);
    for (let j = 0; j < K; j++) {
      const stop = smooth((j * TAU - end - 0.05) / 0.8);
      body[j] = head[j] + (0.65 * (body[j] - head[j])) * (1 - 0.7 * stop);
      edge[j] += tilt[j];
    }
    for (const a of [this.px, this.pz, this.cx, this.cy, this.cz, head, edge]) spline(a, work, K);
    this.count = K;
    this.time = (K - 1) * TAU;
    this.finish = this.line;
  }

  /** Where the skier is at a time after the own start. */
  place(time: number, out: Place): Place {
    const last = this.count - 1, u = Math.max(0, Math.min(last - 0.000001, time / TAU)), i = Math.floor(u), f = u - i;
    out.x = curve(this.px, i, f, last);
    out.z = curve(this.pz, i, f, last);
    out.bx = curve(this.cx, i, f, last);
    out.bz = curve(this.cz, i, f, last);
    return out;
  }

  /** Writes the skier at a time after the own start into the state that everything else reads. */
  write(s: SkierState, time: number): void {
    if (time > 0) while (!this.refine());
    const last = this.count - 1, u = Math.max(0, Math.min(last - 0.000001, time / TAU)), i = Math.floor(u), f = u - i;
    const { profile, terrain, surf, mass, ratio } = this;
    const x = curve(this.px, i, f, last), z = curve(this.pz, i, f, last);
    const cx = curve(this.cx, i, f, last), cy = curve(this.cy, i, f, last), cz = curve(this.cz, i, f, last);
    const per = time > 0 && time < this.time ? 1 / TAU : 0;
    const head = curve(this.head, i, f, last), edge = curve(this.edge, i, f, last);
    const share = mix(this.share, i, f, last), pull = mix(this.pull, i, f, last);
    const sn = Math.sin(head), cs = Math.cos(head);
    let nx = mix(this.mx, i, f, last), ny = mix(this.my, i, f, last), nz = mix(this.mz, i, f, last);
    const nl = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
    nx *= nl;
    ny *= nl;
    nz *= nl;
    let fx = sn, fy = -(sn * nx - cs * nz) / ny, fz = -cs;
    const fl = 1 / Math.sqrt(1 + fy * fy);
    fx *= fl;
    fy *= fl;
    fz *= fl;
    const rx = fy * nz - fz * ny, ry = fz * nx - fx * nz, rz = fx * ny - fy * nx;
    const tilt = mix(this.tilt, i, f, last), gap = apart(Math.abs(tilt));
    const v = s.vel;
    v.x = rate(this.cx, i, f, last) * per;
    v.y = rate(this.cy, i, f, last) * per;
    v.z = rate(this.cz, i, f, last) * per;
    const wx = rate(this.px, i, f, last) * per, wz = rate(this.pz, i, f, last) * per;
    s.speed = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
    s.time = time;
    s.mode = s.speed > 0.1 ? 'ski' : 'idle';
    s.com.x = cx;
    s.com.y = cy;
    s.com.z = cz;
    let my = 0;
    /* The inner ski runs ahead. */
    const lead = 0.16 * Math.sin(tilt);
    const right = sat(0.5 + (share - rim(tilt)) / gap);
    const ce = Math.cos(edge), se = Math.sin(edge), steep = Math.abs(se);
    const slip = wx * rx + wz * rz;
    const bend = (this.style.bend * Math.abs(Math.tan(edge)) * profile.frontLength * profile.frontLength) / (2 * profile.preset.radius);
    const w = this.flow, last1 = Math.min(last, i + 1);
    w.x = wx;
    w.y = -(wx * nx + wz * nz) / ny;
    w.z = wz;
    w.turn = rate(this.head, i, f, last) * per;
    w.trunk = (this.body[last1] - this.body[i]) * per;
    /* The body rolls over the feet; skis that turn under it change the lean across them, but do not move the body. */
    w.roll = (this.lean[last1] - this.lean[i]) * per;
    for (let q = 0; q < 2; q++) {
      const k = s.skis[q], sg = q === 0 ? -0.5 : 0.5;
      const ax = x + rx * gap * sg + fx * lead * sg, az = z + rz * gap * sg + fz * lead * sg;
      terrain.surface(ax, az, surf);
      const part = q === 0 ? 1 - right : right;
      const ux0 = surf.nx, uy0 = surf.ny, uz0 = surf.nz;
      let gx = sn, gy = -(sn * ux0 - cs * uz0) / uy0, gz = -cs;
      const l = 1 / Math.sqrt(1 + gy * gy);
      gx *= l;
      gy *= l;
      gz *= l;
      const sx = gy * uz0 - gz * uy0, sy = gz * ux0 - gx * uz0, sz = gx * uy0 - gy * ux0;
      const ux = ux0 * ce + sx * se, uy = uy0 * ce + sy * se, uz = uz0 * ce + sz * se;
      const force = pull * mass * part;
      const N = force * ((cx - x) * nx + (cy - surf.h) * ny + (cz - z) * nz);
      /* The ski stands on its lower edge, so the middle of the base is above the snow. */
      const deep = 0.0025 + this.style.bite * steep * sat(N / 1000);
      k.pos.x = ax;
      k.pos.y = surf.h + (profile.half * steep - deep) / uy0;
      k.pos.z = az;
      my += k.pos.y / 2;
      k.fwd.x = gx;
      k.fwd.y = gy;
      k.fwd.z = gz;
      k.up.x = ux;
      k.up.y = uy;
      k.up.z = uz;
      k.right.x = gy * uz - gz * uy;
      k.right.y = gz * ux - gx * uz;
      k.right.z = gx * uy - gy * ux;
      k.edge = edge;
      k.load = N;
      k.slip = slip;
      k.contact = true;
      k.lifted = false;
      const flex = Math.min(0.05, bend * (0.55 + 0.45 * sat(N / 700)));
      k.flex = flex;
      const seg = k.segments, c = profile, stride = SEG_STRIDE, count = seg.length / stride;
      for (let j = 0, o = 0; j < count; j++, o += stride) {
        const a = c.s[j], b = c.c[j] + flex * c.p1[j];
        seg[o] = ax + gx * a + ux * b;
        seg[o + 1] = k.pos.y + gy * a + uy * b;
        seg[o + 2] = az + gz * a + uz * b;
        seg[o + 3] = deep;
        seg[o + 4] = N / count;
        seg[o + 5] = Math.abs(slip);
        seg[o + 6] = 1;
      }
    }
    const ex = cx - x, ey = cy - my, ez = cz - z;
    const X = ex * rx + ey * ry + ez * rz, H = ex * nx + ey * ny + ez * nz;
    s.lean = Math.atan2(X, H);
    s.angulation = edge - s.lean;
    s.foreAft = ex * fx + ey * fy + ez * fz;
    for (let q = 0; q < 2; q++) {
      const k = s.skis[q].pos;
      const lx = x + ex * ratio - k.x, ly = my + ey * ratio - k.y, lz = z + ez * ratio - k.z, l = Math.sqrt(lx * lx + ly * ly + lz * lz);
      s.flexion[q] = sat((LEG_MAX - l) / (LEG_MAX - LEG_MIN));
    }
    s.heading = Math.atan2(sn, cs);
    s.counter = head - mix(this.body, i, f, last);
    s.tuck = this.style.tuck * smooth((time - 2.5) / 2) * (1 - smooth((time - this.finish) / 0.8));
    s.wedge = 0;
    s.airTime = 0;
    s.curvature = mix(this.kt, i, f, last);
    s.skid = s.speed > 0.5 ? sat(Math.abs(slip) / s.speed / 0.35) : 0;
    s.g = (pull * Math.sqrt(ex * ex + ey * ey + ez * ez)) / G;
    const F = s.forces, P = pull * mass;
    F.gravity.x = F.gravity.z = 0;
    F.gravity.y = -mass * G;
    F.snowNormal.x = P * H * nx;
    F.snowNormal.y = P * H * ny;
    F.snowNormal.z = P * H * nz;
    const lat = P * X;
    F.snowLateral.x = lat * rx;
    F.snowLateral.y = lat * ry;
    F.snowLateral.z = lat * rz;
    const along = P * s.foreAft;
    F.friction.x = along * fx;
    F.friction.y = along * fy;
    F.friction.z = along * fz;
    const d = -this.kDrag * mass * s.speed;
    F.drag.x = d * v.x;
    F.drag.y = d * v.y;
    F.drag.z = d * v.z;
    const p0 = this.phase[i], p1 = this.phase[i + 1];
    s.stroke = p1 >= p0 && p0 >= 0 ? p0 + (p1 - p0) * f : f < 0.5 ? p0 : p1;
    s.polePlant[0] = s.polePlant[1] = mix(this.press, i, f, last);
    s.spring = s.carry = 0;
    s.gait.kind = 'none';
  }
}

/** Edge of a ski that belongs to a lean: enough to hold, and as much as the curve of the turn asks for (radius of the ski over that of the turn). */
function edged(lean: number, need: number): number {
  return Math.min(1.2, Math.max(lean + 0.05, Math.min(lean + 0.4, need > 1 ? Math.acos(1 / need) : 0)));
}

/** Where the edge that carries lies beside the middle of the ski, m. */
function rim(lean: number): number {
  return 0.032 * Math.tanh(lean / 0.2);
}

/** Distance of the skis from one another, m: the inner leg makes room for the lean. */
function apart(lean: number): number {
  return 0.31 + 0.1 * smooth(lean / 0.9);
}

/** Course of the drift over a turn: it needs loaded edges, so it comes and goes with the force of the turn. */
function drift(x: number): number {
  return x <= 0 || x >= 1 ? 0 : Math.sin(Math.PI * Math.sqrt(x * (0.35 + 0.65 * x)));
}

/** Smooths by y - (T^2) y'' = x with free ends; the filter has no delay. `T` in samples. */
function low(x: Float64Array, y: Float64Array, w: Float64Array, T: number, n: number): void {
  const e = T * T;
  let last = 0, up = 0;
  for (let i = 0; i < n; i++) {
    const a = i > 0 ? -e : 0, c = i < n - 1 ? -e : 0, b = 1 - a - c;
    const m = 1 / (b - a * up);
    up = w[i] = c * m;
    last = y[i] = (x[i] - a * last) * m;
  }
  for (let i = n - 2; i >= 0; i--) y[i] -= w[i] * y[i + 1];
}
