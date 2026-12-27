import { describe, expect, it } from 'vitest';
import type { RaceCourse, SkierState } from '../src/core/types';
import { crossGate, Path, setCourse } from '../src/game/gates';
import { Race } from '../src/game/race';
import { makeSyntheticResort } from '../src/world/synthetic';
import { Terrain } from '../src/world/terrain';

const resort = makeSyntheticResort();
const terrain = new Terrain(resort);
const course = (discipline: RaceCourse['discipline']): RaceCourse => ({ ...resort.meta.courses[0], discipline });

/** `inside`: how far the body leans over the turning pole while the skis keep to the line, metres. */
function fakeRun(discipline: RaceCourse['discipline'], fps: number, speed: number, sideways = 0, inside = 0) {
  const setup = setCourse(course(discipline), terrain);
  const events: string[] = [];
  const race = new Race(setup, (e) => events.push(e), 'test');
  const line = new Path(setup.raceLine);
  const p = { x: 0, z: 0, dx: 0, dz: 0 };
  line.at(0, p);
  const skis = [0, 1].map(() => ({ pos: { x: p.x, y: 0, z: p.z } }));
  const state = { com: { x: p.x, y: 0, z: p.z }, speed, mode: 'ski', skis } as unknown as SkierState;
  race.add('Player', state, true);
  let s = 0;
  for (let i = 0; i < 40000 && race.phase !== 'finished' && race.phase !== 'dsq'; i++) {
    if (race.started) s += speed / fps;
    line.at(s, p);
    const over = s > line.length ? s - line.length : 0;
    const x = p.x - p.dz * sideways + p.dx * over, z = p.z + p.dx * sideways + p.dz * over;
    const next = setup.gates[Math.min(race.view.gate, setup.gates.length - 1)];
    const lean = inside * next.turn;
    state.com.x = x - p.dz * lean;
    state.com.z = z + p.dx * lean;
    skis.forEach((ski, k) => {
      ski.pos.x = x - p.dz * (k - 0.5) * 0.25;
      ski.pos.z = z + p.dx * (k - 0.5) * 0.25;
    });
    race.update(1 / fps);
  }
  return { race, setup, events, length: line.length };
}

describe('course setting', () => {
  it('respects the FIS distances between turning poles', () => {
    for (const [d, min, max] of [['SL', 6, 19], ['GS', 10, 46], ['SG', 25, 60]] as const) {
      const { gates } = setCourse(course(d), terrain);
      expect(gates.length).toBeGreaterThan(10);
      for (let i = 1; i < gates.length; i++) {
        const l = Math.hypot(gates[i].inner.x - gates[i - 1].inner.x, gates[i].inner.z - gates[i - 1].inner.z);
        expect(l).toBeGreaterThan(min);
        expect(l).toBeLessThan(max);
      }
    }
  });

  it('puts the turning pole on the inside of the turn', () => {
    const { gates } = setCourse(course('GS'), terrain);
    for (const g of gates) {
      const right = (g.inner.x - g.outer.x) * -g.dz + (g.inner.z - g.outer.z) * g.dx;
      expect(Math.sign(right)).toBe(g.turn);
    }
  });
});

describe('the line of a downhill', () => {
  it('follows the course, also in a bend between two gates', () => {
    const setup = setCourse(course('DH'), terrain);
    const path = new Path(setup.course.line);
    for (let i = 0; i < setup.raceLine.length; i += 2) expect(path.project(setup.raceLine[i], setup.raceLine[i + 1]).dist).toBeLessThan(1);
  });
});

describe('race timing', () => {
  it('counts every gate and gives the same time at 30 and 144 fps', () => {
    const a = fakeRun('GS', 30, 18);
    const b = fakeRun('GS', 144, 18);
    expect(a.race.phase).toBe('finished');
    expect(b.race.phase).toBe('finished');
    expect(a.race.view.gate).toBe(a.setup.gates.length);
    expect(Math.abs(a.race.view.time - b.race.view.time)).toBeLessThan(0.02);
    expect(Math.abs(b.race.view.time - b.length / 18)).toBeLessThan(0.05);
  });

  it('looks at the feet: a body that leans over the turning pole misses nothing', () => {
    const r = fakeRun('GS', 120, 18, 0, 0.9);
    expect(r.race.view.missed).toBe(0);
    expect(r.race.phase).toBe('finished');
  });

  it('disqualifies a run beside the gates', () => {
    const r = fakeRun('GS', 60, 18, 12);
    expect(r.race.phase === 'dsq' || r.race.view.missed > 0).toBe(true);
    expect(r.events).toContain('miss');
  });
});

describe('gate crossing', () => {
  it('sees only forward crossings and knows the side', () => {
    const g = { x0: 0, z0: 0, x1: 5, z1: 0, dx: 0, dz: 1 };
    expect(crossGate(g, 2, -1, 2, 1)).toEqual({ t: 0.5, inside: true });
    expect(crossGate(g, 9, -1, 9, 1)?.inside).toBe(false);
    expect(crossGate(g, 2, 1, 2, -1)).toBeNull();
  });
});
