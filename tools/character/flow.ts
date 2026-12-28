/*
 * How evenly knees and hips move from picture to picture while a skier changes from turn to turn, stops and comes to rest.
 */
import { neutralInput, SkierSim } from '../../src/physics';
import { PoseSolver } from '../../src/character/solver';
import type { TerrainSampler } from '../../src/core/types';
import { plane } from '../physics/lab';

type V = number[];
const DEG = 180 / Math.PI;
export const HZ = 60;
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: ArrayLike<number>, b: ArrayLike<number>): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const wrap = (a: number) => a - 360 * Math.round(a / 360);
const unit = (a: V): V => a.map((v) => v / (Math.hypot(...a) || 1));

/** Degrees of slope, km/h at the start, seconds of half a turn, steering key, share of the time it is held, seconds in all. */
export interface Turns { slope: number; kmh: number; half: number; key: number; hold?: number; seconds: number; stop?: number; real?: boolean }
export const RIDES: Record<string, Turns> = {
  'short 0.62 s': { slope: 13, kmh: 54, half: 0.62, key: 1, seconds: 12 },
  'turns 1.3 s': { slope: 13, kmh: 65, half: 1.3, key: 1, seconds: 12 },
  'turns 1.24 s, key let go': { slope: 13, kmh: 43, half: 1.24, key: 1, hold: 0.8, seconds: 12 },
  'wide 2 s': { slope: 13, kmh: 40, half: 2, key: 0.6, seconds: 12 },
  ...Object.fromEntries([8, 13, 20].flatMap((slope) => [30, 50, 80].map((kmh) => [`${slope} deg, ${kmh} km/h`, { slope, kmh, half: 1.3, key: 0.8, seconds: 5.5 }]))),
  'stop out of turns': { slope: 13, kmh: 43, half: 1.24, key: 1, hold: 0.8, seconds: 11, stop: 4.12 },
  'real slope': { slope: 0, kmh: 43.2, half: 1.24, key: 1, hold: 0.8, seconds: 13.6, real: true },
};

export interface Row { t: number; lean: number; edge: V; swivel: V; side: V; knee: V[]; foot: V[]; joint: V[]; neck: V; way: number; bend: V; hips: V; kmh: number; mode: string; g: number; len: number }

/** Way of a key and what the path does with it. */
export interface Key { t: number; dir: number; bend: number; after: number; x: number; z: number; vx: number; vz: number }

/** Where a ride on a real slope starts, and how long the next key is held there, as a share of half a turn. */
export interface Start { ground: TerrainSampler & { height(x: number, z: number): number }; sim: SkierSim; aim: (dir: number) => number }

export function follow(o: Turns, other: boolean, start?: Start): { rows: Row[]; keys: Key[] } {
  const e = other ? -1 : 1, t = start?.ground ?? plane({ slope: o.slope, hard: 0.6 }), sim = start?.sim ?? new SkierSim(t, { params: { ski: 'allmountain' } }), aim = start?.aim;
  if (!start) sim.reset(200, -500, Math.PI, o.kmh / 3.6);
  const input = neutralInput(), s = sim.state, q = new PoseSolver(3), rows: Row[] = [], keys: Key[] = [];
  q.ground = (x: number, z: number) => t.height(x, z);
  input.assist = 0.7;
  let steer = 0, held = 0, until = 0, turn = 0;
  for (let k = 0; k < o.seconds * HZ; k++) {
    const time = k / HZ, first = o.real ? 0 : 0.4, stop = o.stop !== undefined && time >= o.stop;
    if (stop) held = 0;
    else if (time >= first + turn * o.half - 1e-6) {
      held = (turn++ % 2 ? 1 : -1) * e * (o.real ? -1 : 1);
      const hold = aim ? aim(held) : (o.hold ?? 1);
      until = time + o.half * hold;
      keys.push({ t: time, dir: held, bend: 0, after: 0, x: s.com.x, z: s.com.z, vx: s.vel.x, vz: s.vel.z });
    } else if (time >= until) held = 0;
    const want = held * o.key;
    if (want * steer < 0) steer = 0;
    steer += Math.max(-1 / HZ / 0.16, Math.min(1 / HZ / 0.16, want - steer));
    input.steer = steer;
    input.brake = stop ? 1 : 0;
    sim.step(1 / HZ, input);
    q.update(s, 1 / HZ);
    const last = keys[keys.length - 1];
    if (last && Math.abs(time + 1 / HZ - last.t - 0.3) < 1e-6) {
      const v = Math.hypot(last.vx, last.vz), dx = s.com.x - last.x, dz = s.com.z - last.z;
      last.bend = ((-last.vz * dx + last.vx * dz) / v) * 100;
    }
    if (last && !last.after && s.lean * last.dir > 0.02) last.after = time + 1 / HZ - last.t;
    const { N, F, RT } = q as unknown as { N: V; F: V; RT: V }, local = (p: V) => [dot(p, RT), dot(p, N), dot(p, F)];
    const g = [0, 1].map((i) => {
      const l = q.legs[i], m = l.footB as unknown as V, line = sub(l.hip, l.ankle), ax = unit(line), fw = [-m[6], -m[7], -m[8]], kn = sub(l.knee, l.ankle);
      const e1 = unit(sub(fw, ax.map((c) => c * dot(fw, ax)))), e2 = cross(ax, e1);
      return {
        swivel: Math.atan2(dot(kn, e2), dot(kn, e1)) * DEG, side: dot(kn, RT) - (dot(line, RT) * dot(kn, ax)) / Math.hypot(...line), knee: local(kn),
        bend: Math.acos(Math.min(1, dot(unit(sub(l.hip, l.knee)), unit(kn)))) * DEG,
      };
    });
    const feet = [0, 1, 2].map((c) => (q.legs[0].ankle[c] + q.legs[1].ankle[c]) / 2);
    rows.push({ t: time, lean: s.lean * DEG, edge: s.skis.map((k2) => k2.edge * DEG), swivel: g.map((c) => c.swivel), side: g.map((c) => c.side), knee: g.map((c) => c.knee), joint: [q.legs[0].knee, q.legs[1].knee, q.legs[0].hip, q.legs[1].hip].map((p) => [...p]), foot: q.legs.map((l) => [...l.ankle]), neck: [0, 1, 2].map((c) => (q.arms[0].shoulder[c] + q.arms[1].shoulder[c]) / 2), way: Math.atan2(F[0], -F[2]) * DEG, bend: g.map((c) => c.bend), hips: local(sub(q.pelvis, feet)), kmh: s.speed * 3.6, mode: s.mode, g: s.g, len: Math.hypot(...feet) });
  }
  return { rows, keys };
}

