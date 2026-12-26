import { describe, expect, it } from 'vitest';
import { setCourse } from '../../src/game/gates';
import { Race } from '../../src/game/race';
import { neutralInput, Pilot, SkierSim } from '../../src/physics';
import { Terrain } from '../../src/world/terrain';
import { readResort, resortIds } from './resort';

const DT = 1 / 120;
const SKI = { DH: 'downhill', SG: 'giant', GS: 'giant', SL: 'slalom' } as const;

/** A computer racer skis every real course; the time is compared with the real one. */
describe.each(resortIds())('races of %s', async (id) => {
  const r = await readResort(id);
  const t = new Terrain(r);
  t.conditions = { freshDepth: 0, temperature: -8, pisteHardness: 0.9 };

  it.each(r.meta.courses.map((c) => [c.id, c] as const))('%s', (_n, course) => {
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
