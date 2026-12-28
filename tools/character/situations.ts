/* Every situation in which a skier is seen, skied by the simulation itself with the keys of a player. */
import { SkierSim, neutralInput } from '../../src/physics';
import { raceParams } from '../../src/physics/params';
import type { ControlInput, SurfaceSample } from '../../src/core/types';
import type { SkiType } from '../../src/core/ui';
import type { Terrain } from '../../src/world/terrain';
import { plane, softPlane } from '../physics/lab';
import { PoseSolver } from '../../src/character/solver';
import { measure, type Stance } from './angles';
import type { Scene } from './scenes';

const RAD = Math.PI / 180;
type Keys = Partial<Pick<ControlInput, 'steer' | 'brake' | 'wedge' | 'tuck' | 'push' | 'jump' | 'back'>>;

export interface Ride {
  slope: number;
  /** Direction of the skis at the start, degrees from the fall line, to the right. */
  dir?: number;
  v?: number;
  ski?: SkiType;
  /** Depth of settled snow off the piste, m. */
  soft?: number;
  /** Surface over the even slope: height at x across and d down the slope, m. */
  relief?: (x: number, d: number) => number;
  /** What is held from a time on. */
  keys?: [number, Keys][];
  /** Turns of this many seconds each, with this much of the steering key, held for this share of them; the first one goes to the left. A brake ends them. */
  turns?: [half: number, steer: number, hold?: number];
  /** A push from the side, m/s2 for a tenth of a second at a time. */
  shove?: [at: number, side: number, along: number];
  seconds: number;
  /** What the skier has learned, 0..1. */
  skill?: number;
  /** Mirrors keys and direction. */
  other?: boolean;
}

/** An even slope with a relief on it. */
function shaped(base: Terrain, relief: (x: number, d: number) => number): Terrain {
  const t = Object.create(base) as Terrain, h = (x: number, z: number) => relief(x - 200, z + 500);
  t.height = (x: number, z: number) => base.height(x, z) + h(x, z);
  t.surface = (x: number, z: number, out: SurfaceSample) => {
    base.surface(x, z, out);
    const e = 0.05, gx = -out.nx / out.ny + (h(x + e, z) - h(x - e, z)) / (2 * e), gz = -out.nz / out.ny + (h(x, z + e) - h(x, z - e)) / (2 * e), l = 1 / Math.hypot(gx, 1, gz);
    out.h += h(x, z);
    out.nx = -gx * l;
    out.ny = l;
    out.nz = -gz * l;
    return out;
  };
  return t;
}

export function ride(o: Ride): Scene {
  const e = o.other ? -1 : 1;
  let t = o.soft ? softPlane(o.slope, 'settled', o.soft) : plane({ slope: o.slope, hard: 0.6 });
  if (o.relief) t = shaped(t, o.relief);
  const race = o.ski && o.ski !== 'allmountain' && o.ski !== 'freeride';
  const sim = new SkierSim(t, { params: race ? raceParams(o.ski!) : { ski: o.ski ?? 'allmountain' } }), input = neutralInput();
  input.assist = 0.7;
  const heading = Math.PI + (o.dir ?? 0) * RAD * e;
  sim.reset(200, -500, heading, o.v ?? 0);
  if (o.skill !== undefined) sim.state.skill = o.skill;
  const m = -sim.state.forces.gravity.y / 9.81;
  let time = 0, steer = 0;
  return {
    state: sim.state, heading, ground: (x, z) => t.height(x, z),
    step(dt) {
      let k: Keys = {};
      for (const [from, v] of o.keys ?? []) if (time >= from) k = v;
      let want = k.steer ?? 0;
      if (o.turns && time > 0.4 && !k.brake) {
        const u = (time - 0.4) / o.turns[0];
        want = u % 1 < (o.turns[2] ?? 1) ? o.turns[1] * (Math.floor(u) % 2 ? 1 : -1) : 0;
      }
      want *= e;
      if (want * steer < 0) steer = 0;
      steer += Math.max(-dt / 0.16, Math.min(dt / 0.16, want - steer));
      input.steer = steer;
      input.brake = k.brake ?? 0;
      input.wedge = k.wedge ?? 0;
      input.tuck = k.tuck ?? 0;
      input.push = !!k.push;
      input.jump = !!k.jump;
      input.back = !!k.back;
      const s = o.shove;
      if (s && time >= s[0] && time < s[0] + 0.1) {
        const { right: r, fwd: f } = sim.state.skis[0];
        sim.applyForce(m * (r.x * s[1] * e + f.x * s[2]), m * (r.y * s[1] * e + f.y * s[2]), m * (r.z * s[1] * e + f.z * s[2]));
      }
      sim.step(dt, input);
      time += dt;
    },
  };
}

const dip = (at: number, long: number, deep: number) => (_x: number, d: number) => {
  const u = (d - at) / long;
  return u > 0 && u < 1 ? -deep * Math.sin(Math.PI * u) ** 2 : 0;
};
const waves = (from: number, long: number, high: number) => (_x: number, d: number) => (d < from ? 0 : high * Math.sin(((d - from) / long) * Math.PI) ** 2);
const lip = (at: number, high: number) => (_x: number, d: number) => {
  const u = (d - at + 9) / 9, v = (d - at) / 3;
  return u <= 0 || v >= 1 ? 0 : v < 0 ? high * u * u * u : high * (1 - v * v * (3 - 2 * v));
};

