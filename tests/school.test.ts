import { describe, expect, it } from 'vitest';
import type { ControlInput, Resort, SkierState, TerrainSampler } from '../src/core/types';
import { Obstacles } from '../src/game/obstacles';
import { School } from '../src/game/school';
import { LESSONS, type Lesson } from '../src/ui/lessons';

const DT = 1 / 60;
const SLOPE = 0.15;

/** Even slope falling to the north (heading 0). */
const terrain = {
  height: (_x: number, z: number) => z * SLOPE,
  surface: (_x: number, z: number, o: { h: number; nx: number; ny: number; nz: number }) => {
    const n = Math.hypot(1, SLOPE);
    o.h = z * SLOPE;
    o.nx = 0;
    o.ny = 1 / n;
    o.nz = -SLOPE / n;
    return o;
  },
} as unknown as TerrainSampler;

const input = { jump: false } as ControlInput;

function skier(): SkierState {
  const ski = () => ({ load: 400, edge: 0, slip: 0, contact: true, fwd: { x: 0, y: 0, z: -1 }, segments: new Float32Array(0) });
  const none = { x: 0, y: 0, z: 0 };
  return {
    mode: 'ski',
    com: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    heading: 0,
    speed: 0,
    skis: [ski(), ski()],
    flexion: [0.3, 0.3],
    foreAft: 0.02,
    curvature: 0,
    wedge: 0,
    tuck: 0,
    skid: 0,
    lean: 0,
    angulation: 0,
    counter: 0,
    g: 1,
    airTime: 0,
    forces: { gravity: none, snowNormal: { x: 0, y: 800, z: 0 }, snowLateral: none, friction: { ...none }, drag: none },
  } as unknown as SkierState;
}

/** Moves the skier along a course angle at a speed for a time. */
function ride(school: School, s: SkierState, time: number, speed: number, rate = 0): boolean {
  let completed = false;
  for (let t = 0; t < time; t += DT) {
    s.heading += rate * DT;
    s.speed = speed;
    s.vel.x = Math.sin(s.heading) * speed;
    s.vel.z = -Math.cos(s.heading) * speed;
    s.vel.y = s.vel.z * SLOPE;
    s.com.x += s.vel.x * DT;
    s.com.z += s.vel.z * DT;
    s.curvature = speed > 0 ? rate / speed : 0;
    completed = school.update(s, input, DT) || completed;
  }
  return completed;
}

function only(id: string, step: number): School {
  const lesson = LESSONS.find((l) => l.id === id) as Lesson;
  return new School({ ...lesson, steps: [lesson.steps[step]] }, 0, 'sk', terrain);
}

function load(s: SkierState, left: number): void {
  s.skis[0].load = 800 * left;
  s.skis[1].load = 800 * (1 - left);
}

