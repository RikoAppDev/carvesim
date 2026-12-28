import type { RaceCourse, RaceDiscipline, TerrainSampler } from '../core/types';

export interface Gate {
  index: number;
  /** Distance from the start along the course line, metres. */
  at: number;
  /** Turning pole (or its panel) and the outer one. */
  inner: { x: number; z: number };
  outer: { x: number; z: number };
  /** Course direction at the gate, unit vector. */
  dx: number;
  dz: number;
  /** +1: turn to the right around the inner pole, -1: to the left. */
  turn: 1 | -1;
  color: 'red' | 'blue';
}

/** Terrain that knows its pistes. */
export interface PisteSampler extends TerrainSampler {
  /** Distance to the nearest piste edge, m, positive inside. */
  pisteDistance(x: number, z: number): number;
}

export interface CourseSetup {
  course: RaceCourse;
  gates: Gate[];
  start: { x: number; z: number; heading: number };
  finish: { x: number; z: number; dx: number; dz: number; width: number };
  /** Fast line through all gates, x, z pairs about every 4 m, for AI racers. */
  raceLine: number[];
  /** Distance along the line of every split, metres. */
  splits: number[];
}

/**
 * Setting by discipline, after the FIS International Ski Competition Rules (ICR):
 * gate width 4-6 m (SL), 4-8 m (GS), at least 8 m (DH); turning-pole distance 6-13 m (SL), above 10 m (GS), above 25 m (SG).
 * Within that it is the open setting of a race for everybody: `offset` across the hill is about two thirds of a World Cup course.
 */
const SETTING: Record<RaceDiscipline, { spacing: number; offset: number; width: number; delayEvery: number }> = {
  SL: { spacing: 11.5, offset: 1.35, width: 5.5, delayEvery: 11 },
  GS: { spacing: 27, offset: 2.9, width: 7, delayEvery: 13 },
  SG: { spacing: 52, offset: 5, width: 8, delayEvery: 0 },
  DH: { spacing: 95, offset: 0, width: 12, delayEvery: 0 },
};
/** Radius below which no turn is set, m. */
const TIGHT: Record<RaceDiscipline, number> = { SL: 8.5, GS: 21, SG: 45, DH: 0 };
/** Distance of the fastest line from the turning pole, m. */
const CLEAR = 0.55;

/** Polyline resampled by arc length, with position and direction lookup. */
export class Path {
  readonly length: number;
  private readonly cum: number[] = [0];

  constructor(readonly pts: number[]) {
    for (let i = 2; i < pts.length; i += 2) {
      this.cum.push(this.cum[this.cum.length - 1] + Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]));
    }
    this.length = this.cum[this.cum.length - 1];
  }

  at(s: number, out: { x: number; z: number; dx: number; dz: number }) {
    const c = this.cum;
    const t = Math.max(0, Math.min(this.length, s));
    let lo = 0;
    let hi = c.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (c[mid] <= t) lo = mid;
      else hi = mid;
    }
    const seg = c[hi] - c[lo] || 1;
    const f = (t - c[lo]) / seg;
    const p = this.pts;
    const ax = p[lo * 2];
    const az = p[lo * 2 + 1];
    const bx = p[hi * 2];
    const bz = p[hi * 2 + 1];
    out.x = ax + (bx - ax) * f;
    out.z = az + (bz - az) * f;
    out.dx = (bx - ax) / seg;
    out.dz = (bz - az) / seg;
    return out;
  }

  /** Arc length of the closest point, searched in a window around `hint`. */
  project(x: number, z: number, hint = -1, window = 80): { s: number; dist: number } {
    const p = this.pts;
    let best = Infinity;
    let s = 0;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const k = i / 2;
      if (hint >= 0 && (this.cum[k + 1] < hint - window || this.cum[k] > hint + window)) continue;
      const ex = p[i + 2] - p[i];
      const ez = p[i + 3] - p[i + 1];
      const l2 = ex * ex + ez * ez || 1;
      const t = Math.max(0, Math.min(1, ((x - p[i]) * ex + (z - p[i + 1]) * ez) / l2));
      const d = Math.hypot(x - p[i] - t * ex, z - p[i + 1] - t * ez);
      if (d < best) {
        best = d;
        s = this.cum[k] + t * Math.sqrt(l2);
      }
    }
    if (best === Infinity) return hint >= 0 ? this.project(x, z) : { s: 0, dist: Infinity };
    return { s, dist: best };
  }
}

