import { describe, expect, it } from 'vitest';
import { PoseSolver } from '../src/character/solver';
import { SkierSim, neutralInput } from '../src/physics';
import { G } from '../src/physics/params';
import { makeSyntheticResort } from '../src/world/synthetic';
import { DEFAULT_SNOW, Terrain } from '../src/world/terrain';

const DT = 1 / 60;
/** Centre of mass of the standing skier over the snow, m. */
const STANDING = 0.88;
/** Near and far joint of every limb bone, in the order of the ragdoll points. */
const BONES = [[3, 4], [4, 5], [6, 7], [7, 8], [9, 10], [10, 11], [12, 13], [13, 14]];
/** Knees and elbows among the joints of the ragdoll. */
const HINGES = [4, 5, 8, 9];

interface Fall {
  slope: number;
  speed: number;
  steer?: number;
  cause?: string;
  /** Jump with a forward somersault instead of a given cause. */
  flip?: boolean;
}

const slopes = new Map<number, Terrain>();
function slope(deg: number): Terrain {
  let t = slopes.get(deg);
  if (!t) slopes.set(deg, (t = new Terrain(makeSyntheticResort({ slopeDeg: deg, plane: true, groomedAll: true }), DEFAULT_SNOW)));
  return t;
}

/** Joints and skis as they are drawn, from the centre of mass. */
function drawn(p: PoseSolver): number[] {
  const all = [p.head, p.neck, p.pelvis, ...p.arms.flatMap((a) => [a.shoulder, a.elbow, a.wrist]), ...p.legs.flatMap((l) => [l.hip, l.knee, l.ankle]), ...p.skis.map((s) => s.pos)];
  return all.flatMap((v) => [v[0], v[1], v[2]]);
}

function run(f: Fall) {
  const terrain = slope(f.slope), sim = new SkierSim(terrain), pose = new PoseSolver(1), input = neutralInput(), s = sim.state;
  pose.ground = (x, z) => terrain.height(x, z);
  sim.seen = pose.shape;
  input.assist = 0.7;
  input.steer = f.steer ?? 0;
  sim.reset(0, -700, Math.PI, f.speed);
  const surf = { h: 0, nx: 0, ny: 1, nz: 0 };
  const above = (x: number, y: number, z: number) => {
    terrain.surface(x, z, surf);
    return (y - surf.h) * surf.ny;
  };
  const length = (b: number[]) => Math.hypot(s.ragdoll[b[0] * 3] - s.ragdoll[b[1] * 3], s.ragdoll[b[0] * 3 + 1] - s.ragdoll[b[1] * 3 + 1], s.ragdoll[b[0] * 3 + 2] - s.ragdoll[b[1] * 3 + 2]);
  const out = { cause: '', energy: 0, climb: -9, jump: 0, turn: 0, bone: 0, bend: 0, deep: 0, steep: 0, rest: 0, up: 0, slowing: 0 };
  const energies: number[] = [], buried = new Float64Array(19);
  let before: number[] = [], earlier: number[] = [], bones: number[] = [], t = -1, first = 0, height = 0, v1 = 0;
  for (let k = 0; k < 60 * 20; k++) {
    if (f.flip) {
      input.jump = k > 12 && k < 36;
      input.airPitch = k > 36 ? -1 : 0;
    }
    const v0 = s.speed, y0 = s.com.y, h0 = above(s.com.x, s.com.y, s.com.z);
    if (f.cause && k === 60) sim.crash(f.cause);
    sim.step(DT, input);
    pose.update(s, DT);
    const now = drawn(pose);
    const move = (a: number[], b: number[]) => Math.max(...a.map((_, i) => (i % 3 ? 0 : Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]))));
    if (s.mode === 'crash') {
      const e = sim.ragdoll.energy();
      if (t < 0) {
        t = 0;
        out.cause = s.crashReason;
        out.jump = move(now, before);
        out.turn = move(before, earlier);
        bones = BONES.map(length);
        first = e.mass * (v0 * v0 / 2 + G * h0);
        /* Whoever leans into a turn is thrown over the skis as over a stilt, so up to standing height the rise costs only speed. */
        height = Math.max(h0, STANDING);
        energies.push(e.mass * (v0 * v0 / 2 + G * y0));
      } else t += DT;
      if (Math.abs(t - 0.5) < DT / 2) v1 = s.speed;
      if (Math.abs(t - 2) < DT / 2) out.slowing = (v1 - s.speed) / 1.5 - (0.21 * v1 * s.speed) / e.mass;
      if (s.speed < 0.4 && !out.rest) out.rest = t;
      const lying = s.speed > 0;
      if (lying) {
        energies.push(e.kinetic + e.mass * G * e.height);
        const last = energies[energies.length - 1];
        for (const x of energies.slice(-7)) out.energy = Math.max(out.energy, (last - x) / first);
        out.climb = Math.max(out.climb, above(s.com.x, s.com.y, s.com.z) - height);
        BONES.forEach((b, i) => (out.bone = Math.max(out.bone, Math.abs(length(b) / bones[i] - 1))));
        for (const j of HINGES) out.bend = Math.max(out.bend, (sim.ragdoll.excess(j) * 180) / Math.PI);
      }
      const points: number[][] = [];
      for (let i = 0; i < 45; i += 3) points.push([s.ragdoll[i], s.ragdoll[i + 1], s.ragdoll[i + 2], 0.03]);
      for (const q of s.skis) for (const l of [0.8, -0.75]) points.push([q.pos.x + q.fwd.x * l, q.pos.y + q.fwd.y * l, q.pos.z + q.fwd.z * l, 0.05]);
      points.forEach((p, i) => {
        const d = -above(p[0], p[1], p[2]);
        buried[i] = d > p[3] ? buried[i] + DT : 0;
        out.deep = Math.max(out.deep, buried[i]);
      });
      if (s.speed < 1)
        for (const q of s.skis) {
          terrain.surface(q.pos.x, q.pos.z, surf);
          out.steep = Math.max(out.steep, (Math.asin(Math.abs(q.fwd.x * surf.nx + q.fwd.y * surf.ny + q.fwd.z * surf.nz)) * 180) / Math.PI);
        }
    } else if (t >= 0) {
      out.up = t;
      break;
    }
    earlier = before;
    before = now;
  }
  return out;
}