/** All rides by name. Turning ones last for three turns to each side after the first, so that the rhythm is there. */
export const RIDES: Record<string, Ride> = {
  rest: { slope: 0, seconds: 8 },
  wait: { slope: 0, seconds: 60 },
  across6: { slope: 6, dir: 90, seconds: 8 },
  across12: { slope: 12, dir: 90, seconds: 8 },
  across25: { slope: 25, dir: 90, seconds: 8 },
  across35: { slope: 35, dir: 90, seconds: 8 },
  stopped: { slope: 14, v: 9, keys: [[0.4, { brake: 1 }]], seconds: 9 },
  push: { slope: 0, keys: [[0.5, { push: true }]], seconds: 8 },
  slow: { slope: 5, v: 4, seconds: 4 },
  fast: { slope: 14, v: 17, seconds: 4 },
  dip: { slope: 14, v: 17, relief: dip(24, 34, 1.6), seconds: 4 },
  tuck: { slope: 12, v: 15, keys: [[0.5, { tuck: 1 }]], seconds: 5 },
  tuckfast: { slope: 20, v: 26, ski: 'downhill', keys: [[0.4, { tuck: 1 }]], seconds: 5 },
  glide: { slope: 7, v: 3, keys: [[0, { wedge: 0.5 }]], seconds: 6 },
  plough: { slope: 11, v: 5, keys: [[0, { wedge: 1 }]], seconds: 5 },
  ploughturn: { slope: 9, v: 4, keys: [[0, { wedge: 0.6 }], [1, { wedge: 0.6, steer: -0.8 }], [4, { wedge: 0.6, steer: 0.8 }]], seconds: 7 },
  traverse: { slope: 17, dir: 72, v: 7, seconds: 3.5 },
  sideslip: { slope: 22, dir: 90, keys: [[1.5, { wedge: 1 }]], seconds: 6 },
  slip35: { slope: 35, dir: 90, keys: [[1.5, { wedge: 1 }]], seconds: 5 },
  steep: { slope: 32, v: 7, turns: [1.4, 1], seconds: 9 },
  wide: { slope: 13, v: 11, turns: [2, 0.6], seconds: 12.4 },
  short: { slope: 17, v: 9, turns: [0.8, 0.6], seconds: 7 },
  carve40: { slope: 9, v: 11.5, turns: [1.7, 0.5], seconds: 9 },
  carve60: { slope: 13, v: 17, turns: [1.7, 0.75], seconds: 10 },
  carve80: { slope: 16, v: 22, turns: [1.9, 0.9], seconds: 11 },
  sl: { slope: 17, v: 13, ski: 'slalom', turns: [0.85, 1], seconds: 6.5 },
  gs: { slope: 18, v: 18, ski: 'giant', turns: [1.45, 1], seconds: 9.5 },
  dh: { slope: 18, v: 26, ski: 'downhill', turns: [2.3, 0.9], seconds: 12 },
  deep: { slope: 24, v: 10, ski: 'freeride', soft: 0.35, turns: [1.5, 0.8], seconds: 9.5 },
  quick: { slope: 13, v: 15, turns: [0.62, 1], seconds: 8 },
  calm: { slope: 13, v: 12, turns: [1.24, 1, 0.8], seconds: 10 },
  halt: { slope: 13, v: 12, turns: [1.24, 1, 0.8], keys: [[4.12, { brake: 1 }]], seconds: 10 },
  stop: { slope: 12, v: 12.5, keys: [[0.5, { brake: 1 }]], seconds: 6 },
  jump: { slope: 12, v: 11, keys: [[0.5, { jump: true }], [1.1, {}]], seconds: 3.2 },
  drop: { slope: 16, v: 15, relief: lip(22, 0.7), seconds: 4 },
  bumps: { slope: 10, v: 8, relief: waves(4, 5, 0.13), seconds: 5 },
  shoved: { slope: 10, v: 9, shove: [1, 36, -14], seconds: 3 },
  novice: { slope: 9, v: 4, skill: 0.1, keys: [[0, { wedge: 0.7 }], [1, { wedge: 0.7, steer: -0.7 }], [4, { wedge: 0.7, steer: 0.7 }]], seconds: 7 },
  novicerun: { slope: 7, v: 5, skill: 0.1, seconds: 4 },
};

/** Every drawn frame of a ride in numbers. */
export function film(name: string, seed = 3, other = false): Stance[] {
  const o = RIDES[name], scene = ride({ ...o, other }), q = new PoseSolver(seed), out: Stance[] = [];
  if (o.ski && o.ski !== 'allmountain' && o.ski !== 'freeride') q.skiMass = 4.5;
  q.ground = scene.ground;
  for (let k = 0; k < o.seconds * 60; k++) {
    scene.step(1 / 60);
    q.update(scene.state, 1 / 60);
    out.push(measure(q, scene.state, scene.ground, (k + 1) / 60));
  }
  return out;
}
