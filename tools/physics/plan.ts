/*
 * What sets the planned speed along a race line. Arguments: parts of course ids, skill=1 every=<m> from=<m> to=<m> braking= scrub= platform= jerk= slack= cut=
 * Each line: place, planned speed and limit, km/h, radius of the path, m, slope along it, degrees, load by the shape of the slope, g, and what holds the speed:
 * bend (platform), edge (change of the side force), brake (slowing down for what comes) or free (gravity and drag).
 */
import { setCourse } from '../../src/game/gates';
import { raceParams, SkierSim } from '../../src/physics';
import { G } from '../../src/physics/params';
import { LinePlan, type PlanOptions } from '../../src/physics/plan';
import { Pilot } from '../../src/physics/pilot';
import { loadResort, parseArgs, RESORTS } from './world';

const { words, kv, num } = parseArgs(process.argv.slice(2));
const SKI = { DH: 'downhill', SG: 'giant', GS: 'giant', SL: 'slalom' } as const;
for (const id of RESORTS) {
  const { meta, terrain } = await loadResort(id);
  terrain.conditions = { freshDepth: num('fresh', 0), temperature: -8, pisteHardness: num('hard', 0.9) };
  for (const course of meta.courses) {
    if (words.length && !words.some((w) => course.id.includes(w))) continue;
    const setup = setCourse(course, terrain);
    const sim = new SkierSim(terrain, { detail: 'lite', params: raceParams(SKI[course.discipline]) });
    const pilot = new Pilot(setup.raceLine, { skill: num('skill', 1), style: 'race', width: num('width', 3), seed: 1 });
    const own = (pilot as unknown as { planOptions(s: typeof sim.state): PlanOptions }).planOptions(sim.state);
    const o = { ...own } as unknown as Record<string, number>;
    for (const k of Object.keys(o)) o[k] = num(k, o[k]);
    const t0 = performance.now();
    const p = new LinePlan(setup.raceLine, terrain, o as unknown as PlanOptions);
    const ms = performance.now() - t0;
    console.log(`${course.id}: planned ${p.time().toFixed(1)} s, real ${course.reference?.time ?? '-'}, ${p.n} points of ${p.ds.toFixed(2)} m, ${ms.toFixed(1)} ms | ${Object.entries(o).map(([k, v]) => `${k} ${Number(v).toFixed(2)}`).join(', ')}`);
    const every = Math.max(1, Math.round(num('every', 50) / p.ds)), A = own.platform;
    for (let i = Math.round(num('from', 0) / p.ds); i < Math.min(p.n - 1, num('to', 1e9) / p.ds); i += every) {
      const n: Record<string, number> = { bend: 0, edge: 0, brake: 0, free: 0 };
      let t = 0, r = 1e9, low = 1e9;
      for (let j = i; j < Math.min(p.n - 1, i + every); j++) {
        t += p.ds / p.v[j];
        r = Math.min(r, 1 / Math.max(1e-4, Math.abs(p.k[j])));
        low = Math.min(low, p.limit[j]);
        const pull = p.k[j] >= 0 ? p.side[j] : -p.side[j];
        const bend = Math.sqrt(Math.max(0.15 * G, A * G * p.ny[j] + pull) / Math.max(1e-5, Math.abs(p.k[j])));
        n[p.v[j] > p.limit[j] - 0.05 ? (bend < p.limit[j] * 1.05 ? 'bend' : 'edge') : p.v[j + 1] < p.v[j] ? 'brake' : 'free'] += p.ds / p.v[j];
      }
      const why = Object.entries(n).sort((a, b) => b[1] - a[1]).filter((e) => e[1] > 0.15 * t).map((e) => `${e[0]} ${e[1].toFixed(1)}`).join(' ');
      console.log(`${(i * p.ds).toFixed(0).padStart(5)} m  ${(p.v[i] * 3.6).toFixed(0).padStart(4)} / lowest limit ${(low * 3.6).toFixed(0).padStart(4)}  R ${r > 900 ? '  - ' : r.toFixed(0).padStart(4)}  ${((-Math.atan(p.grade[i]) * 180) / Math.PI).toFixed(0).padStart(3)} deg  ${((p.bend[i] * p.v[i] * p.v[i]) / G).toFixed(1).padStart(4)} g  ${t.toFixed(2)} s  ${why}`);
    }
  }
}