/** Centripetal-free Catmull-Rom through the points, sampled about every `step` metres. */
export function smoothLine(pts: number[], step: number): number[] {
  const n = pts.length / 2;
  const out: number[] = [];
  const get = (i: number, k: number) => pts[Math.max(0, Math.min(n - 1, i)) * 2 + k];
  for (let i = 0; i < n - 1; i++) {
    const len = Math.hypot(get(i + 1, 0) - get(i, 0), get(i + 1, 1) - get(i, 1));
    const m = Math.max(1, Math.round(len / step));
    for (let j = 0; j < m; j++) {
      const t = j / m;
      for (let k = 0; k < 2; k++) {
        const p0 = get(i - 1, k);
        const p1 = get(i, k);
        const p2 = get(i + 1, k);
        const p3 = get(i + 2, k);
        out.push(
          p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0))),
        );
      }
    }
  }
  out.push(pts[pts.length - 2], pts[pts.length - 1]);
  return out;
}

/** Largest distance of the path from the straight between two of its points, metres. */
function sagitta(path: Path, from: number, to: number): number {
  const a = path.at(from, { x: 0, z: 0, dx: 0, dz: 0 }), b = path.at(to, { x: 0, z: 0, dx: 0, dz: 0 }), q = { x: 0, z: 0, dx: 0, dz: 0 };
  const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  let most = 0;
  for (let s = from + 5; s < to; s += 5) {
    path.at(s, q);
    most = Math.max(most, Math.abs((q.x - a.x) * (b.z - a.z) - (q.z - a.z) * (b.x - a.x)) / l);
  }
  return most;
}

/** Speed at which a racer reaches the jumps of a downhill, m/s, and the way he needs after the landing to steer again. */
const JUMP_SPEED = 24;
const SETTLE = 90;

/** Where a racer who flies over the place `s` of the path has the skis under control again; `s` itself without a flight. */
function pastLanding(path: Path, terrain: TerrainSampler, s: number): number {
  const p = { x: 0, z: 0, dx: 0, dz: 0 };
  const ground = (q: number) => {
    path.at(q, p);
    return terrain.height(p.x, p.z);
  };
  let past = s;
  for (let q = Math.max(4, s - SETTLE - 45); q < s; q += 3) {
    const h = ground(q), rise = (h - ground(q - 4)) / 4;
    const run = JUMP_SPEED / Math.hypot(1, rise);
    let t = 0.1;
    while (t < 2.5 && h + run * rise * t - 4.9 * t * t > ground(q + run * t)) t += 0.1;
    if (t > 0.7) past = Math.max(past, q + run * t + SETTLE);
  }
  return past;
}

/** Tightest bend of a course between gates, m, the room it keeps to the edge of the piste, m, and the way between two points of its line, m. */
const BEND: Record<RaceDiscipline, number> = { SL: 32, GS: 50, SG: 90, DH: 0 };
const EDGE = 7;
const EASE_STEP = 4;

/**
 * A piste turns sharper in places than anybody can race between gates. There the course is set in a wider bend, as far as
 * the piste has room for it. The start and the finish stay where they are.
 */
function eased(line: number[], radius: number, terrain: PisteSampler): number[] {
  if (radius <= 0) return line;
  const path = new Path(line);
  const n = Math.max(3, Math.round(path.length / EASE_STEP));
  const step = path.length / n;
  const p = { x: 0, z: 0, dx: 0, dz: 0 };
  const x = new Float64Array(n + 1), z = new Float64Array(n + 1);
  for (let i = 0; i <= n; i++) {
    path.at(i * step, p);
    x[i] = p.x;
    z[i] = p.z;
  }
  let moved = false;
  for (let pass = 0; pass < 600; pass++) {
    let tight = false;
    for (let i = 2; i < n - 1; i++) {
      const mx = (x[i - 1] + x[i + 1]) / 2 - x[i], mz = (z[i - 1] + z[i + 1]) / 2 - z[i];
      /* The arrow of an arc over two steps is step² / 2 radius. */
      const arrow = Math.hypot(mx, mz), allowed = (step * step) / (2 * radius);
      if (arrow <= allowed * 1.05) continue;
      const f = 0.6 * (1 - allowed / arrow);
      const nx = x[i] + mx * f, nz = z[i] + mz * f;
      const room = terrain.pisteDistance(nx, nz);
      if (room < EDGE && room < terrain.pisteDistance(x[i], z[i])) continue;
      x[i] = nx;
      z[i] = nz;
      tight = moved = true;
    }
    if (!tight) break;
  }
  if (!moved) return line;
  const out: number[] = [];
  for (let i = 0; i <= n; i++) out.push(x[i], z[i]);
  return out;
}

