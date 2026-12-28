import type { Lift } from '../core/types';
import { chairWidth, GONDOLA, TRAIN, TRAM } from './carriers';
import type { Rail } from './loop';
import { liftSpec, type LiftSpec, type Profile } from './profile';

/*
 * Clearance envelope of the lifts. The figures are those of three rules that can be read freely:
 * [S] Sessellift-Richtlinie 1993 (Austria), 4.1.3, 4.1.5, 4.2.2, 6.1.4, 6.4.2: swing of 20 % across, 0.5 m around the
 *     passengers, 1.0 m from there to anything that is not part of the lift, seat 2.5 m over the snow, skis 1.5 m under it;
 * [B] Ausführungsbestimmungen zur BOSeil (Bavaria), 5.2: cabins swing 20°, those of cable cars 12°, 0.5 m to objects,
 *     3.0 m over ground on which people walk and 1.5 m over other things;
 * [T] Schleppliftrichtlinien (Austria), 4.1: 1.25 m from the axis of the track, 0.25 m more for the second person.
 */

/** Section of the space that a carrier needs, across the line; heights count down from the rope or the rail, m. */
export interface Section {
  /** Free height above the rope and below it. */
  up: number;
  low: number;
  /** Down to `neck` there is only the hanger, `slim` to either side; below it the carrier with its load, `half`. */
  neck: number;
  slim: number;
  half: number;
  /** Way to the side per metre below the rope when the carrier swings. */
  lean: number;
  /** Rope to the snow on which people ski or walk. */
  floor: number;
}

/** Way to the side of a swinging chair per metre below the rope, and the free width between it and boards or fences at a ramp, m (6.4.2). */
export const CHAIR_SWING = Math.sin(Math.atan(0.2));
export const RAMP_FREE = 1.25;

/** `down`: the side on which the carriers of a drag lift return empty. */
export function sectionOf(s: LiftSpec, down: boolean): Section {
  switch (s.type) {
    case 'gondola':
      return { up: 0.5, low: s.drop + 1.5, neck: 1.6, slim: 0.6, half: GONDOLA.a + 0.5, lean: Math.sin(Math.PI / 9), floor: s.drop + 3 };
    case 'cable_car':
      return { up: 0.8, low: s.drop + 1.5, neck: 4.4, slim: 0.9, half: TRAM.a + 0.5, lean: Math.sin(Math.PI / 15), floor: s.drop + 3 };
    case 'drag_lift':
      return down
        ? { up: 0.5, low: s.drop + 0.5, neck: 1.6, slim: 0.6, half: (s.seats > 1 ? 0.68 : 0.16) + 0.5, lean: CHAIR_SWING, floor: 2.3 }
        : { up: 0.5, low: 40, neck: 0, slim: 0, half: 1.25 + 0.25 * (Math.min(2, s.seats) - 1), lean: 0, floor: 0 };
    case 'magic_carpet':
      return { up: 2.3, low: -0.4, neck: 0, slim: 1.25, half: 1.25, lean: 0, floor: 0 };
    case 'funicular':
      return { up: 5.7, low: -0.1, neck: 0, slim: TRAIN.a + 0.5, half: TRAIN.a + 0.5, lean: 0, floor: 0 };
    default:
      return { up: 0.5, low: s.seat + 2.5, neck: 1.5, slim: 0.6, half: chairWidth(s.seats) / 2 + (s.bubble ? 0.06 : 0) + 1.5, lean: CHAIR_SWING, floor: s.seat + 2.5 };
  }
}

/** Half width that is needed `d` metres below the rope. */
export const widthAt = (s: Section, d: number): number => (d < s.neck ? s.slim : s.half) + Math.max(0, d) * s.lean;

export interface Way {
  lift: Lift;
  profile: Profile | null;
  rail: Rail | null;
}

export interface Reach {
  /** Index of the lift. */
  lift: number;
  /** How far the body stands inside, m. */
  depth: number;
  down: boolean;
  /** A point of the way that is met and its direction in plan. */
  x: number;
  z: number;
  dx: number;
  dz: number;
}