/** Largest values: turn of the knee around the line from hip to ankle per picture, second differences in mm, distances in cm. */
export const LIMIT = { swivel: 3, knee: 8, hips: 8, side: 6, feet: 8, body: 8, trunk: 8, turn: 0.8 };
export type Measure = keyof typeof LIMIT;
export const MEASURES = Object.keys(LIMIT) as Measure[];

/** Second difference of a point over three pictures, mm. */
export const jerk = (a: V, b: V, c: V) => Math.hypot(...c.map((v, j) => v - 2 * b[j] + a[j])) * 1000;

export interface Flow { worst: Record<Measure | 'bend' | 'speed', number>; at: Record<Measure | 'bend' | 'speed', number>; over: Record<Measure, number>; pictures: number; twice: number; from: number }

/** Largest values from the second turn on, or from the brake on. */
export function measure(o: Turns, rows: Row[]): Flow {
  const from = Math.round((o.stop ?? 0.4 + o.half) * HZ), zero = () => ({ swivel: 0, knee: 0, hips: 0, side: 0, feet: 0, body: 0, trunk: 0, turn: 0 });
  const w = { ...zero(), bend: 0, speed: 0 }, at = { ...w }, over = zero(), sides = [0, 0], flips = [0, 0];
  const put = (n: keyof typeof w, v: number, k: number) => { if (v > w[n]) { w[n] = v; at[n] = k; } };
  let twice = 0, lean = 0;
  for (let k = from; k < rows.length; k++) {
    const [a, b, c] = [rows[k - 2], rows[k - 1], rows[k]];
    const v = { ...zero(), hips: jerk(a.hips, b.hips, c.hips), feet: Math.max(jerk(a.foot[0], b.foot[0], c.foot[0]), jerk(a.foot[1], b.foot[1], c.foot[1])), trunk: jerk(a.neck, b.neck, c.neck), turn: Math.abs(wrap(wrap(c.way - b.way) - wrap(b.way - a.way))) };
    for (const i of [0, 1]) {
      if (Math.min(b.bend[i], c.bend[i]) > 12) v.swivel = Math.max(v.swivel, Math.abs(c.swivel[i] - b.swivel[i]));
      v.knee = Math.max(v.knee, jerk(a.knee[i], b.knee[i], c.knee[i]));
      v.body = Math.max(v.body, jerk(a.joint[i], b.joint[i], c.joint[i]), jerk(a.joint[i + 2], b.joint[i + 2], c.joint[i + 2]));
      v.side = Math.max(v.side, Math.abs(c.side[i]) * 100);
      put('bend', Math.abs(c.bend[i] - b.bend[i]) * HZ, k);
      const side = c.swivel[i] > 4 ? 1 : c.swivel[i] < -4 ? -1 : 0;
      if (side && side !== sides[i]) { if (sides[i] && ++flips[i] > 1) twice++; sides[i] = side; }
    }
    for (const n of MEASURES) { put(n, v[n], k); if (v[n] > LIMIT[n]) over[n]++; }
    put('speed', Math.hypot(...sub(c.hips, b.hips)) * HZ, k);
    if (Math.sign(c.lean - b.lean) !== lean && Math.abs(c.lean) > 12) { lean = Math.sign(c.lean - b.lean); flips.fill(0); }
  }
  return { worst: w, at, over, pictures: rows.length - from, twice, from };
}
