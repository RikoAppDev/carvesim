import { describe, expect, it } from 'vitest';
import { Contact } from '../../src/game/contact';
import { setCourse } from '../../src/game/gates';
import { Ground } from '../../src/game/ground';
import { Obstacles } from '../../src/game/obstacles';
import { GateOpponents } from '../../src/game/opponents';
import { Race } from '../../src/game/race';
import { neutralInput, Pilot, SkierSim } from '../../src/physics';
import { Terrain } from '../../src/world/terrain';
import { inspect } from '../physics/inspect';
import { readResort, resortIds } from './resort';

const DT = 1 / 120;
interface Judged { player: boolean; missed: number; time: number | null }
const SKI = { DH: 'downhill', SG: 'giant', GS: 'giant', SL: 'slalom' } as const;

/** The opponents ski every real course: the pilot the downhills, whose time is compared with the real one, solved runs the gates. */
describe.each(resortIds())('races of %s', async (id) => {
  const r = await readResort(id);
  const t = new Terrain(r);
  t.conditions = { freshDepth: 0, temperature: -8, pisteHardness: 0.9 };

  const gates = r.meta.courses.filter((c) => c.discipline === 'SL' || c.discipline === 'GS');
  it.each(gates.flatMap((c) => [0, 1, 2].map((seed) => [c.id, seed, c] as const)))('opponents of %s, field %i', (_n, seed, course) => {
    const setup = setCourse(course, t);
    const ground = new Ground(t, { footprints: [], groundAt: () => 0 });
    const obstacles = new Obstacles(r, (x, z) => t.height(x, z));
    const me = new SkierSim(ground, { detail: 'lite' });
    me.reset(setup.start.x, setup.start.z, setup.start.heading);
    me.state.mode = 'idle';
    const player = new Contact(me, { obstacles, markers: null, height: (x, z) => ground.height(x, z) });
    const race = new Race(setup, () => {}, 'check');
    race.add('player', me.state, true);
    const out: number[] = [];
    const field = new GateOpponents(setup, r.meta, ground, obstacles, null, 5, seed, (s) => out.push(field.list.findIndex((o) => o.sim.state === s)));
    field.list.forEach((o, i) => race.add(`${i}`, o.sim.state, false, o.start));
    const step = 1 / 60;
    let nearest = 99;
    while (race.time < 400 && !field.list.every((o) => o.time > o.run.time)) {
      field.update(step, race.clock, player);
      race.update(step);
      field.list.forEach(({ sim: { state: a } }, i) => {
        for (const { sim: { state: b } } of field.list.slice(0, i)) nearest = Math.min(nearest, Math.hypot(a.com.x - b.com.x, a.com.z - b.com.z));
      });
    }
    const racers = (race as unknown as { runners: Judged[] }).runners.filter((q) => !q.player);
    const times = racers.map((q) => q.time!);
    const reports = field.list.map((o) => inspect(o.run, setup, t, o.sim.state));
    const most = (f: (q: (typeof reports)[number]) => number) => Math.max(...reports.map(f));
    console.log(
      `${id} ${course.id} field ${seed}: ${times.map((v) => v?.toFixed(2)).join(' ')} s, mean ${reports.map((q) => (q.mean * 3.6).toFixed(0)).join(' ')} km/h, missed ${racers.map((q) => q.missed).join(' ')}, ` +
        `nearest ${nearest.toFixed(1)} m, snow ${(most((q) => q.gap) * 1000).toFixed(0)} mm, grip ${(most((q) => q.use) * 100).toFixed(0)} %, balance ${most((q) => q.off).toFixed(1)} deg, flat ${most((q) => q.flat).toFixed(1)} deg, jump ${(most((q) => q.jump) * 1000).toFixed(1)} mm, ${most((q) => q.tip).toFixed(1)} deg`,
    );
    expect(out).toEqual([]);
    expect(racers.map((q) => q.missed)).toEqual([0, 0, 0, 0, 0]);
    for (let i = 1; i < 5; i++) expect(times[i]).toBeGreaterThan(times[i - 1]);
    expect(times[4] / times[0] - 1).toBeGreaterThan(0.02);
    expect(times[4] / times[0] - 1).toBeLessThan(0.08);
    expect(nearest).toBeGreaterThan(1.2);
    expect(most((q) => q.gap)).toBeLessThan(0.02);
    expect(most((q) => q.off)).toBeLessThan(5);
    expect(most((q) => q.jump)).toBeLessThan(0.01);
    expect(most((q) => q.tip)).toBeLessThan(6);
    expect(most((q) => q.use)).toBeLessThan(1);
    expect(most((q) => q.flat)).toBeLessThan(6);
  });

  it.each(r.meta.courses.filter((c) => !gates.includes(c)).map((c) => [c.id, c] as const))('%s', (_n, course) => {
    const setup = setCourse(course, t);
    const sim = new SkierSim(t, { params: { ski: SKI[course.discipline] } });
    sim.reset(setup.start.x, setup.start.z, setup.start.heading);
    const race = new Race(setup, () => {}, 'check');
    race.add('pilot', sim.state, true);
    const pilot = new Pilot(setup.raceLine, { skill: 1, style: 'race', width: 3, seed: 1 });
    const input = neutralInput();
    let crashes = 0;
    let top = 0;
    let topAt = 0;
    let maxG = 0;
    let air = 0;
    const marks: string[] = [];
    let was = 'ski';
    let next = 500;
    const t0 = performance.now();
    while (race.phase !== 'finished' && race.phase !== 'dsq' && race.time < 400) {
      race.update(DT);
      if (!race.started) continue;
      pilot.drive(sim.state, t, input);
      sim.step(DT, input);
      const s = sim.state;
      if (s.mode === 'crash' && was !== 'crash') {
        crashes++;
        marks.push(`crash at ${race.path.project(s.com.x, s.com.z).s.toFixed(0)} m, ${(s.speed * 3.6).toFixed(0)} km/h`);
        const p = race.path.at(race.path.project(s.com.x, s.com.z).s, { x: 0, z: 0, dx: 0, dz: 0 });
        if (crashes > 6) break;
        sim.reset(p.x, p.z, Math.atan2(p.dx, -p.dz), 5);
      }
      was = s.mode;
      const at = race.path.project(s.com.x, s.com.z).s;
      if (s.speed > top) {
        top = s.speed;
        topAt = at;
      }
      maxG = Math.max(maxG, s.g);
      air = Math.max(air, s.airTime);
      if (at > next) {
        marks.push(`${next} m: ${race.time.toFixed(1)} s, ${(s.speed * 3.6).toFixed(0)} km/h`);
        next += 500;
      }
    }
    const real = course.reference;
    console.log(
      `${id} ${course.id} ${course.discipline}: ${race.phase} ${race.time.toFixed(2)} s, real ${real ? `${real.time} s (${real.note})` : 'unknown'}, ` +
        `top ${(top * 3.6).toFixed(0)} km/h at ${topAt.toFixed(0)} m, max ${maxG.toFixed(1)} g, longest air ${air.toFixed(2)} s, ` +
        `missed ${race.view.missed}, crashes ${crashes}, ${((performance.now() - t0) / 1000).toFixed(1)} s of computing\n  ${marks.join('\n  ')}`,
    );
    expect(race.phase).toBe('finished');
    expect(crashes).toBe(0);
    if (real) expect(Math.abs(race.time / real.time - 1)).toBeLessThan(0.12);
  });
});
