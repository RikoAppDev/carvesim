import { describe, expect, it } from 'vitest';
import { Contact } from '../src/game/contact';
import { setCourse } from '../src/game/gates';
import { gateField } from '../src/game/gatefield';
import { Ground } from '../src/game/ground';
import { Obstacles } from '../src/game/obstacles';
import { GateOpponents } from '../src/game/opponents';
import { Race } from '../src/game/race';
import { neutralInput, raceParams, SkierSim } from '../src/physics';
import type { GateRun } from '../src/physics/gaterun';
import { makeSyntheticResort } from '../src/world/synthetic';
import { Terrain } from '../src/world/terrain';
import { inspect } from '../tools/physics/inspect';

const DT = 1 / 60;
const resort = makeSyntheticResort();
const terrain = new Terrain(resort);
const ground = new Ground(terrain, { footprints: [], groundAt: () => 0 });
const obstacles = new Obstacles(resort, (x, z) => terrain.height(x, z));
/** The first 700 m of the test slope. */
const course = (discipline: 'SL' | 'GS') => {
  const c = resort.meta.courses[0], line: number[] = [];
  let way = 0;
  for (let i = 0; i < c.line.length && way < 700; i += 2) {
    if (i) way += Math.hypot(c.line[i] - c.line[i - 2], c.line[i + 1] - c.line[i - 1]);
    line.push(c.line[i], c.line[i + 1]);
  }
  return setCourse({ ...c, discipline, line, sections: [], reference: undefined }, terrain);
};
interface Judged { name: string; player: boolean; missed: number; time: number | null }
const judged = (race: Race) => (race as unknown as { runners: Judged[] }).runners.filter((r) => !r.player);
const solve = (runs: GateRun[]) => {
  for (const run of runs) while (!run.refine());
  return runs;
};

describe.each(['SL', 'GS'] as const)('solved runs of a %s', (discipline) => {
  const setup = course(discipline), ski = discipline === 'SL' ? 'slalom' : 'giant';
  const runs = solve(gateField(setup, ground, 5, 3));
  const sim = new SkierSim(ground, { detail: 'lite', params: raceParams(ski) });
  const reports = runs.map((run) => inspect(run, setup, terrain, sim.state));

  it('pass the turning poles closely and in order of skill', () => {
    const [least, most] = discipline === 'SL' ? [0.2, 0.6] : [0.4, 1];
    for (const r of reports) {
      expect(r.clear[0]).toBeGreaterThan(least);
      expect(r.clear[1]).toBeLessThan(most);
    }
    for (let i = 1; i < runs.length; i++) expect(runs[i].finish).toBeGreaterThan(runs[i - 1].finish);
  });

  it('stay on the snow, in balance and within the grip of the skis', () => {
    for (const r of reports) {
      expect(r.gap).toBeLessThan(0.02);
      expect(r.off).toBeLessThan(5);
      expect(r.use).toBeLessThan(1);
      expect(r.flat).toBeLessThan(6);
      expect(r.legs[0]).toBeGreaterThan(0.45);
      expect(r.legs[1]).toBeLessThan(1.07);
    }
  });

  it('have no jumps between two pictures', () => {
    for (const r of reports) {
      expect(r.jump).toBeLessThan(0.01);
      expect(r.tip).toBeLessThan(6);
    }
  });

  it('come to rest behind the finish', () => {
    for (const run of runs) {
      run.write(sim.state, run.time);
      const { com, speed } = sim.state, f = setup.finish;
      expect(speed).toBeLessThan(0.05);
      expect((com.x - f.x) * f.dx + (com.z - f.z) * f.dz).toBeGreaterThan(10);
    }
  });

  it('differ from field to field', () => {
    const [other] = solve(gateField(setup, ground, 1, 4));
    expect(Math.abs(other.finish - runs[0].finish)).toBeGreaterThan(0.005);
  });

  it('go on in the simulation without a jump', () => {
    const run = runs[1], input = { ...neutralInput(), assist: 0.9 };
    let falls = 0, n = 0;
    for (let t = 3; t < run.finish - 2; t += 1.37, n++) {
      const free = new SkierSim(ground, { detail: 'lite', params: raceParams(ski) }), s = free.state;
      run.write(s, t);
      const was = { ...s.com }, lean = s.lean, edge = s.skis[0].edge;
      free.resume(run.flow);
      expect(Math.hypot(s.com.x - was.x, s.com.y - was.y, s.com.z - was.z)).toBeLessThan(0.005);
      expect(Math.abs(s.lean - lean)).toBeLessThan(0.01);
      expect(Math.abs(s.skis[0].edge - edge)).toBeLessThan(0.02);
      const vel = { ...s.vel };
      free.step(DT, input);
      const off = Math.hypot(s.com.x - was.x - vel.x * DT, s.com.y - was.y - vel.y * DT, s.com.z - was.z - vel.z * DT);
      expect(off).toBeLessThan(0.012);
      expect(Math.abs(s.lean - lean)).toBeLessThan(0.1);
      for (let k = 0; k < 60; k++) free.step(DT, input);
      if ((s.mode as string) === 'crash') falls++;
    }
    expect(n).toBeGreaterThan(10);
    expect(falls).toBeLessThanOrEqual(1);
  });
});

describe('a field of opponents', () => {
  const setup = course('SL');

  function ski(place: ((lead: GateRun) => { x: number; z: number }) | null, seconds: number) {
    const sim = new SkierSim(ground, { params: raceParams('slalom') }), s = sim.state;
    const me = new Contact(sim, { obstacles, markers: null, height: (x, z) => ground.height(x, z) });
    const race = new Race(setup, () => {}, 'test');
    race.add('player', s, true);
    const field = new GateOpponents(setup, resort.meta, ground, obstacles, null, 5, 3, (q) => race.retire(q));
    field.list.forEach((o, i) => race.add(`${i}`, o.sim.state, false, o.start));
    solve(field.list.map((o) => o.run));
    const p = place ? place(field.list[0].run) : setup.start;
    sim.reset(p.x, p.z, setup.start.heading + Math.PI / 2, 0);
    let least = 99, through = 0;
    for (let t = 0; t < seconds; t += DT) {
      s.mode = 'idle';
      me.rest(DT);
      field.update(DT, race.clock, me);
      race.update(DT);
      for (const { sim: { state: q }, free } of field.list) {
        const d = Math.hypot(q.com.x - s.com.x, q.com.z - s.com.z);
        least = Math.min(least, d);
        if (d < 0.5 && !free) through++;
      }
    }
    return { field, race, least, through };
  }

  it('finishes without a fault when nobody is in the way', () => {
    const { field, race } = ski(null, 90);
    expect(field.list.map((o) => o.free)).toEqual([false, false, false, false, false]);
    for (const r of judged(race)) {
      expect(r.missed).toBe(0);
      expect(r.time).not.toBeNull();
    }
  });

  it('goes round somebody who stands on the line, and is out of the race', () => {
    const { field, race, least, through } = ski((run) => run.place(run.finish * 0.4, { x: 0, z: 0, bx: 0, bz: 0 }), 45);
    expect(field.list.filter((o) => o.free).length).toBeGreaterThan(2);
    expect(through).toBe(0);
    expect(least).toBeGreaterThan(0.5);
    const rows = race.results().filter((r) => !r.player);
    field.list.forEach((o, i) => {
      if (o.free) expect(rows.find((r) => r.name === `${i}`)!.time).toBeNull();
    });
  });
});