describe('ski school', () => {
  it('accepts a centred stance and refuses sitting back', () => {
    const a = only('stance', 0);
    const s = skier();
    s.foreAft = -0.1;
    ride(a, s, 8, 4);
    expect(a.done).toBe(false);
    expect(a.view.tone).toBe('fix');
    s.foreAft = 0.03;
    ride(a, s, 5.3, 4);
    expect(a.done).toBe(true);
  });

  it('adds up the time in the wedge over several presses', () => {
    const a = only('wedge', 0);
    const s = skier();
    for (let i = 0; i < 2; i++) {
      s.wedge = 1;
      ride(a, s, 1.6, 4);
      expect(a.done).toBe(i === 1);
      s.wedge = 0;
      ride(a, s, 2, 4);
    }
  });

  it('does not take the stance of a braking skier for sitting back', () => {
    const tone = (braking: number) => {
      const a = only('wedge', 1);
      const s = skier();
      s.wedge = 0.7;
      s.foreAft = -0.2;
      s.forces.friction.z = braking;
      ride(a, s, 9, 3);
      return a.view.tone;
    };
    expect(tone(180)).not.toBe('fix');
    expect(tone(0)).toBe('fix');
  });

  it('counts two wedge stops', () => {
    const a = only('wedge', 2);
    const s = skier();
    s.wedge = 0.7;
    ride(a, s, 1, 5);
    ride(a, s, 0.5, 0.1);
    expect(a.done).toBe(false);
    ride(a, s, 1, 5);
    ride(a, s, 0.5, 0.1);
    expect(a.done).toBe(true);
  });

  it('counts alternating wedge turns only with weight on the outside ski', () => {
    const run = (outside: number) => {
      const a = only('wedge-turn', 2);
      const s = skier();
      s.wedge = 0.5;
      for (let i = 0; i < 7; i++) {
        const dir = i % 2 ? -1 : 1;
        load(s, dir > 0 ? outside : 1 - outside);
        ride(a, s, 2, 4, dir * 0.5);
      }
      return a.done;
    };
    expect(run(0.68)).toBe(true);
    expect(run(0.45)).toBe(false);
  });

  it('knows a hockey stop to the left from one to the right', () => {
    for (const [step, dir, ok] of [
      [1, -1, true],
      [1, 1, false],
      [2, 1, true],
      [2, -1, false],
    ] as const) {
      const a = only('sideslip', step);
      const s = skier();
      ride(a, s, 0.5, 8);
      // The skis pivot across while the body keeps travelling down the slope.
      for (let t = 0; t < 1.6; t += DT) {
        s.speed = Math.max(0, 8 - t * 6);
        s.heading = dir * Math.min(1.45, t * 4);
        s.vel.x = 0;
        s.vel.z = -s.speed;
        a.update(s, input, DT);
      }
      expect(a.done, `step ${step} dir ${dir}`).toBe(ok);
    }
  });

  it('accepts a carved turn and refuses a skidded one', () => {
    for (const [skid, ok] of [
      [0.12, true],
      [0.6, false],
    ] as const) {
      const a = only('carving', 1);
      const s = skier();
      s.skid = skid;
      s.skis[0].edge = 0.7;
      load(s, 0.75);
      ride(a, s, 2.2, 10, 0.6);
      expect(a.done).toBe(ok);
    }
  });

  it('needs a take-off and air time for the jump', () => {
    const a = only('bumps', 1);
    const s = skier();
    ride(a, s, 0.5, 8);
    const hop = { jump: true } as ControlInput;
    a.update(s, hop, DT);
    s.mode = 'air';
    for (let t = 0; t < 0.6; t += DT) {
      s.airTime = t;
      a.update(s, input, DT);
    }
    s.mode = 'ski';
    s.flexion = [0.6, 0.6];
    ride(a, s, 0.7, 8);
    expect(a.done).toBe(true);
  });

  it('has a text and a check for every step of every lesson', () => {
    for (const [i, l] of LESSONS.entries()) {
      const a = new School(l, i, 'en', terrain);
      const s = skier();
      ride(a, s, 0.2, 5, 0.2);
      expect(Number.isFinite(a.view.progress)).toBe(true);
      expect(a.view.steps.length).toBe(l.steps.length);
      for (let k = 0; k < l.steps.length; k++) {
        const one = new School({ ...l, steps: [l.steps[k]] }, i, 'sk', terrain);
        ride(one, skier(), 0.1, 5, 0.1);
        expect(Number.isFinite(one.view.progress), `${l.id} ${k}`).toBe(true);
      }
    }
  });
});

describe('obstacles', () => {
  const resort = {
    meta: {
      lifts: [],
      buildings: [{ poly: [40, 40, 60, 40, 60, 50, 40, 50], height: 5 }],
    },
    rasters: { trees: new Float32Array([10, 10, 20, 0, -300, 5, 12, 0]) },
  } as unknown as Resort;
  const o = new Obstacles(resort, () => 0, [100, 0, 0.6], { count: 0, at: new Float32Array(0), up: new Uint8Array(0) });

  it('finds a trunk, a tower and a wall, and nothing in the open', () => {
    expect(o.query(10.3, 10, 0.3)?.kind).toBe('tree');
    expect(o.query(11.2, 10, 0.3)).toBeNull();
    expect(o.query(100.5, 0.2, 0.3)?.kind).toBe('pylon');
    expect(o.query(0, 0, 0.3)).toBeNull();
    expect(o.query(25, 25, 0.3)).toBeNull();
  });

  it('pushes out of a building by the shortest way', () => {
    const outside = o.query(50, 39.9, 0.3);
    expect(outside?.kind).toBe('building');
    expect(outside?.nz).toBeCloseTo(-1);
    expect(outside?.depth).toBeCloseTo(0.2);
    const inside = o.query(50, 40.5, 0.3);
    expect(inside?.nz).toBeCloseTo(-1);
    expect(inside?.depth).toBeCloseTo(0.8);
  });

  it('knows where a house blocks the view and that one can look over it', () => {
    const flat = () => 0;
    expect(o.sight(50, 30, 50, 45, 1, flat)).toBeCloseTo(10 / 15);
    expect(o.sight(50, 30, 50, 45, 20, flat)).toBe(1);
    expect(o.sight(20, 30, 20, 60, 1, flat)).toBe(1);
    expect(o.sight(50, 70, 50, 20, 1, flat)).toBeCloseTo(0.4);
  });
});
