import { describe, it } from 'vitest';
import { setCourse, smoothLine } from '../../src/game/gates';
import { Race } from '../../src/game/race';
import { neutralInput, Pilot, SkierSim } from '../../src/physics';
import { Terrain } from '../../src/world/terrain';
import { readResort, resortIds } from './resort';

const DT = 1 / 120;
const SKI = { DH: 'downhill', SG: 'giant', GS: 'giant', SL: 'slalom' } as const;

describe.each(resortIds())('sweep %s', async (id) => {
  const r = await readResort(id);
  const t = new Terrain(r);
  t.conditions = { freshDepth: 0, temperature: -8, pisteHardness: 0.9 };
  it.each(r.meta.courses.map((c) => [c.id, c] as const))('%s', (_n, course) => {
    const out: string[] = [];
    for (const extra of course.discipline === 'DH' ? [0] : [0.25, 0.6]) {
      for (const [skill, width] of course.discipline === 'DH' ? [[1, 3], [1, 6], [0.8, 3]] : [[1, 1.4], [1, 0.6], [1, 0.2], [0.7, 0.6], [0.4, 0.2]]) {
        const setup = setCourse(course, t);
        const line = [setup.start.x, setup.start.z];
        for (const g of setup.gates) {
          const w = Math.hypot(g.outer.x - g.inner.x, g.outer.z - g.inner.z);
          const k = (course.discipline === 'DH' ? w / 2 : 0.55 + extra) / w;
          line.push(g.inner.x + (g.outer.x - g.inner.x) * k, g.inner.z + (g.outer.z - g.inner.z) * k);
        }
        line.push(setup.finish.x, setup.finish.z);
        const sim = new SkierSim(t, { detail: 'lite', params: { ski: SKI[course.discipline] } });
        sim.reset(setup.start.x, setup.start.z, setup.start.heading);
        const race = new Race(setup, () => {}, 'sweep');
        race.add('pilot', sim.state, true);
        const pilot = new Pilot(smoothLine(line, 4), { skill, style: 'race', width, seed: 1 });
        const input = neutralInput();
        let crashes = 0;
        let was = 'ski';
        let top = 0;
        while (race.phase !== 'finished' && race.phase !== 'dsq' && race.time < 400 && crashes < 7) {
          race.update(DT);
          if (!race.started) continue;
          pilot.drive(sim.state, t, input);
          sim.step(DT, input);
          const s = sim.state;
          top = Math.max(top, s.speed);
          if (s.mode === 'crash' && was !== 'crash') {
            crashes++;
            const p = race.path.at(race.path.project(s.com.x, s.com.z).s, { x: 0, z: 0, dx: 0, dz: 0 });
            sim.reset(p.x, p.z, Math.atan2(p.dx, -p.dz), 5);
          }
          was = s.mode;
        }
        out.push(`  clear ${(0.55 + extra).toFixed(2)} skill ${skill} width ${width}: ${race.time.toFixed(1)} s, missed ${race.view.missed}/${setup.gates.length}, crashes ${crashes}, top ${(top * 3.6).toFixed(0)}`);
      }
    }
    console.log(`${course.id}\n${out.join('\n')}`);
  });
});
