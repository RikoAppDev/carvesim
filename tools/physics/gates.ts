/*
 * The solved runs of the opponents in slalom and giant slalom: gates [course id | SL | GS] [seed=0] [field=5] [v=1]
 * Per racer: time, speeds, distance to the poles, forces against what the ski holds, balance, legs and smoothness.
 */
import { setCourse } from '../../src/game/gates';
import { gateField } from '../../src/game/gatefield';
import { SkierSim } from '../../src/physics';
import type { GateRun } from '../../src/physics/gaterun';
import { inspect } from './inspect';
import { loadResort, parseArgs, RESORTS } from './world';

const { words, num } = parseArgs(process.argv.slice(2));
const want = words[0];

for (const id of RESORTS) {
  const { meta, terrain } = await loadResort(id);
  terrain.conditions = { freshDepth: 0, temperature: -8, pisteHardness: 0.9 };
  for (const course of meta.courses) {
    if (course.discipline !== 'SL' && course.discipline !== 'GS') continue;
    if (want && want !== course.id && want !== course.discipline) continue;
    const setup = setCourse(course, terrain);
    for (const run of gateField(setup, terrain, 5, 1)) while (!run.refine());
    let cost = 0, first = 0, round = 0, runs: GateRun[] = [];
    /* The least of three: other programs only ever add to it. */
    for (let k = 0; k < 3; k++) {
      const t0 = performance.now();
      runs = gateField(setup, terrain, num('field', 5), num('seed', 0));
      const t1 = performance.now();
      let most = 0;
      for (const run of runs) {
        for (let done = false; !done; ) {
          const t = performance.now();
          done = run.refine();
          most = Math.max(most, performance.now() - t);
        }
      }
      const all = performance.now() - t0;
      cost = k ? Math.min(cost, all) : all;
      first = k ? Math.min(first, t1 - t0) : t1 - t0;
      round = k ? Math.min(round, most) : most;
    }
    const sim = new SkierSim(terrain, { detail: 'lite', params: { ski: runs[0].racer.ski } });
    console.log(`${course.id} ${course.discipline}: ${setup.gates.length} gates, ${course.length?.toFixed?.(0) ?? ''} m, solved in ${cost.toFixed(1)} ms: ${first.toFixed(1)} at once, then rounds of up to ${round.toFixed(1)} ms`);
    for (const run of runs) {
      const q = inspect(run, setup, terrain, sim.state);
      const c0 = performance.now();
      for (let k = 0; k < 20000; k++) run.write(sim.state, (k * run.time) / 20000);
      const each = (performance.now() - c0) / 20000;
      console.log(
        `  ${run.racer.skill.toFixed(2)}: ${q.time.toFixed(2)} s (+${((q.time / runs[0].finish - 1) * 100).toFixed(1)} %), mean ${(q.mean * 3.6).toFixed(1)} top ${(q.top * 3.6).toFixed(0)} km/h, pole ${q.clear[0].toFixed(2)}-${q.clear[1].toFixed(2)} m, ` +
          `side ${q.force.toFixed(1)} m/s2 = ${(q.use * 100).toFixed(0)} %, lean ${q.lean.toFixed(0)}, roll ${q.roll.toFixed(0)} deg/s, drift ${q.drift.toFixed(0)}, balance ${q.off.toFixed(1)} deg, ` +
          `jump ${(q.jump * 1000).toFixed(1)} mm, ${q.tip.toFixed(1)} deg, snow ${(q.gap * 1000).toFixed(1)} mm, legs ${q.legs[0].toFixed(2)}-, com ${q.legs[1].toFixed(2)}, ${(each * 1000).toFixed(1)} us, worst at ${Object.entries(q.when).map(([k, t]) => `${k} ${t.toFixed(1)}`).join(' ')}`,
      );
    }
  }
}