export function setCourse(mapped: RaceCourse, terrain: PisteSampler): CourseSetup {
  const rule = SETTING[mapped.discipline];
  const course = { ...mapped, line: eased(mapped.line, BEND[mapped.discipline], terrain) };
  const path = new Path(course.line);
  const p = { x: 0, z: 0, dx: 0, dz: 1 };
  const gates: Gate[] = [];
  const line: number[] = [];

  path.at(0, p);
  const start = { x: p.x, z: p.z, heading: Math.atan2(p.dx, -p.dz) };
  line.push(p.x, p.z);

  let s = course.discipline === 'SL' ? 14 : course.discipline === 'GS' ? 24 : 60;
  let turn: 1 | -1 = 1;
  const end = path.length - (course.discipline === 'SL' ? 12 : 25);
  while (s < end) {
    path.at(s, p);
    const h0 = terrain.height(p.x - p.dx * 6, p.z - p.dz * 6);
    const h1 = terrain.height(p.x + p.dx * 6, p.z + p.dz * 6);
    const slope = Math.max(0, (h0 - h1) / 12);
    // Steeper pitches are set more across the hill to control speed.
    let off = rule.offset * (0.75 + 0.55 * Math.min(1, slope / 0.55));
    if (rule.offset > 0) {
      /* A turn along a bend of the course gets the curve of both: there the gate stands less far across. */
      path.at(s - rule.spacing / 2, p);
      const { dx, dz } = p;
      path.at(s + rule.spacing / 2, p);
      const bend = Math.asin(Math.max(-1, Math.min(1, dx * p.dz - dz * p.dx))) / rule.spacing;
      off = Math.max(0.3 * rule.offset, Math.min(off, (1 / TIGHT[course.discipline] - Math.max(0, bend * turn)) / (Math.PI / rule.spacing) ** 2));
      path.at(s, p);
    }
    // Right of travel, seen from above.
    const rx = -p.dz;
    const rz = p.dx;
    if (rule.offset === 0) {
      path.at(s + 40, p);
      const ahead = { dx: p.dx, dz: p.dz };
      path.at(s, p);
      turn = p.dx * ahead.dz - p.dz * ahead.dx >= 0 ? 1 : -1;
    }
    // A right turn goes around a pole on its right, so the skier passes left of it.
    const apex = -turn * off;
    const hx = p.x + rx * apex;
    const hz = p.z + rz * apex;
    const clear = rule.offset === 0 ? rule.width / 2 : CLEAR;
    gates.push({
      index: gates.length,
      at: s,
      inner: { x: hx + rx * turn * clear, z: hz + rz * turn * clear },
      outer: { x: hx - rx * turn * (rule.width - clear), z: hz - rz * turn * (rule.width - clear) },
      dx: p.dx,
      dz: p.dz,
      turn,
      color: gates.length % 2 === 0 ? 'red' : 'blue',
    });
    line.push(hx, hz);
    const delay = rule.delayEvery > 0 && gates.length % rule.delayEvery === 0;
    if (!delay) turn = turn === 1 ? -1 : 1;
    let step = rule.spacing * (delay ? 1.45 : 1) * (1.06 - 0.12 * Math.min(1, slope / 0.6));
    /* A downhill has its gates closer together in a bend, so that the way from one to the next stays on the course. */
    if (rule.offset === 0) while (step > 35 && sagitta(path, s, Math.min(s + step, path.length)) > 8) step -= 5;
    s += step;
    /* Course setters leave the landing of a jump free. */
    if (rule.offset === 0) s = pastLanding(path, terrain, s);
  }
  path.at(path.length, p);
  line.push(p.x, p.z);
  const finish = { x: p.x, z: p.z, dx: p.dx, dz: p.dz, width: 14 };
  const splits = [0.25, 0.5, 0.75].map((f) => f * path.length);
  if (rule.offset === 0) {
    /* No poles to go around: the line follows the course itself, not a curve through gates that stand far apart. */
    line.length = 0;
    const n = Math.max(1, Math.round(path.length / 12));
    for (let i = 0; i <= n; i++) {
      path.at((path.length * i) / n, p);
      line.push(p.x, p.z);
    }
  }
  return { course, gates, start, finish, raceLine: smoothLine(line, 4), splits };
}

