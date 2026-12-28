import { describe, expect, it } from 'vitest';
import { PoseSolver } from '../src/character/solver';
import { SkierSim, neutralInput } from '../src/physics';
import { ABDOMEN, ARM, CHEST, FORE, HEAD, NB, SHANK, THIGH } from '../src/physics/fallbody';
import { Mesh, NETS } from '../src/physics/net';
import { Walker } from '../src/physics/walk';
import { G } from '../src/physics/params';
import { makeSyntheticResort } from '../src/world/synthetic';
import { DEFAULT_SNOW, Terrain } from '../src/world/terrain';

const DT = 1 / 60;
/** Centre of mass of the standing skier over the snow, m. */
const STANDING = 0.88;
/** Near and far joint of every limb bone, in the order of the ragdoll points. */
const BONES = [[3, 4], [4, 5], [6, 7], [7, 8], [9, 10], [10, 11], [12, 13], [13, 14]];
/** Joints of the body, by the number of the segment below them. */
const JOINTS = [ABDOMEN, CHEST, HEAD, ARM, ARM + 1, FORE, FORE + 1, THIGH, THIGH + 1, SHANK, SHANK + 1];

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
  const out = { cause: '', energy: 0, climb: -9, jump: 0, turn: 0, bone: 0, bend: 0, deep: 0, steep: 0, rest: 0, rise: 0, up: 0, slowing: 0 };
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
      if (s.speed >= 0.4 && !out.rise) out.rest = 0;
      else if (!out.rest) out.rest = t;
      if (!out.rise && sim.ragdoll.phase === 'rise') out.rise = t;
      const lying = s.speed > 0;
      if (lying) {
        energies.push(e.kinetic + e.mass * G * e.height);
        const last = energies[energies.length - 1];
        for (const x of energies.slice(-7)) out.energy = Math.max(out.energy, (last - x) / first);
        out.climb = Math.max(out.climb, above(s.com.x, s.com.y, s.com.z) - height);
        BONES.forEach((b, i) => (out.bone = Math.max(out.bone, Math.abs(length(b) / bones[i] - 1))));
          /* What the last pose of the skiing model exceeds is given back within the first tenths. */
          if (t > 0.3) for (const j of JOINTS) out.bend = Math.max(out.bend, (sim.ragdoll.excess(j) * 180) / Math.PI);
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
      expect(r.deep).toBeLessThan(0.2);
      /* A ski may lean on the trunk. */
      if (f.cause !== 'tree') expect(r.steep).toBeLessThan(45);
      expect(r.up).toBeGreaterThan(0);
      /* Lying for a moment, longer when dazed by a hard blow, and getting up */
      expect(r.rise - r.rest).toBeGreaterThan(0.1);
      expect(r.rise - r.rest).toBeLessThan(2.5);
      expect(r.up - r.rise).toBeGreaterThan(1.5);
      expect(r.up - r.rise).toBeLessThan(3.5);
      if (f.speed < 2) expect(r.up).toBeLessThan(6);
    });

  /* Air drag is already taken off. */
  it('slides with the friction of clothing on a groomed slope', () => {
    const a = run({ slope: 10, speed: 14, steer: 0.7, cause: 'grip' }).slowing;
    const mu = (a / G + Math.sin(Math.PI / 18)) / Math.cos(Math.PI / 18);
    expect(mu).toBeGreaterThan(0.25);
    expect(mu).toBeLessThan(0.45);
  });

  it('keeps momentum and angular momentum without outer forces', () => {
    const { sim, tick } = falling({ slope: 14, speed: 15, steer: 0.8, cause: 'grip' });
    sim.ragdoll.body.free = true;
    const a = momentum(sim);
    for (let k = 0; k < 120; k++) tick();
    const b = momentum(sim), change = (i: number) => Math.hypot(b[i] - a[i], b[i + 1] - a[i + 1], b[i + 2] - a[i + 2]);
    expect(change(0) / Math.hypot(a[0], a[1], a[2])).toBeLessThan(1e-6);
    expect(change(3)).toBeLessThan(0.01 * Math.max(5, Math.hypot(a[3], a[4], a[5])));
  });

  it('is caught by a net that gives way', () => {
    const { sim, tick } = falling({ slope: 14, speed: 20, cause: '' }), s = sim.state, m = new Mesh();
    sim.crash('net', { nx: 0, nz: -1, depth: 0.28 });
    m.law = NETS.B;
    m.rows = 2;
    m.gap = 2.2;
    m.x = s.com.x;
    m.z = s.com.z + 0.3;
    m.nx = 0;
    m.nz = -1;
    sim.ragdoll.mesh = m;
    let most = 0, last = s.vel.z;
    for (let k = 0; k < 60 * 6; k++) {
      m.top = s.com.y + 2;
      tick();
      if (s.mode === 'crash') most = Math.max(most, (last - s.vel.z) / DT);
      last = s.vel.z;
    }
    /* Two rows of poles take up the energy of 20 m/s over several metres; a trunk would stop it within half a metre. */
    expect(s.speed).toBeLessThan(1);
    expect(m.depth[0]).toBeGreaterThan(1.5);
    expect(m.depth[0]).toBeLessThan(9);
    expect(most).toBeLessThan(260);
  });

  it('is hardly slowed by a marker but shares its momentum with a person', () => {
    const after = (cause: string) => {
      const { sim, tick } = falling({ slope: 0, speed: 12, cause: '' });
      sim.crash(cause, { nx: 0, nz: -1, depth: 0.1, vx: 0, vz: 0 });
      for (let k = 0; k < 18; k++) tick();
      return Math.hypot(sim.state.vel.x, sim.state.vel.z);
    };
    expect(after('marker')).toBeGreaterThan(10);
    expect(after('person')).toBeLessThan(9);
    expect(after('person')).toBeGreaterThan(4);
  });

  it('lets go of the skis that somebody on foot carries', () => {
    const terrain = slope(12), sim = new SkierSim(terrain), pose = new PoseSolver(1), s = sim.state;
    pose.ground = (x, z) => terrain.height(x, z);
    sim.seen = pose.shape;
    sim.reset(0, -700, Math.PI / 2, 0);
    const walker = new Walker(terrain, () => null);
    walker.takeOff(s);
    for (let k = 0; k < 60 * 6; k++) {
      walker.step(1 / 60, { forward: k > 250 ? 1 : 0, turn: 0, face: null }, s);
      pose.update(s, DT);
    }
    expect(walker.phase).toBe('walk');
    const carried = pose.skis.map((k) => [k.pos[0] + s.com.x, k.pos[1] + s.com.y, k.pos[2] + s.com.z]);
    const head = s.com.y + pose.head[1];
    for (const k of carried) expect(k[1]).toBeGreaterThan(terrain.height(k[0], k[2]) + 1);
    sim.fromFeet();
    sim.crash('collision', { nx: 0, nz: 1, depth: 0.05, r: 0.2, x: s.com.x, z: s.com.z - 0.43, vx: 0, vz: 8 });
    expect(s.carry).toBe(0);
    expect(Math.abs(s.ragdoll[1] - head)).toBeLessThan(0.25);
    for (let i = 0; i < 2; i++) {
      expect(sim.ragdoll.attached(i)).toBe(false);
      const p = s.skis[i].pos;
      expect(Math.hypot(p.x - carried[i][0], p.y - carried[i][1], p.z - carried[i][2])).toBeLessThan(0.15);
    }
    sim.getsUp = false;
    for (let k = 0; k < 60 * 4; k++) sim.step(1 / 60, neutralInput());
    for (const k of s.skis) expect(Math.abs(k.pos.y - terrain.height(k.pos.x, k.pos.z))).toBeLessThan(0.3);
  });

  it('stays down until it is told to get up and says how things lie', () => {
    const { sim, tick } = falling({ slope: 10, speed: 8, steer: 0.7, cause: 'grip' });
    sim.getsUp = false;
    let k = 0;
    while (!sim.ragdoll.rest.still && k++ < 60 * 15) tick();
    const lies = sim.ragdoll.rest;
    expect(lies.still).toBe(true);
    for (let i = 0; i < 30; i++) tick();
    expect(sim.state.mode).toBe('crash');
    expect(sim.ragdoll.up.active).toBe(false);
    for (let i = 0; i < 2; i++) {
      expect(Math.abs(lies.skis[i * 3 + 1] - sim.terrain.height(lies.skis[i * 3], lies.skis[i * 3 + 2]))).toBeLessThan(0.8);
      expect(Math.hypot(lies.headings[i * 3], lies.headings[i * 3 + 1], lies.headings[i * 3 + 2])).toBeCloseTo(1, 5);
    }
    sim.standUp();
    for (let i = 0; i < 60 * 5 && (sim.state.mode as string) === 'crash'; i++) tick();
    expect(sim.state.mode).toBe('idle');
  });

  it('never falls the same way twice', () => {
    const end = (steer: number) => {
      const { sim, tick } = falling({ slope: 14, speed: 14, steer, cause: 'grip' });
      for (let k = 0; k < 90; k++) tick();
      return Array.from(sim.state.ragdoll, (v, i) => v - [sim.state.com.x, sim.state.com.y, sim.state.com.z][i % 3]);
    };
    /* a hundredth more of the key: some falls start alike, but the usual one soon looks different */
    const apart = [0.5, 0.6, 0.7, 0.8, 0.9].map((steer) => {
      const a = end(steer), b = end(steer + 0.01);
      return Math.max(...a.map((v, i) => Math.abs(v - b[i])));
    });
    expect(apart.sort((x, y) => x - y)[2]).toBeGreaterThan(0.05);
  });
});

