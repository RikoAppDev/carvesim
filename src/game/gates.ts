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
 */
const SETTING: Record<RaceDiscipline, { spacing: number; offset: number; width: number; delayEvery: number }> = {
  SL: { spacing: 10.5, offset: 1.9, width: 5, delayEvery: 11 },
  GS: { spacing: 26, offset: 4.2, width: 6, delayEvery: 13 },
  SG: { spacing: 48, offset: 7, width: 8, delayEvery: 0 },
  DH: { spacing: 95, offset: 0, width: 10, delayEvery: 0 },
};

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

export function setCourse(course: RaceCourse, terrain: TerrainSampler): CourseSetup {
  const rule = SETTING[course.discipline];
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
    const off = rule.offset * (0.75 + 0.55 * Math.min(1, slope / 0.55));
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
    const clear = rule.offset === 0 ? rule.width / 2 : 0.55;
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
    s += rule.spacing * (delay ? 1.6 : 1) * (1.06 - 0.12 * Math.min(1, slope / 0.6));
  }
  path.at(path.length, p);
  line.push(p.x, p.z);
  const finish = { x: p.x, z: p.z, dx: p.dx, dz: p.dz, width: 14 };
  const splits = [0.25, 0.5, 0.75].map((f) => f * path.length);
  return { course, gates, start, finish, raceLine: smoothLine(line, 4), splits };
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