/** Distance between two points of a painted line, m. */
const PAINT_STEP = 2.5;
/** Widest part of the painted lane outside the turn, m; a downhill is painted almost as wide as its gates. */
const OUTSIDE: Record<RaceDiscipline, number> = { SL: 1.6, GS: 2.9, SG: 4.4, DH: 99 };

/**
 * The two lines on the snow, left and right, as x, z pairs. They go along with the line that is raced and pass every gate
 * between its poles: whoever stays between them misses none.
 */
export function paintedLane(setup: CourseSetup): [number[], number[]] {
  const { gates, course, finish } = setup;
  const path = new Path(setup.raceLine);
  /* Way of the line, and how far the left and the right line are from it there. */
  const marks = [{ s: 0, left: 2.2, right: 2.2 }];
  for (const g of gates) {
    const width = Math.hypot(g.outer.x - g.inner.x, g.outer.z - g.inner.z);
    if (course.discipline === 'DH') {
      const half = width / 2 - 0.7;
      marks.push({ s: path.project((g.inner.x + g.outer.x) / 2, (g.inner.z + g.outer.z) / 2).s, left: half, right: half });
      continue;
    }
    const inside = CLEAR - 0.25, outside = Math.min(width - CLEAR - 0.5, OUTSIDE[course.discipline]);
    marks.push({ s: path.project(g.inner.x, g.inner.z).s, left: g.turn > 0 ? outside : inside, right: g.turn > 0 ? inside : outside });
  }
  marks.push({ s: path.length, left: finish.width / 2, right: finish.width / 2 });

  const out: [number[], number[]] = [[], []];
  const p = { x: 0, z: 0, dx: 0, dz: 0 };
  let k = 0;
  for (let s = 3 * PAINT_STEP; s <= path.length; s += PAINT_STEP) {
    while (k < marks.length - 2 && marks[k + 1].s <= s) k++;
    const a = marks[k], b = marks[k + 1];
    const t = Math.max(0, Math.min(1, (s - a.s) / Math.max(1, b.s - a.s)));
    const f = t * t * (3 - 2 * t);
    path.at(s - PAINT_STEP, p);
    const { dx, dz } = p;
    path.at(s + PAINT_STEP, p);
    const l = Math.hypot(dx + p.dx, dz + p.dz) || 1;
    const nx = -(dz + p.dz) / l, nz = (dx + p.dx) / l;
    path.at(s, p);
    const left = a.left + (b.left - a.left) * f, right = a.right + (b.right - a.right) * f;
    out[0].push(p.x - nx * left, p.z - nz * left);
    out[1].push(p.x + nx * right, p.z + nz * right);
  }
  return out;
}

/**
 * Crossing test between two positions. Returns the fraction of the step at which the gate line is crossed
 * and on which side: 'in' between the poles, 'out' beside them, or null when the line was not crossed.
 */
export function crossGate(
  g: { x0: number; z0: number; x1: number; z1: number; dx: number; dz: number },
  ax: number,
  az: number,
  bx: number,
  bz: number,
): { t: number; inside: boolean } | null {
  const da = (ax - g.x0) * g.dx + (az - g.z0) * g.dz;
  const db = (bx - g.x0) * g.dx + (bz - g.z0) * g.dz;
  if (da > 0 || db <= 0) return null;
  const t = da / (da - db);
  const x = ax + (bx - ax) * t;
  const z = az + (bz - az) * t;
  const ex = g.x1 - g.x0;
  const ez = g.z1 - g.z0;
  const u = ((x - g.x0) * ex + (z - g.z0) * ez) / (ex * ex + ez * ez);
  return { t, inside: u >= -0.02 && u <= 1.02 };
}