const CELL = 16;
const key = (i: number, k: number) => (i + 4096) * 8192 + k + 4096;

/** The space of the carriers of all lifts, on both ropes and over the whole length with the ways around the wheels. */
export class Envelope {
  /** Centre line of each way in plan with the height of the rope. */
  private readonly at: number[] = [];
  /** First node, section and lift of each piece. */
  private readonly piece: number[] = [];
  private readonly sections: Section[] = [];
  private readonly downs: boolean[] = [];
  private readonly cells = new Map<number, number[]>();

  /** `ground` is the height of the snow, on which carpets lie. */
  add(way: Way, index: number, ground: (x: number, z: number) => number): void {
    const { lift, profile: p, rail } = way;
    const spec = liftSpec(lift);
    if (rail) {
      this.open(sectionOf(spec, false), false);
      for (let i = 0; i < rail.x.length; i++) this.node(rail.x[i], rail.y[i], rail.z[i], index, i > 0);
      return;
    }
    if (!p) {
      const l = lift.line;
      const [ax, az, bx, bz] = [l[0], l[1], l[l.length - 2], l[l.length - 1]];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 4));
      this.open(sectionOf(spec, false), false);
      for (let i = 0; i <= n; i++) {
        const x = ax + ((bx - ax) * i) / n;
        const z = az + ((bz - az) * i) / n;
        this.node(x, ground(x, z), z, index, i > 0);
      }
      return;
    }
    const n = p.y.length;
    const g = spec.gauge / 2;
    const tram = spec.type === 'cable_car';
    // The cars of a cable car stop before the ends of the line; the others go round the wheels.
    const first = tram ? Math.floor(4 / p.step) : 0;
    const last = tram ? n - 1 - Math.floor(6 / p.step) : n - 1;
    const fine = Math.ceil(40 / p.step);
    const coarse = Math.max(1, Math.round(4 / p.step));
    for (const down of [false, true]) {
      const s = down ? -1 : 1;
      this.open(sectionOf(spec, down), down);
      for (let i = first, on = false; i <= last; i++) {
        if (i > first + fine && i < last - fine && (i - first) % coarse) continue;
        this.node(p.px[i] - p.dz[i] * g * s, p.y[i], p.pz[i] + p.dx[i] * g * s, index, on);
        on = true;
      }
      if (tram) continue;
      // Half of each wheel belongs to either side.
      for (const [i, dir] of [[0, -1], [n - 1, 1]] as const)
        for (let k = 0; k <= 4; k++) {
          const a = (k / 8) * Math.PI;
          const c = Math.cos(a) * g * s;
          const e = Math.sin(a) * g * dir;
          this.node(p.px[i] - p.dz[i] * c + p.dx[i] * e, p.y[i], p.pz[i] + p.dx[i] * c + p.dz[i] * e, index, k > 0);
        }
    }
  }

  private open(s: Section, down: boolean): void {
    this.sections.push(s);
    this.downs.push(down);
  }

  private node(x: number, y: number, z: number, lift: number, joined: boolean): void {
    const { at, piece, cells, sections } = this;
    const n = at.length;
    at.push(x, y, z);
    if (!joined) return;
    const s = sections[sections.length - 1];
    const r = widthAt(s, Math.min(s.low, 12));
    const id = piece.length;
    piece.push(n - 3, sections.length - 1, lift);
    for (let i = Math.floor((Math.min(x, at[n - 3]) - r) / CELL); i <= Math.floor((Math.max(x, at[n - 3]) + r) / CELL); i++)
      for (let k = Math.floor((Math.min(z, at[n - 1]) - r) / CELL); k <= Math.floor((Math.max(z, at[n - 1]) + r) / CELL); k++) {
        const c = cells.get(key(i, k));
        if (c) c.push(id);
        else cells.set(key(i, k), [id]);
      }
  }

  /**
   * Whether an upright body between two points in plan, `r` thick to all sides, stands in the way of a carrier; `low` and
   * `high` are its ends in the world. The lift `skip` does not count.
   */
  blocked(ax: number, az: number, bx: number, bz: number, r: number, low: number, high: number, skip = -1): boolean {
    return this.reach(ax, az, bx, bz, r, low, high, skip, true) !== null;
  }

  /** The deepest contact of such a body with the way of a carrier; with `any` the first one. */
  reach(ax: number, az: number, bx: number, bz: number, r: number, low: number, high: number, skip = -1, any = false): Reach | null {
    const { at, piece } = this;
    let out: Reach | null = null;
    const x0 = Math.floor((Math.min(ax, bx) - r) / CELL);
    const x1 = Math.floor((Math.max(ax, bx) + r) / CELL);
    const z0 = Math.floor((Math.min(az, bz) - r) / CELL);
    const z1 = Math.floor((Math.max(az, bz) + r) / CELL);
    for (let i = x0; i <= x1; i++)
      for (let k = z0; k <= z1; k++) {
        const c = this.cells.get(key(i, k));
        if (!c) continue;
        for (const id of c) {
          if (piece[id + 2] === skip) continue;
          const o = piece[id];
          const s = this.sections[piece[id + 1]];
          const d = between(ax, az, bx, bz, at[o], at[o + 2], at[o + 3], at[o + 5]);
          const y = at[o + 1] + (at[o + 4] - at[o + 1]) * share;
          if (y - high > s.low || y + s.up < low) continue;
          const depth = widthAt(s, Math.min(s.low, y - low)) + r - d;
          if (depth <= 0 || (out && depth <= out.depth)) continue;
          const l = Math.hypot(at[o + 3] - at[o], at[o + 5] - at[o + 2]) || 1;
          out = { lift: piece[id + 2], depth, down: this.downs[piece[id + 1]], x: at[o], z: at[o + 2], dx: (at[o + 3] - at[o]) / l, dz: (at[o + 5] - at[o + 2]) / l };
          if (any) return out;
        }
      }
    return out;
  }

  /** Calls `f` for every node of the ways: place, height of the rope, unit vector to the next node, section. */
  each(f: (x: number, y: number, z: number, dx: number, dz: number, s: Section, lift: number, down: boolean) => void): void {
    const { at, piece } = this;
    for (let id = 0; id < piece.length; id += 3) {
      const o = piece[id];
      const l = Math.hypot(at[o + 3] - at[o], at[o + 5] - at[o + 2]) || 1;
      f(at[o], at[o + 1], at[o + 2], (at[o + 3] - at[o]) / l, (at[o + 5] - at[o + 2]) / l, this.sections[piece[id + 1]], piece[id + 2], this.downs[piece[id + 1]]);
    }
  }
}

