/* Trace of a linked or held turn up to a fall. Arguments: v= slope= half= (0 = hold) from= to= hard= assist= ski= */
import { SkierSim, neutralInput, type SkierParams } from '../../src/physics';
import { DT, RAD, plane } from './lab';
import { parseArgs } from './world';

const { kv, num } = parseArgs(process.argv.slice(2));
const f = (v: number, n = 0, w = 6) => v.toFixed(n).padStart(w);
const sim = new SkierSim(plane({ slope: num('slope', 6), hard: num('hard', 0.35) }), { params: { ski: (kv.ski ?? 'allmountain') as SkierParams['ski'] } });
sim.reset(200, -300, Math.PI, num('v', 6));
const s = sim.state;
const input = neutralInput();
input.assist = num('assist', 0.7);
const half = num('half', 2);
console.log('   t   km/h  steer lean  lref  edge  cmd | curv 1/m  want  aF  | slip slipWant drift use cap skid | load L/R   share assist  len');
for (let i = 0; i * DT < num('to', 6); i++) {
  const t = i * DT;
  input.steer = t < 0.4 ? 0 : half ? (Math.floor((t - 0.4 + half / 2) / half) % 2 ? 1 : -1) : 1;
  sim.step(DT, input);
  const g = sim.debug;
  if (t >= num('from', 0) && i % Math.round(num('every', 0.1) / DT) === 0)
    console.log(f(t, 2), f(s.speed * 3.6, 1), f(input.steer), f(s.lean / RAD), f(g.leanRef / RAD), f(s.skis[0].edge / RAD), f(g.edgeCmd / RAD), '|', f(s.curvature, 3, 8), f(g.kappaRef, 3, 7), f(g.aF ?? 0, 1), '|',
      f(g.slipAngle / RAD), f(g.betaRef / RAD), f(g.drift, 2), f(g.use, 2), f(g.gripCap, 1), f(s.skid, 2), '|', f(s.skis[0].load), f(s.skis[1].load), f(g.share, 2), f(g.assistForce), f(g.legLen, 2));
  if (s.mode === 'crash') {
    console.log('FALL', s.crashReason, t.toFixed(2));
    break;
  }
}