/** A skier who has just fallen, or who is about to if no cause is given. */
function falling(f: Fall) {
  const sim = new SkierSim(slope(f.slope)), input = neutralInput();
  input.assist = 0.7;
  input.steer = f.steer ?? 0;
  sim.reset(0, -700, Math.PI, f.speed);
  const tick = () => sim.step(DT, input);
  for (let k = 0; k < 60; k++) tick();
  if (f.cause) sim.crash(f.cause);
  return { sim, tick };
}

/** Momentum and angular momentum about the common centre of mass. */
function momentum(sim: SkierSim): number[] {
  const { mass, inertia, x, v, w, rot: R } = sim.ragdoll.body.tree, c = [0, 0, 0], p = [0, 0, 0], L = [0, 0, 0];
  let m = 0;
  for (let i = 0; i < NB; i++) {
    m += mass[i];
    for (let k = 0; k < 3; k++) {
      c[k] += mass[i] * x[i * 3 + k];
      p[k] += mass[i] * v[i * 3 + k];
    }
  }
  for (let i = 0; i < NB; i++) {
    const d = [0, 1, 2].map((k) => x[i * 3 + k] - c[k] / m), u = [0, 1, 2].map((k) => v[i * 3 + k] - p[k] / m);
    for (let k = 0; k < 3; k++) {
      const a = (k + 1) % 3, b = (k + 2) % 3;
      L[k] += mass[i] * (d[a] * u[b] - d[b] * u[a]);
      const spin = (R[i * 9 + k * 3] * w[i * 3] + R[i * 9 + k * 3 + 1] * w[i * 3 + 1] + R[i * 9 + k * 3 + 2] * w[i * 3 + 2]) * inertia[i * 3 + k];
      for (let a2 = 0; a2 < 3; a2++) L[a2] += spin * R[i * 9 + k * 3 + a2];
    }
  }
  return [...p, ...L];
}