/** Share of the second segment at which it is nearest to the first, written by `between`. */
let share = 0;

/** Distance of two segments in plan. */
function between(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): number {
  const ux = bx - ax;
  const uz = bz - az;
  const vx = dx - cx;
  const vz = dz - cz;
  const v2 = vx * vx + vz * vz || 1e-9;
  const cross = ux * vz - uz * vx;
  if (Math.abs(cross) > 1e-9) {
    const s = ((cx - ax) * vz - (cz - az) * vx) / cross;
    const t = ((cx - ax) * uz - (cz - az) * ux) / cross;
    if (s >= 0 && s <= 1 && t >= 0 && t <= 1) {
      share = t;
      return 0;
    }
  }
  let best = Infinity;
  const end = (px: number, pz: number) => {
    const t = Math.max(0, Math.min(1, ((px - cx) * vx + (pz - cz) * vz) / v2));
    const d = Math.hypot(px - cx - vx * t, pz - cz - vz * t);
    if (d < best) {
      best = d;
      share = t;
    }
  };
  end(ax, az);
  const u2 = ux * ux + uz * uz;
  if (u2 < 1e-9) return best;
  end(bx, bz);
  for (const e of [0, 1]) {
    const px = cx + vx * e;
    const pz = cz + vz * e;
    const s = Math.max(0, Math.min(1, ((px - ax) * ux + (pz - az) * uz) / u2));
    const d = Math.hypot(px - ax - ux * s, pz - az - uz * s);
    if (d < best) {
      best = d;
      share = e;
    }
  }
  return best;
}