const falls: Record<string, Fall> = {
  'lost grip in a carved turn at 60 km/h': { slope: 14, speed: 17, steer: 0.9, cause: 'grip' },
  'caught edge in a turn': { slope: 14, speed: 14, steer: 0.6, cause: 'edge' },
  'caught edge straight ahead': { slope: 14, speed: 14, cause: 'edge' },
  'tree at 40 km/h': { slope: 14, speed: 10, cause: 'tree' },
  'another skier': { slope: 14, speed: 8, cause: 'collision' },
  'lost balance at walking pace': { slope: 6, speed: 1.5, steer: 0.5, cause: 'balance' },
  'landing on the head': { slope: 14, speed: 14, flip: true },
};

describe('falls', () => {
  for (const [name, f] of Object.entries(falls))
    it(name, () => {
      const r = run(f);
      expect(r.cause).toBe(f.cause ?? 'landing');
      expect(r.energy).toBeLessThan(0.02);
      expect(r.climb).toBeLessThan(0.15);
      /* In a somersault the joints already travel round the centre of mass. */
      expect(r.jump).toBeLessThan(0.06 + (f.flip ? r.turn : 0));
      expect(r.bone).toBeLessThan(0.02);
      expect(r.bend).toBeLessThan(5);
      expect(r.deep).toBeLessThan(0.1);
      expect(r.steep).toBeLessThan(45);
      expect(r.up).toBeGreaterThan(0);
      expect(r.up - r.rest).toBeLessThan(3);
      if (f.speed < 2) expect(r.up).toBeLessThan(4);
    });

  /* Air drag is already taken off. */
  it('slides with the friction of clothing on a groomed slope', () => {
    const a = run({ slope: 10, speed: 14, steer: 0.7, cause: 'grip' }).slowing;
    const mu = (a / G + Math.sin(Math.PI / 18)) / Math.cos(Math.PI / 18);
    expect(mu).toBeGreaterThan(0.25);
    expect(mu).toBeLessThan(0.45);
  });
});
